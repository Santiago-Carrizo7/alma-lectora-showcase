# Arquitectura del Sistema — Alma Lectora

Este documento describe la estructura arquitectónica, el modelo de datos relacional y los flujos de información del proyecto **Alma Lectora**.

---

## 1. Principios de Diseño y Visión General

El sistema está estructurado como una aplicación cliente-servidor (SPA en React + REST API en Express) con base de datos PostgreSQL.

```
┌─────────────────────────────────────────────────────────────┐
│                 Frontend (React 19 + Vite)                  │
│                                                             │
│   [Vistas Públicas]               [Panel Administrativo]    │
│   - Catálogo & Filtros            - Gestión de Inventario   │
│   - Buscador Trigramático         - Escáner EAN-13 Cámara   │
│   - Carrito Local (Zustand)       - Control de Pedidos      │
│   - Checkout WhatsApp             - Configuración Tienda    │
│                                                             │
│              └───────────────┬────────────────┘             │
│                              │ TanStack Query + api-client  │
└──────────────────────────────┼──────────────────────────────┘
                               │ HTTPS / JSON + HttpOnly Cookies
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                 Backend (Node.js + Express 5)               │
│                                                             │
│   [Middlewares Globales]                                    │
│   Helmet CSP | CORS | RateLimiter | Pino-HTTP | ZodValidate │
│                                                             │
│   [Módulos Feature-First]                                   │
│   ├── auth/         -> JWT + Refresh Token Rotation (SHA256)│
│   ├── books/        -> CRUD + pg_trgm Search + ISBN Lookup  │
│   ├── accessories/  -> Categorías y stock de complementos   │
│   ├── combos/       -> Bundles y relaciones NxM             │
│   ├── orders/       -> Lead Capture + Confirmación Atómica  │
│   └── admin/        -> Pipeline Sharp WebP + Supabase       │
└──────────────┬───────────────────────────────┬──────────────┘
               │                               │
               ▼                               ▼
┌──────────────────────────────┐ ┌────────────────────────────┐
│   PostgreSQL (Prisma ORM 7)  │ │     Servicios Externos     │
│                              │ │                            │
│  - books / authors (pg_trgm) │ │  - Google Books API        │
│  - combo_books (NxM)         │ │  - Open Library API        │
│  - order_leads (JSON items)  │ │  - Cámara Arg. Libro (CAL) │
│  - refresh_tokens (SHA-256)  │ │  - Supabase Storage Bucket │
│  - Transacciones ACID        │ │  - MyMemory Translation    │
└──────────────────────────────┘ └────────────────────────────┘
```

### Criterios de diseño:
* **Separación de capas**: El cliente no conoce la lógica interna de stock de combos ni las consultas a APIs externas; se comunica por contratos REST con validación Zod.
* **Estructura Feature-First**: El backend agrupa rutas, controladores estáticos, servicios y esquemas Zod por módulo (`modules/<domain>/`).
* **Manejo de errores centralizado**: Aprovechando las promesas asíncronas de Express 5, los controladores lanzan `AppError` directamente hacia el middleware global de errores sin wrappers innecesarios de `try/catch`.
* **Validación temprana**: Cualquier payload, query param o path param pasa por `validateSchema(zodSchema)` antes de entrar a la capa de servicios.

---

## 2. Flujos de Datos Principales

### 2.1. Búsqueda de Libros y Catálogo con `pg_trgm`

El backend implementa un flujo dual para la consulta del catálogo:
1. **Sin búsqueda activa**: Utiliza consultas estándar de Prisma ORM con paginación (`skip`/`take`), filtrado por género o badge promocional, ordenadas por fecha de creación.
2. **Con búsqueda activa (Fuzzy Search)**: Ejecuta una consulta SQL nativa (`$queryRaw`) que calcula el puntaje de similitud trigramática (`similarity()`) sobre el título del libro, título original y nombres de autores (mediante un `LATERAL JOIN`), ordenando los resultados por relevancia.

```mermaid
sequenceDiagram
    autonumber
    actor User as Cliente
    participant FE as React Frontend
    participant BE as Express API (BooksService)
    participant DB as PostgreSQL (pg_trgm)

    User->>FE: Escribe término de búsqueda (ej: "Garsia Markes")
    FE->>BE: GET /api/v1/books?search=Garsia+Markes&page=1&limit=24
    BE->>BE: Zod valida parámetros de query
    alt Búsqueda vacía
        BE->>DB: prisma.book.findMany({ where: { isActive: true }, skip, take })
    else Búsqueda activa
        BE->>DB: SELECT b.*, GREATEST(similarity(b.title, q), similarity(a.name, q)) AS _score FROM books b LEFT JOIN LATERAL (...) WHERE (b.title % q OR a.name % q) ORDER BY _score DESC
    end
    DB-->>BE: Registros coincidentes + Total (COUNT(*) OVER())
    BE->>BE: Inyecta versión de timestamp en coverUrl para caché
    BE-->>FE: HTTP 200 { data: [...], meta: { total, page, limit } }
    FE-->>User: Renderiza grilla de libros ordenada por relevancia
```

