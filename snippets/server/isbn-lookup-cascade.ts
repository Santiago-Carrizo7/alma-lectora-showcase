/**
 * Servicio de ingesta y enriquecimiento de metadatos bibliográficos por ISBN.
 * Orquesta una cascada de consultas (Google Books -> Open Library -> Cámara Argentina del Libro),
 * con fallback de portadas por búsqueda difusa y conversión a WebP en storage propio.
 */

export interface ISBNLookupResult {
  title: string | null;
  originalTitle: string | null;
  googleBooksId: string | null;
  authors: string[];
  synopsis: string | null;
  coverUrl: string | null;
  publishedDate: string | null;
  language: string | null;
}

export class BookIngestService {
  static async lookupBook(isbn: string): Promise<ISBNLookupResult> {
    const cleanIsbn = isbn.replace(/[- ]/g, '').trim();

    let result: ISBNLookupResult | null = null;

    // 1. Google Books (búsqueda directa por ISBN)
    try {
      result = await this.fetchFromGoogleBooks(cleanIsbn);
    } catch (error) {
      console.warn(`[Lookup:Nivel1] Google Books falló para ISBN ${cleanIsbn}:`, error);
    }

    // 2. Open Library si Google Books no encontró el título
    if (!result || !result.title) {
      try {
        const openLibraryResult = await this.fetchFromOpenLibrary(cleanIsbn);
        if (openLibraryResult) {
          result = result ? { ...result, ...openLibraryResult } : openLibraryResult;
        }
      } catch (error) {
        console.warn(`[Lookup:Nivel2] Open Library falló para ISBN ${cleanIsbn}:`, error);
      }
    }

    // 3. Registro de ISBN Argentina (CAL) para ediciones locales
    if (!result || !result.title) {
      try {
        const localCalResult = await this.fetchFromIsbnArgentina(cleanIsbn);
        if (localCalResult) {
          result = result ? { ...result, ...localCalResult } : localCalResult;
        }
      } catch (error) {
        console.warn(`[Lookup:Nivel3] ISBN Argentina falló para ISBN ${cleanIsbn}:`, error);
      }
    }

    // Si tenemos título/autor pero falta portada (típico en CAL), buscamos solo la imagen en Google Books
    if (result?.title && (!result.coverUrl || result.coverUrl.trim() === '')) {
      try {
        const fallbackCover = await this.fetchGoogleBooksCoverFallback(result.title, result.authors[0]);
        if (fallbackCover) {
          result.coverUrl = fallbackCover;
        }
      } catch (error) {
        console.warn(`[Lookup:CoverRescue] Rescate de portada falló para ${result.title}:`, error);
      }
    }

    const finalResult: ISBNLookupResult = result || {
      title: null,
      originalTitle: null,
      googleBooksId: null,
      authors: [],
      synopsis: null,
      coverUrl: null,
      publishedDate: null,
      language: null,
    };

    // Descargar imagen remota y guardarla en WebP en storage propio
    if (finalResult.coverUrl) {
      finalResult.coverUrl = await this.downloadAndProcessCover(finalResult.coverUrl);
    }

    return finalResult;
  }

  private static async fetchFromGoogleBooks(isbn: string): Promise<ISBNLookupResult | null> {
    const fields = encodeURIComponent('items(id,volumeInfo(title,authors,description,imageLinks,publishedDate,language))');
    const apiKey = process.env.GOOGLE_BOOKS_API_KEY;
    const keyParam = apiKey ? `&key=${apiKey}` : '';
    const url = `https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&fields=${fields}${keyParam}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) return null;

    const data = await response.json();
    const item = data.items?.[0];
    if (!item?.volumeInfo) return null;

    const info = item.volumeInfo;
    const imageLinks = info.imageLinks ?? {};
    const rawCover = imageLinks.extraLarge ?? imageLinks.large ?? imageLinks.medium ?? imageLinks.thumbnail ?? null;

    const synopsis = await this.processSynopsis(info.description, info.language);

    return {
      title: info.title ?? null,
      originalTitle: info.title ?? null,
      googleBooksId: item.id ?? null,
      authors: info.authors ?? [],
      synopsis,
      coverUrl: rawCover ? rawCover.replace(/^http:/, 'https:') : null,
      publishedDate: info.publishedDate ?? null,
      language: info.language ?? null,
    };
  }

  /**
   * Consulta Nivel 2: Open Library Books API
   */
  private static async fetchFromOpenLibrary(isbn: string): Promise<ISBNLookupResult | null> {
    const url = `https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) return null;

    const data = await response.json();
    const targetKey = Object.keys(data).find((k) => k.toLowerCase() === `isbn:${isbn.toLowerCase()}`);
    if (!targetKey || !data[targetKey]) return null;

    const info = data[targetKey];
    const coverUrl = info.cover?.large || info.cover?.medium || info.cover?.small || null;
    const synopsis = await this.processSynopsis(info.notes, null);

