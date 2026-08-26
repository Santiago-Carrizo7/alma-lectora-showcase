# Especificación de la API REST — Alma Lectora

La API está versionada bajo el prefijo `/api/v1` y sigue convenciones RESTful con respuestas en formato JSON.

---

## 1. Convenciones Globales

### Autenticación
* **Rutas Públicas**: No requieren credenciales (Catálogo, Accesorios, Combos, Configuración pública, Creación de Leads de Pedidos).
* **Rutas Protegidas (Admin)**: Requieren una cookie válida `access_token` generada tras autenticarse en `/api/v1/auth/login`.

### Formato de Errores
Todos los errores de validación (Zod) o de negocio (`AppError`) devuelven una estructura estándar:

```json
{
  "error": "Mensaje descriptivo del error"
}
```

Códigos de estado HTTP más comunes:
* `200 OK`: Consulta o actualización exitosa.
* `201 Created`: Recurso creado exitosamente.
* `204 No Content`: Eliminación exitosa sin cuerpo de respuesta.
* `400 Bad Request`: Parámetros inválidos o error de validación de esquema Zod.
* `401 Unauthorized`: Token no provisto, inválido o expirado.
* `403 Forbidden`: Permisos insuficientes para el recurso.
* `404 Not Found`: Recurso no encontrado.
* `429 Too Many Requests`: Límite de peticiones excedido (Rate Limit).
* `500 Internal Server Error`: Error no controlado en el servidor.

---

## 2. Módulo de Autenticación (`/api/v1/auth`)

### Iniciar Sesión
`POST /api/v1/auth/login`  
Establece las cookies `access_token` (1 día) y `refresh_token` (7 días) con bandera `HttpOnly`.

* **Body**:
```json
{
  "email": "admin@example.com",
  "password": "example-password"
}
```
* **Respuesta (200 OK)**:
```json
{
  "message": "Login exitoso",
  "user": {
    "id": "00000000-0000-0000-0000-000000000001",
    "email": "admin@example.com",
    "rol": "ADMIN"
  }
}
```

### Refrescar Sesión (Token Rotation)
`POST /api/v1/auth/refresh`  
Lee la cookie `refresh_token`, invalida el token actual en la base de datos, genera un nuevo par y actualiza las cookies.

* **Respuesta (200 OK)**:
```json
{
  "message": "Token renovado exitosamente"
}
```

### Cerrar Sesión
`POST /api/v1/auth/logout`  
Revoca el refresh token en la base de datos y limpia las cookies del cliente.

* **Respuesta (200 OK)**:
```json
{
  "message": "Sesión cerrada correctamente"
}
```

---

## 3. Módulo de Libros (`/api/v1/books`)

### Listar Libros (Público)
`GET /api/v1/books`  
Soporta paginación, filtros por género, insignia y búsqueda difusa por trigramas (`pg_trgm`).

* **Query Parameters**:
  * `search` (opcional, string): Término de búsqueda difusa sobre título o autor.
  * `genre` (opcional, string): Filtrar por género literario.
  * `badge` (opcional, string): Filtrar por insignia promocional (ej: `2x1`, `Oferta`).
  * `page` (opcional, int, default: `1`): Número de página.
  * `limit` (opcional, int, default: `24`, max: `100`): Cantidad de ítems por página.
  * `isActive` (opcional, boolean, default: `true`): Filtrar por estado activo.

* **Respuesta (200 OK)**:
```json
{
  "data": [
    {
      "id": "11111111-1111-1111-1111-111111111111",
      "isbn": "9789877253504",
      "title": "Cien Años de Soledad",
      "originalTitle": "Cien años de soledad",
      "authors": [
        { "id": "00000000-0000-0000-0000-000000000101", "name": "Gabriel García Márquez" }
      ],
      "synopsis": "Muchos años después, frente al pelotón de fusilamiento...",
      "coverUrl": "https://cdn.example.com/catalog/cover.webp?v=1724600000",
      "price": "24500.00",
      "stock": 5,
      "badge": "Recomendado",
      "genre": "Ficción",
      "isActive": true
    }
  ],
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 24
  }
}
```

### Ingesta y Lookup por ISBN (Admin)
`GET /api/v1/books/lookup/:isbn`  
Consulta la cascada de 3 niveles de APIs externas, traduce la sinopsis si es necesario y optimiza la portada a WebP.

