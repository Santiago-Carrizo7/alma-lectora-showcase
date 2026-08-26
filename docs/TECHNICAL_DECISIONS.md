# Decisiones Técnicas y Desafíos de Ingeniería — Alma Lectora

Este documento resume las decisiones de arquitectura, base de datos y rendimiento que tomé durante el desarrollo de **Alma Lectora**, explicando los problemas prácticos que surgieron, cómo los resolví y qué compromisos técnicos asumí en cada caso.

---

## Índice

1. [Autenticación: JWT en Cookies HttpOnly + Refresh Token Rotation en BD](#1-autenticación-jwt-en-cookies-httponly--refresh-token-rotation-en-bd)
2. [Búsqueda Difusa: PostgreSQL pg_trgm con LATERAL JOIN](#2-búsqueda-difusa-postgresql-pg_trgm-con-lateral-join)
3. [Ingesta de Libros: Cascada de Metadatos en 3 Niveles](#3-ingesta-de-libros-cascada-de-metadatos-en-3-niveles)
4. [Pipeline de Portadas: Conversión WebP en Servidor y CDN Supabase](#4-pipeline-de-portadas-conversión-webp-en-servidor-y-cdn-supabase)
5. [Gestión de Inventario: Transacciones ACID para Combos y Pedidos](#5-gestión-de-inventario-transacciones-acid-para-combos-y-pedidos)
6. [Frontend: Cola de Suscripción para Silent Refresh Concurrente](#6-frontend-cola-de-suscripción-para-silent-refresh-concurrente)
7. [Hardware: Selección Heurística de Sensor 1X para Escáner EAN-13](#7-hardware-selección-heurística-de-sensor-1x-para-escáner-ean-13)
8. [Desafíos Técnicos Resueltos](#8-desafíos-técnicos-resueltos)

---

## 1. Autenticación: JWT en Cookies HttpOnly + Refresh Token Rotation en BD

### Problema
Guardar tokens JWT en el `localStorage` del navegador expone la sesión a ataques de XSS (cualquier script inyectado puede leerlos). Por otro lado, usar JWTs 100% sin estado (*stateless*) impide revocar accesos en el servidor si una credencial se compromete o si el administrador cambia su contraseña.

### Implementación
* **Access Token de corta duración** (1 día) en cookies `HttpOnly`, `SameSite: 'Lax'` y `Secure` en producción.
* **Refresh Token de larga duración** (7 días), cuyo hash criptográfico (SHA-256) se guarda en la tabla `refresh_tokens` de PostgreSQL junto con una marca `revoked`.
* **Refresh Token Rotation**: Cuando el cliente llama a `/api/v1/auth/refresh`, el token actual se invalida (`revoked = true`) y se emite un nuevo par.
* **Mitigación de Timing Attacks**: Si en el login el usuario no existe, el servidor ejecuta una comparación simulada con `bcrypt.compare` contra un hash ficticio (`DUMMY_HASH`) para que el tiempo de respuesta no delate la existencia del email.

### Justificación
Protege contra lectura directa desde JavaScript y permite revocar sesiones desde la base de datos, detectando intentos de reuso de tokens ya rotados.

### Compromisos y trade-offs
* **Consulta extra en base de datos**: Renovar la sesión requiere una lectura y escritura en PostgreSQL. Como el access token dura 1 día y el panel lo usa un único administrador, el impacto en rendimiento es despreciable frente a la seguridad ganada.

---

## 2. Búsqueda Difusa: PostgreSQL pg_trgm con LATERAL JOIN

### Problema
Los usuarios buscan libros con nombres aproximados o errores tipográficos (*"Garsia Marquez"*, *"Dostoyesvki"*) o combinando partes de título y autor (*"Sapiens Harari"*). Un `LIKE` o `ILIKE` tradicional falla ante cualquier letra cambiada. Montar un motor externo como Elasticsearch o Meilisearch agregaba costo de infraestructura y sincronización innecesaria para un catálogo de cientos o pocos miles de libros.

### Implementación
* Habilité la extensión nativa `pg_trgm` en PostgreSQL con índices GIN sobre `title`, `original_title` y `authors.name`.
* Cuando el usuario escribe en el buscador, el backend corre una consulta SQL nativa (`$queryRaw`) con un `LEFT JOIN LATERAL` hacia `book_authors` + `authors`.
* La consulta calcula el puntaje de similitud (`similarity()` y operador `%`), agrupa los autores en un array JSON en la misma consulta y ordena por relevancia.

```sql
SELECT
  b.id, b.title, b.cover_url, b.price, b.stock,
  COALESCE(auth_lateral.authors_json, '[]'::json) AS authors,
  GREATEST(
    similarity(b.title, ${search}),
    similarity(COALESCE(b.original_title, ''), ${search}),
    COALESCE(auth_lateral.max_author_similarity, 0)
  ) AS _score
FROM books b
LEFT JOIN LATERAL (
  SELECT
    json_agg(json_build_object('id', a.id, 'name', a.name)) AS authors_json,
    MAX(similarity(a.name, ${search})) AS max_author_similarity,
    BOOL_OR(a.name ILIKE ${likeSearch}) AS max_author_like
  FROM book_authors ba
  JOIN authors a ON a.id = ba.author_id
  WHERE ba.book_id = b.id
) auth_lateral ON true
WHERE b.is_active = true
  AND (b.title % ${search} OR b.title ILIKE ${likeSearch} OR COALESCE(auth_lateral.max_author_similarity, 0) > 0.3)
ORDER BY _score DESC, b.created_at DESC
LIMIT ${limit} OFFSET ${skip};
```

### Justificación
Resuelve búsquedas difusas en milisegundos directamente sobre la base de datos principal, sin dependencias externas ni tareas de sincronización.

### Compromisos y trade-offs
* **Overhead en escrituras**: Los índices GIN añaden un leve tiempo de recálculo al insertar o editar libros.
* **SQL nativo en lugar de Prisma puro**: Obliga a tipar manualmente el resultado en TypeScript en vez de usar los métodos autogenerados del cliente Prisma.

---

## 3. Ingesta de Libros: Cascada de Metadatos en 3 Niveles

### Problema
Ninguna API pública tiene el 100% de los libros en español. Google Books suele carecer de ediciones independientes de Argentina; Open Library muchas veces no tiene portada ni sinopsis en español; y fuentes oficiales locales (como la Cámara Argentina del Libro) tienen los datos bibliográficos pero no siempre imágenes.

### Implementación
Diseñé una cascada secuencial de 3 niveles con fallbacks y rescate de imágenes:

1. **Nivel 1 (Google Books API)**: Búsqueda estricta por ISBN (`q=isbn:${cleanIsbn}`). Si el registro está completo, se usa directo.
2. **Nivel 2 (Open Library API)**: Si Google Books no devuelve título, se consulta Open Library (`bibkeys=ISBN:${cleanIsbn}`).
3. **Nivel 3 (Cámara Argentina del Libro / CAL)**: Si ambos fallan, consulta el registro de ISBN Argentina parseando la respuesta JSON o los metadatos OpenGraph del sitio oficial.
4. **Rescate de Portadas**: Si se obtiene título y autor pero falta la imagen (habitual en Nivel 3), se hace una micro-consulta a Google Books buscando `intitle:${title} inauthor:${author}` solo para rescatar la portada.
5. **Traducción y Limpieza de Sinopsis**: Si la sinopsis viene con HTML o solo en inglés, se sanitiza y traduce al español con la API de MyMemory en bloques seguros.

### Justificación
Evita que el escaneo de un código de barras termine en un formulario vacío, cubriendo tanto libros importados como publicaciones locales.

### Compromisos y trade-offs
* **Latencia acumulada en el peor caso**: Si fallan los dos primeros niveles y entra el tercero con rescate de portada, la consulta puede tardar hasta 2 segundos. En el frontend se maneja con indicadores de carga claros y un timeout de 6 segundos en el cliente.

---

## 4. Pipeline de Portadas: Conversión WebP en Servidor y CDN Supabase

### Problema
Guardar solo los links externos devueltos por las APIs trae problemas: enlaces rotos si el proveedor cambia su CDN, bloqueos por contenido mixto (HTTP en sitios HTTPS) e imágenes pesadas sin optimizar de más de 2 MB.

### Implementación
* Al registrar o editar un libro, el backend descarga la imagen a un buffer en memoria.
* Con `sharp`, se redimensiona a un ancho máximo de 800px proporcional y se convierte a `WebP` (calidad 80).
* El archivo procesado se sube con un UUID al bucket `catalog` de Supabase Storage.
* Si el libro ya tenía una imagen previa en el bucket, se elimina el archivo anterior para no acumular basura.
* Para evitar que el navegador muestre portadas viejas en caché tras modificarlas, se añade un timestamp a la URL: `?v=${updatedAt.getTime()}`.

### Justificación
Estandariza todas las imágenes a un formato liviano (de ~1.5 MB a menos de 90 KB por portada) y asegura que las fotos no se caigan con el tiempo.

### Compromisos y trade-offs
* **Espacio en storage propio**: Requiere almacenamiento propio en lugar de enlazar imágenes de terceros, pero la disponibilidad y el ahorro en ancho de banda lo justifican.

---

## 5. Gestión de Inventario: Transacciones ACID para Combos y Pedidos

### Problema
Un combo promocional (ej: *"Libro + Vela Aromática + Señalador"*) no es un ítem físico aparte, sino una combinación de productos del inventario. Descontar stock al meter cosas al carrito bloquearía productos a otros clientes sin saber si compran; no descontarlo al confirmar la venta generaría sobreventas.

### Implementación
1. **Captura de Leads sin bloqueo**: Al completar el checkout, la orden queda en `PENDING_WHATSAPP` sin tocar el inventario mientras el cliente coordina el pago por chat.
2. **Confirmación Transaccional**: Cuando el admin verifica la transferencia y marca el pedido como `CONFIRMED`, se corre una transacción con `prisma.$transaction`:
   * Libros y accesorios individuales: valida que `stock >= qty` y ejecuta `stock: { decrement: qty }`.
   * Combos: consulta `combo_books` y `combo_accessories`, calcula la cantidad de cada componente (`comboItem.quantity * orderItem.quantity`), verifica que haya existencias de todos y descuenta el stock de cada producto base.
   * Si cualquiera de los ítems no alcanza el stock necesario, la transacción revierte todo (rollback) y devuelve un mensaje de error claro en el panel.

### Justificación
Mantiene la coherencia del stock físico real sin necesidad de duplicar inventario ni separar productos artificialmente para armar combos.

### Compromisos y trade-offs
* El stock se asegura al confirmar la venta. Si dos clientes consultan por WhatsApp por el mismo ejemplar único a la vez, el primer pedido confirmado asegura el stock y el segundo es rechazado por la transacción, permitiendo avisarle al segundo cliente.

---

## 6. Frontend: Cola de Suscripción para Silent Refresh Concurrente

### Problema
Si la sesión del admin expira mientras navega una vista que hace varias peticiones en paralelo (libros, métricas, pedidos), todas reciben un 401 casi al mismo tiempo. Si cada una llamara a `/auth/refresh` por su cuenta, la rotación de tokens invalidaría el refresh token en la primera llamada y las demás fallarían, cerrando la sesión de golpe.

### Implementación
Implementé un patrón de cola de suscriptores en `api-client.ts`:
1. La primera petición que recibe 401 activa `isRefreshing = true` y llama a `/api/v1/auth/refresh`.
2. Las demás peticiones que caen mientras `isRefreshing === true` se pausan y se guardan como callbacks en un arreglo `refreshSubscribers`.
3. Cuando el refresh termina con éxito, se ejecutan todos los callbacks en lote para reintentar las consultas originales con las nuevas cookies ya seteadas.

### Justificación
Evita condiciones de carrera en el frontend y renueva la sesión de forma transparente sin que el usuario note pestañeos ni cierres inesperados.

---

## 7. Hardware: Selección Heurística de Sensor 1X para Escáner EAN-13

### Problema
Los celulares modernos tienen múltiples cámaras traseras (1X principal, 0.5X gran angular, macro). Al pedir la cámara con `facingMode: 'environment'`, Chrome en Android muchas veces abre el lente ultra gran angular por ser el primero de la lista. Ese lente tiene foco fijo al infinito y deforma la imagen, haciendo imposible enfocar un código de barras a 10 cm.

### Implementación
En `BarcodeScannerModal.tsx`, antes de iniciar `html5-qrcode`:
1. Obtengo las cámaras con `Html5Qrcode.getCameras()`.
2. Descarto cámaras frontales (`front`, `selfie`, `user`).
3. Aplico un filtro heurístico que descarta etiquetas con `ultra`, `wide`, `0.5`, `macro` o `depth`.
4. Priorizo la cámara que contenga identificadores de sensor principal (`back`, `rear`, `trasera`, `0`).
5. Paso el `deviceId` exacto en lugar de la restricción genérica `facingMode`.

### Justificación
Asegura que el escáner abra directamente la cámara con autofoco cercano, logrando lecturas rápidas sin tener que alejar o mover el libro.

---

## 8. Desafíos Técnicos Resueltos

| Desafío | Causa Raíz | Solución Aplicada |
| :--- | :--- | :--- |
| **Reseteo involuntario del formulario al escanear** | Al cargar borradores desde `localStorage`, los estados se sobrescribían con datos incompletos. | Se implementó persistencia reactiva en borrador (`draft_book_create`) con debounce para no perder datos manuales si el usuario alterna entre escaneo y tipeo. |
| **Fugas de memoria en la cámara móvil** | Al cerrar el modal del escáner en celulares, las pistas de video (`MediaStreamTrack`) quedaban bloqueadas en segundo plano impidiendo reabrir la cámara. | Se añadió un método de limpieza explícito (`stopScanner`) que recorre todos los elementos de video del DOM y ejecuta `track.stop()` sobre cada pista activa. |
| **Pérdida de relaciones de autores al actualizar libros** | En Prisma, actualizar una relación NxM (`BookAuthor`) requiere sincronizar tablas puente sin duplicar autores con el mismo nombre. | Se encapsuló la actualización en una transacción que limpia las relaciones anteriores de la tabla puente y resuelve los autores mediante `tx.author.upsert({ where: { name } })`. |
| **Imágenes pesadas subidas desde el móvil** | Fotos tomadas directamente con cámaras de 50 MP superaban el límite del payload de Vercel/Express (10 MB). | Se incorporó una compresión previa en el cliente (`image-compressor.ts`) mediante un canvas HTML5 que reduce las fotos a un máximo de 1200px y formato WebP antes del envío por red. |