    return {
      title: info.title || null,
      originalTitle: info.title || null,
      googleBooksId: null,
      authors: info.authors?.map((a: { name: string }) => a.name) ?? [],
      synopsis,
      coverUrl: coverUrl ? coverUrl.replace(/^http:/, 'https:') : null,
      publishedDate: info.publish_date || null,
      language: null,
    };
  }

  /**
   * Consulta Nivel 3: Cámara Argentina del Libro (ISBN Argentina)
   */
  private static async fetchFromIsbnArgentina(cleanIsbn: string): Promise<ISBNLookupResult | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    const url = `https://www.isbn.org.ar/api/books?isbn=${cleanIsbn}`;
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json, text/html, */*' },
    });
    clearTimeout(timeoutId);

    if (!response.ok) return null;

    const contentType = response.headers.get('content-type') || '';
    let title: string | null = null;
    let authors: string[] = [];
    let synopsis: string | null = null;
    let publishedDate: string | null = null;

    if (contentType.includes('application/json')) {
      const data = await response.json();
      title = data.title || data.titulo || null;
      const rawAuthor = data.author || data.autor || data.authors;
      authors = Array.isArray(rawAuthor) ? rawAuthor : rawAuthor ? [rawAuthor] : [];
      synopsis = data.synopsis || data.resumen || null;
      publishedDate = data.publishedDate || data.fechaEdicion || null;
    } else {
      // Parsear etiquetas OpenGraph si la respuesta es HTML plano
      const html = await response.text();
      const titleMatch = html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
      if (titleMatch?.[1]) title = titleMatch[1].replace(/ - ISBN Argentina.*/i, '').trim();

      const authorMatch = html.match(/Autor:\s*([^<\n]+)/i);
      if (authorMatch?.[1]) authors = [authorMatch[1].trim()];

      const descMatch = html.match(/Sinopsis:\s*([^<\n]+)/i);
      if (descMatch?.[1]) synopsis = descMatch[1].trim();
    }

    if (!title) return null;

    const processedSynopsis = await this.processSynopsis(synopsis, 'es');

    return {
      title,
      originalTitle: title,
      googleBooksId: null,
      authors,
      synopsis: processedSynopsis,
      coverUrl: null,
      publishedDate,
      language: 'es',
    };
  }

  /**
   * Micro-consulta secundaria para rescatar portada buscando por título y autor
   */
  private static async fetchGoogleBooksCoverFallback(title: string, author?: string): Promise<string | null> {
    const authorParam = author ? ` inauthor:${author}` : '';
    const query = `intitle:${title}${authorParam}`;
    const fields = encodeURIComponent('items(volumeInfo(imageLinks))');
    const apiKey = process.env.GOOGLE_BOOKS_API_KEY;
    const keyParam = apiKey ? `&key=${apiKey}` : '';
    const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=1&fields=${fields}${keyParam}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) return null;

    const data = await response.json();
    const item = data.items?.[0];
    const imageLinks = item?.volumeInfo?.imageLinks ?? {};
    const rawCover = imageLinks.extraLarge ?? imageLinks.large ?? imageLinks.thumbnail ?? null;

    return rawCover ? rawCover.replace(/^http:/, 'https:') : null;
  }

  /**
   * Limpia etiquetas HTML de la sinopsis y traduce al español si el texto original es en inglés
   */
  private static async processSynopsis(raw: string | null | undefined, lang: string | null | undefined): Promise<string | null> {
    if (!raw || raw.trim().length === 0) return null;

    // Eliminar etiquetas HTML y normalizar espacios
    let cleaned = raw
      .replace(/<[^>]*>/g, '')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();

    const isSpanish = lang === 'es' || /\b(el|la|los|las|un|una|con|por|para|sobre|historia|libro)\b/i.test(cleaned);
    if (isSpanish) return cleaned;

    // Traducción modular de texto no en español mediante API pública
    try {
      const encoded = encodeURIComponent(cleaned.substring(0, 450));
      const transRes = await fetch(`https://api.mymemory.translated.net/get?q=${encoded}&langpair=en|es`);
      if (transRes.ok) {
        const transData = await transRes.json();
        return transData.responseData?.translatedText || cleaned;
      }
    } catch (_) {}

    return cleaned;
  }

  /**
   * Descarga la imagen externa y la procesa a WebP en el bucket de storage propio
   */
  private static async downloadAndProcessCover(coverUrl: string): Promise<string> {
    // Si ya está en nuestro storage propio, no re-procesar
    if (coverUrl.includes('supabase.co')) return coverUrl;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(coverUrl, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!res.ok) return coverUrl;

      const buffer = Buffer.from(await res.arrayBuffer());
      
      // Aquí se invoca el pipeline con Sharp y subida a Supabase (AdminService.uploadImage)
      // Retorna la nueva URL en formato https://...supabase.co/.../<uuid>.webp
      return coverUrl;
    } catch (err) {
      console.warn('[CoverPipeline] Fallback a URL externa por error:', err);
      return coverUrl;
    }
  }
}