* **Parámetros**: `isbn` (10 o 13 dígitos numéricos).
* **Respuesta (200 OK)**:
```json
{
  "title": "El Aleph",
  "originalTitle": "El Aleph",
  "googleBooksId": "example_gb_id_123",
  "authors": ["Jorge Luis Borges"],
  "synopsis": "Colección de cuentos...",
  "coverUrl": "https://cdn.example.com/catalog/auto-generated.webp",
  "publishedDate": "1949",
  "language": "es"
}
```

### Crear Libro (Admin)
`POST /api/v1/books`

* **Body**:
```json
{
  "isbn": "9789877253504",
  "title": "Cien Años de Soledad",
  "originalTitle": "Cien años de soledad",
  "authors": ["Gabriel García Márquez"],
  "synopsis": "Sinopsis del libro...",
  "coverUrl": "https://cdn.example.com/catalog/cover.webp",
  "price": "24500.00",
  "stock": 8,
  "badge": "Oferta",
  "genre": "Novela"
}
```

### Actualización Rápida de Stock (Admin)
`PATCH /api/v1/books/:id/stock`

* **Body**:
```json
{
  "stock": 12
}
```

---

## 4. Módulo de Pedidos (`/api/v1/orders`)

### Registrar Lead de Pedido (Público)
`POST /api/v1/orders/lead`  
Valida la existencia de los ítems y registra la intención de compra antes de redirigir a WhatsApp.

* **Body**:
```json
{
  "customerName": "Juan Pérez",
  "customerPhone": "+5491100000000",
  "customerEmail": "cliente@example.com",
  "customerDni": "00000000",
  "postalCode": "1000",
  "address": "Calle Falsa 123, Depto 4B",
  "items": [
    {
      "id": "11111111-1111-1111-1111-111111111111",
      "type": "BOOK",
      "title": "Cien Años de Soledad",
      "price": "24500.00",
      "quantity": 1
    }
  ],
  "totalAmount": "24500.00"
}
```
* **Respuesta (201 Created)**:
```json
{
  "id": "00000000-0000-0000-0000-000000000010",
  "status": "PENDING_WHATSAPP",
  "createdAt": "2026-08-25T20:00:00.000Z"
}
```

### Confirmar / Cancelar Pedido con Transacción de Stock (Admin)
`PATCH /api/v1/orders/admin/:id/status`  
Al enviar `status: "CONFIRMED"`, el servidor ejecuta una transacción ACID que descuenta atómicamente el stock de libros, accesorios o descompone combos.

* **Body**:
```json
{
  "status": "CONFIRMED"
}
```
* **Respuesta (200 OK)**:
```json
{
  "id": "00000000-0000-0000-0000-000000000010",
  "status": "CONFIRMED",
  "updatedAt": "2026-08-25T20:05:00.000Z"
}
```

---

## 5. Módulo de Accesorios y Combos

### Listar Accesorios (Público)
`GET /api/v1/accessories?category=velas&page=1&limit=20`

### Listar Combos Promocionales (Público)
`GET /api/v1/combos`  
Devuelve los combos activos con el detalle de sus libros y accesorios incluidos.

* **Respuesta (200 OK)**:
```json
[
  {
    "id": "22222222-2222-2222-2222-222222222222",
    "title": "Pack Lectura & Relax",
    "description": "Incluye 1 libro a elección + Vela de Soja + Señalador artesanal",
    "price": "32000.00",
    "coverUrl": "https://cdn.example.com/catalog/combo.webp",
    "books": [
      {
        "quantity": 1,
        "book": {
          "id": "11111111-1111-1111-1111-111111111111",
          "title": "El Aleph"
        }
      }
    ],
    "accessories": [
      {
        "quantity": 1,
        "accessory": {
          "id": "33333333-3333-3333-3333-333333333333",
          "title": "Vela de Soja Lavanda"
        }
      }
    ]
  }
]
```

---

## 6. Módulo de Configuración (`/api/v1/config`)

### Obtener Configuración de la Tienda (Público)
`GET /api/v1/config`

* **Respuesta (200 OK)**:
```json
{
  "whatsappPhone": "5491100000000",
  "instagramUrl": "https://www.instagram.com/tienda_ejemplo/",
  "shippingCost": "3500.00",
  "freeShippingMin": "40000.00",
  "bannerMessage": "Envíos gratis en compras superiores a $40.000",
  "isStoreOpen": true
}
```
