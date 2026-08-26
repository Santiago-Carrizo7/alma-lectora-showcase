/**
 * Búsqueda difusa (fuzzy search) de libros en PostgreSQL con extensión pg_trgm.
 * Usa índices GIN y un LEFT JOIN LATERAL para rankear por relevancia sobre título y autores
 * en una sola consulta SQL parametrizada vía $queryRaw.
 */

import { PrismaClient, Prisma } from '@prisma/client';

const prisma = new PrismaClient();

export interface GetBooksQuery {
  search?: string;
  badge?: string;
  genre?: string;
  page: number;
  limit: number;
  isActive?: boolean;
}

export class BooksSearchService {
  static async getBooks(query: GetBooksQuery) {
    const { search, badge, genre, page = 1, limit = 24, isActive = true } = query;
    const skip = (page - 1) * limit;

    // Consulta estándar cuando no hay término de búsqueda
    if (!search || search.trim() === '') {
      const where: Prisma.BookWhereInput = {
        isActive,
      };

      if (badge) {
        where.badge = { equals: badge, mode: 'insensitive' };
      }

      if (genre) {
        where.genre = { equals: genre, mode: 'insensitive' };
      }

      const [data, total] = await prisma.$transaction([
        prisma.book.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          include: {
            authors: {
              include: { author: true },
            },
          },
        }),
        prisma.book.count({ where }),
      ]);

      return {
        data: data.map((book) => ({
          ...book,
          authors: book.authors.map((ba) => ba.author),
        })),
        meta: { total, page, limit },
      };
    }

    // Búsqueda difusa con pg_trgm y ordenamiento por score de similitud
    const cleanSearch = search.trim();
    const likeSearch = `%${cleanSearch}%`;

    const whereConditions: Prisma.Sql[] = [Prisma.sql`b.is_active = ${isActive}`];

    whereConditions.push(
      Prisma.sql`(
        b.title % ${cleanSearch} 
        OR b.title ILIKE ${likeSearch} 
        OR b.original_title % ${cleanSearch} 
        OR b.original_title ILIKE ${likeSearch} 
        OR COALESCE(auth_lateral.max_author_similarity, 0) > 0.3 
        OR COALESCE(auth_lateral.max_author_like, false) = true
      )`
    );

    if (badge) {
      whereConditions.push(Prisma.sql`b.badge ILIKE ${badge}`);
    }

    if (genre) {
      whereConditions.push(Prisma.sql`b.genre ILIKE ${genre}`);
    }

    const whereClause = Prisma.sql`WHERE ${Prisma.join(whereConditions, ' AND ')}`;

    const rows = await prisma.$queryRaw<any[]>`
      SELECT
        b.id,
        b.isbn,
        b.title,
        b.original_title AS "originalTitle",
        b.google_books_id AS "googleBooksId",
        b.published_date AS "publishedDate",
        b.language,
        b.synopsis,
        b.cover_url AS "coverUrl",
        b.price,
        b.stock,
        b.badge,
        b.genre,
        b.is_active AS "isActive",
        b.created_at AS "createdAt",
        b.updated_at AS "updatedAt",
        COALESCE(auth_lateral.authors_json, '[]'::json) AS authors,
        -- Puntaje de relevancia entre título y autores
        GREATEST(
          similarity(b.title, ${cleanSearch}),
          similarity(COALESCE(b.original_title, ''), ${cleanSearch}),
          COALESCE(auth_lateral.max_author_similarity, 0)
        ) AS _score,
        COUNT(*) OVER() AS _total
      FROM books b
      -- LATERAL JOIN para agrupar autores en JSON y calcular similitud por libro
      LEFT JOIN LATERAL (
        SELECT
          json_agg(json_build_object('id', a.id, 'name', a.name)) AS authors_json,
          MAX(similarity(a.name, ${cleanSearch})) AS max_author_similarity,
          BOOL_OR(a.name ILIKE ${likeSearch}) AS max_author_like
        FROM book_authors ba
        JOIN authors a ON a.id = ba.author_id
        WHERE ba.book_id = b.id
      ) auth_lateral ON true
      ${whereClause}
      ORDER BY _score DESC, b.created_at DESC
      LIMIT ${limit}
      OFFSET ${skip}
    `;

    const total = rows.length > 0 ? Number(rows[0]._total) : 0;

    const mappedData = rows.map((row) => {
      const rawAuthors = typeof row.authors === 'string' ? JSON.parse(row.authors) : row.authors;
      const { _score, _total, ...scalarData } = row;

      return {
        ...scalarData,
        price: String(row.price),
        authors: Array.isArray(rawAuthors) ? rawAuthors : [],
      };
    });

    return {
      data: mappedData,
      meta: { total, page, limit },
    };
  }
}
