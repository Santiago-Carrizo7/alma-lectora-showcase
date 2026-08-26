# Snippets de Código — Alma Lectora Showcase

Esta sección contiene fragmentos de código del proyecto real, sanitizados y seleccionados para mostrar cómo resolví problemas puntuales de concurrencia, hardware y base de datos.

---

## Frontend (`snippets/client/`)

### 1. [`silent-refresh-queue.ts`](client/silent-refresh-queue.ts)
* **Qué hace**: Cola de suscriptores para refresh de sesión.
* **Problema resuelto**: Evita condiciones de carrera cuando varias peticiones del dashboard reciben un 401 casi al mismo tiempo. Solo la primera dispara el refresco de token y las demás esperan en cola para reintentar con las nuevas cookies.

### 2. [`camera-sensor-picker.tsx`](client/camera-sensor-picker.tsx)
* **Qué hace**: Selección de sensor 1X y ciclo de vida de cámara.
* **Problema resuelto**: En celulares con varias cámaras, descarta lentes ultra gran angular (0.5x) y macro sin autofoco cercano, forzando el sensor 1X principal y liberando las pistas de video al cerrar el modal.

---

## Backend (`snippets/server/`)

### 3. [`isbn-lookup-cascade.ts`](server/isbn-lookup-cascade.ts)
* **Qué hace**: Ingesta por ISBN con fallbacks en cascada.
* **Problema resuelto**: Consulta secuencialmente Google Books, Open Library y la Cámara Argentina del Libro (CAL), con micro-búsqueda de rescate de portadas y conversión automática a WebP en el storage.

### 4. [`pg-trgm-search.ts`](server/pg-trgm-search.ts)
* **Qué hace**: Búsqueda difusa con `pg_trgm` y `LATERAL JOIN`.
* **Problema resuelto**: Búsqueda tolerante a faltas de ortografía sobre títulos y autores al mismo tiempo, calculando relevancia y agrupando autores en una sola consulta SQL vía `$queryRaw`.

### 5. [`atomic-combo-stock-transaction.ts`](server/atomic-combo-stock-transaction.ts)
* **Qué hace**: Transacción de inventario para combos y pedidos.
* **Problema resuelto**: Al confirmar una orden, descompone los combos promocionales en sus productos individuales (libros y accesorios), valida existencias y descuenta el stock de forma atómica para evitar sobreventas.