---

### 2.2. Flujo de Pedidos y Conversión a WhatsApp

El flujo de compra evita pedir tarjetas de crédito en la web y utiliza el canal de WhatsApp manteniendo control total del inventario:

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Cliente
    participant FE as React Client
    participant BE as Express API (OrdersService)
    participant DB as PostgreSQL
    actor Admin as Administrador
    participant WA as WhatsApp API

    Customer->>FE: Completa datos de envío en Checkout y clickea "Comprar"
    FE->>BE: POST /api/v1/orders/lead { items: [...], customerData, totalAmount }
    BE->>DB: Valida disponibilidad y estado activo de cada ítem
    BE->>DB: Crea OrderLead en estado 'PENDING_WHATSAPP' con snapshot JSON
    BE-->>FE: HTTP 201 { id: "uuid", status: "PENDING_WHATSAPP" }
    FE->>WA: Redirige a wa.me/<phone>?text=<Mensaje preformateado>
    Note over Customer,WA: Cliente envía el mensaje y acuerda pago con el Admin

    Admin->>FE: Abre panel de Pedidos y selecciona "Confirmar Pedido"
    FE->>BE: PATCH /api/v1/orders/admin/:id/status { status: "CONFIRMED" }
    BE->>DB: prisma.$transaction(async (tx) => { ... })
    Note over BE,DB: Valida stock disponible de cada libro, accesorio o combo
    Note over BE,DB: Descuenta stock atómicamente: decrement(qty)
    Note over BE,DB: Actualiza estado del lead a 'CONFIRMED'
    DB-->>BE: Transacción confirmada (COMMIT)
    BE-->>FE: HTTP 200 { order actualizada }
    FE-->>Admin: Muestra toast de confirmación y actualiza tabla
```

---

### 2.3. Pipeline de Ingesta por ISBN y Optimización de Portadas

Al escanear un código de barras en el panel administrativo, el sistema ejecuta una cascada de consultas con descarga y conversión a WebP:

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Administrador
    participant Scan as Escáner / Formulario
    participant BE as BooksService
    participant GB as Google Books API
    participant OL as Open Library API
    participant CAL as ISBN Argentina (CAL)
    participant Sharp as Sharp Processor
    participant Supa as Supabase Storage Bucket

    Admin->>Scan: Escanea código EAN-13 físico
    Scan->>BE: GET /api/v1/books/lookup/:isbn
    
    rect rgb(240, 245, 255)
        Note over BE,CAL: Cascada de resolución de metadatos
        BE->>GB: Nivel 1: GET /volumes?q=isbn:{isbn} (Timeout 4s)
        alt Éxito en Google Books
            GB-->>BE: Título, autores, sinopsis, portada original
        else Falla o no encontrado
            BE->>OL: Nivel 2: GET /api/books?bibkeys=ISBN:{isbn} (Timeout 4s)
            alt Éxito en Open Library
                OL-->>BE: Título, autores, portada OpenLibrary
            else Falla o no encontrado
                BE->>CAL: Nivel 3: GET /api/books?isbn={isbn} (CAL)
                CAL-->>BE: Título local argentino, autor, sinopsis en español
            end
        end
    end

    opt Si hay sinopsis en inglés
        BE->>BE: Limpia HTML y traduce párrafos vía MyMemory API
    end

    opt Si falta portada pero se obtuvo título/autor
        BE->>GB: Micro-consulta: intitle:{title}+inauthor:{author}
        GB-->>BE: Portada recuperada
    end

    rect rgb(245, 255, 240)
        Note over BE,Supa: Pipeline de imagen WebP
        BE->>BE: Descarga imagen externa en Buffer
        BE->>Sharp: Redimensiona (max 800px) y convierte a WebP (Q: 80)
        Sharp-->>BE: Buffer optimizado .webp
        BE->>Supa: Sube archivo a bucket 'catalog'
        Supa-->>BE: URL pública CDN de Supabase
    end

    BE-->>Scan: HTTP 200 { title, authors, synopsis, coverUrl: "https://...supabase...webp" }
    Scan-->>Admin: Autocompleta todos los campos del formulario
```

---

### 2.4. Flujo de Autenticación y Refresh Token Rotation

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Admin
    participant Client as Frontend (api-client)
    participant Server as Auth Module
    participant DB as PostgreSQL (refresh_tokens)

    Admin->>Client: Ingresa email y contraseña
    Client->>Server: POST /api/v1/auth/login
    Server->>DB: Busca usuario y compara hash bcrypt
    Server->>DB: Inserta hash SHA-256 del nuevo Refresh Token
    Server-->>Client: Set-Cookie: access_token (1d), refresh_token (7d) [HttpOnly]
    
    Note over Client,Server: Navegación normal hasta que expira el access_token...

    Client->>Server: GET /api/v1/admin/orders (Token expirado)
    Server-->>Client: HTTP 401 Unauthorized
    
    rect rgb(255, 245, 240)
        Note over Client: Silent Refresh Queue (Deduplica requests concurrentes)
        Client->>Server: POST /api/v1/auth/refresh (Envía cookie refresh_token)
        Server->>DB: Busca token por hash SHA-256 y valida que revoked == false
        Server->>DB: Marca token anterior como revoked = true
        Server->>DB: Genera e inserta nuevo Refresh Token (Rotation)
        Server-->>Client: Set-Cookie: nuevos access_token y refresh_token
    end

    Client->>Server: Reintenta GET /api/v1/admin/orders con nuevo token
    Server-->>Client: HTTP 200 OK
```

---

## 3. Modelo de Datos Relacional (Prisma Schema)

El esquema de la base de datos está normalizado para soportar relaciones muchos a muchos entre libros y autores, bundles de combos promocionales y control de sesiones.

```mermaid
erDiagram
    User ||--o{ RefreshToken : "posee"
    Book ||--|{ BookAuthor : "escrito por"
    Author ||--|{ BookAuthor : "participa en"
    Book ||--o{ ComboBook : "incluido en"
    Combo ||--|{ ComboBook : "contiene"
    Accessory ||--o{ ComboAccessory : "incluido en"
    Combo ||--|{ ComboAccessory : "contiene"
    AccessoryCategory ||--o{ Accessory : "clasifica"

    User {
        uuid id PK
        varchar email UK
        varchar password_hash
        enum rol "ADMIN"
        boolean activo
        timestamp created_at
        timestamp updated_at
    }

    RefreshToken {
        uuid id PK
        varchar token_hash UK "SHA-256"
        uuid user_id FK
        boolean revoked
        timestamp expires_at
        timestamp created_at
    }

    Book {
        uuid id PK
        varchar isbn UK
        varchar title "Index GIN pg_trgm"
        varchar original_title "Index GIN pg_trgm"
        varchar google_books_id UK
        varchar published_date
        varchar language
        text synopsis
        text cover_url
        text_array additional_images
        decimal price
        int promo_quantity
        decimal promo_price
        int stock
        varchar badge
        varchar genre
        boolean is_active
        timestamp created_at
        timestamp updated_at
    }

    Author {
        uuid id PK
        varchar name UK "Index GIN pg_trgm"
        timestamp created_at
    }

    BookAuthor {
        uuid book_id PK,FK
        uuid author_id PK,FK
    }

    AccessoryCategory {
        uuid id PK
        varchar slug UK
        varchar label
        varchar emoji
        int order
        boolean is_active
        timestamp created_at
        timestamp updated_at
    }

    Accessory {
        uuid id PK
        varchar title
        text description
        decimal price
        int promo_quantity
        decimal promo_price
        int stock
        varchar category
        text cover_url
        text_array additional_images
        boolean is_active
        timestamp created_at
        timestamp updated_at
    }

    Combo {
        uuid id PK
        varchar title
        text description
        decimal price
        int promo_quantity
        decimal promo_price
        text cover_url
        text_array additional_images
        int stock
        boolean is_active
        timestamp created_at
        timestamp updated_at
    }

    ComboBook {
        uuid combo_id PK,FK
        uuid book_id PK,FK
        int quantity
    }

    ComboAccessory {
        uuid combo_id PK,FK
        uuid accessory_id PK,FK
        int quantity
    }

    OrderLead {
        uuid id PK
        varchar customer_name
        varchar customer_phone
        varchar customer_email
        varchar customer_dni
        varchar postal_code
        text address
        json items
        decimal total_amount
        enum status "PENDING_WHATSAPP | CONFIRMED | CANCELLED"
        timestamp created_at
    }

    StoreConfig {
        uuid id PK
        varchar whatsapp_phone
        varchar instagram_url
        decimal shipping_cost
        decimal free_shipping_min
        text banner_message
        boolean is_store_open
        timestamp updated_at
    }
```

---

## 4. Arquitectura de Seguridad

1. **Content Security Policy (CSP)**: Configurado mediante `helmet` permitiendo conexiones de imágenes y datos únicamente a los orígenes requeridos (`Supabase Storage`, `Google Books`, `Open Library`, `Google Fonts`).
2. **CORS Restrictivo**: Configurado con orígenes explícitos permitidos y habilitación de `credentials: true` para la transmisión de cookies seguras.
3. **Protección contra Fuerza Bruta**: Rate limiter global aplicado a todas las rutas y limitadores específicos más restrictivos sobre `/api/v1/auth/login` y endpoints de lookup externo.
4. **Almacenamiento de Tokens Hasheados**: Los tokens de refresco nunca se guardan en texto plano en la base de datos; solo se almacena su digest SHA-256 (`crypto.createHash('sha256')`).
5. **Mitigación de Timing Attacks en Login**: Cuando un email ingresado no existe en la base de datos, el backend ejecuta una comparación simulada de bcrypt contra un hash ficticio (`DUMMY_HASH`) para que el tiempo de respuesta sea indistinguible del caso donde la contraseña es incorrecta.
