# Alma Lectora — Showcase Técnico

Plataforma de e-commerce y gestión de inventario para una librería independiente. Combina un catálogo público pensado para la experiencia de lectura con un panel de administración que automatiza la carga de libros mediante escaneo de códigos de barras (EAN-13), ingesta de metadatos vía ISBN y control transaccional de stock con cierre de ventas por WhatsApp.

> **Nota sobre este repositorio**: Este es un repositorio público de *showcase técnico*. El código fuente completo se mantiene privado por tratarse de un producto comercial. Aquí se documenta la arquitectura, las decisiones de diseño, los desafíos técnicos resueltos y las especificaciones del sistema.

---

## Índice

1. [Problema y Solución](#problema-y-solución)
2. [Funcionalidades Principales](#funcionalidades-principales)
3. [Vista Previa del Sistema (Capturas)](#vista-previa-del-sistema)
4. [Stack Tecnológico](#stack-tecnológico)
5. [Arquitectura del Sistema](#arquitectura-del-sistema)
6. [Decisiones Técnicas Destacadas](#decisiones-técnicas-destacadas)
7. [Desafíos Técnicos Resueltos](#desafíos-técnicos-resueltos)
8. [Estructura del Proyecto](#estructura-del-proyecto)
9. [Fragmentos de Código Destacados](#fragmentos-de-código-destacados)
10. [Documentación Adicional](#documentación-adicional)
11. [Estado Actual y Roadmap](#estado-actual-y-roadmap)

---

## Problema y Solución

### El problema
Las librerías independientes suelen enfrentar tres dificultades operativas al vender por internet:
1. **Carga de catálogo lenta y manual**: Cargar título, autor, editorial, sinopsis y portadas libro por libro lleva demasiado tiempo y genera errores frecuentes.
2. **Fricción en plataformas de e-commerce tradicionales**: Las plataformas genéricas cobran comisiones mensuales elevadas, resultan pesadas y no se adaptan al modelo de venta consultiva por redes sociales (donde los clientes prefieren acordar envíos o consultar recomendaciones por WhatsApp).
3. **Descontrol de inventario**: Vender por mensajes directos sin un sistema centralizado de stock provoca sobreventa de ejemplares únicos o combos.

### La solución
**Alma Lectora** resuelve estos puntos con un flujo pensado para el negocio:
* **Alta rápida por código de barras**: El admin escanea el código EAN-13 del libro físico con la cámara del celular. El sistema consulta una cascada de APIs (Google Books, Open Library y la Cámara Argentina del Libro), autocompleta los datos, traduce sinopsis si vienen en inglés y procesa la portada a WebP en el bucket propio.
* **Catálogo ágil y buscador inteligente**: Interfaz web rápida con buscador difuso (*fuzzy search*) tolerante a errores de tipeo sobre títulos y autores.
* **Checkout directo a WhatsApp con registro de leads**: El cliente arma su carrito (libros, accesorios o combos), completa sus datos de entrega y el sistema registra la orden en la base de datos antes de redirigir al chat con el pedido listo.
* **Control transaccional de stock**: El panel de administración permite confirmar pedidos descontando el inventario de forma atómica en PostgreSQL, incluso desglosando los componentes de combos promocionales.

---

## Funcionalidades Principales

### Para el cliente (Público)
* **Catálogo categorizado**: Navegación por géneros literarios, insignias dinámicas (*2x1*, *Oferta*, *Últimas unidades*) y sección de accesorios (velas literarias, señaladores).
* **Búsqueda difusa (Fuzzy Search)**: Búsqueda tolerante a faltas de ortografía o nombres incompletos utilizando trigramas en PostgreSQL.
* **Combos promocionales**: Paquetes de libros combinados con accesorios a precio promocional.
* **Carrito persistente**: Carrito de compras reactivo sincronizado en el almacenamiento local del navegador.
* **Checkout estructurado**: Formulario con validación de datos de entrega y generación de enlace directo a WhatsApp.

### Para el administrador (Panel privado)
* **Escáner óptico integrado**: Lector de código de barras desde el navegador con selección inteligente de lente (1X) y control de linterna.
* **Pipeline de enriquecimiento ISBN**: Autocompletado de datos en cascada (3 niveles de fallback) y optimización de portadas a WebP.
* **Editor de contenido enriquecido**: Editor WYSIWYG para formatear sinopsis y descripciones de productos.
* **Gestión de pedidos**: Listado y seguimiento de órdenes pendientes, confirmadas o canceladas.
* **Ajuste rápido de inventario**: Modificación ágil de stock unitario y precios promocionales por cantidad.
* **Configuración de tienda**: Parámetros globales (teléfono de WhatsApp, costos de envío, mínimos para envío gratis y avisos).

---

## Vista Previa del Sistema

### 🛍️ Catálogo Público & Experiencia de Compra

#### 1. Catálogo Principal con Filtros por Género e Insignias
Exploración visual del catálogo con portadas optimizadas en WebP, insignias de estado (*Novedad*, *Más vendido*, *Últimas unidades*) y filtros reactivos por categorías.

![Catálogo de Libros](assets/screenshots/01_catalog_libros.png)

#### 2. Búsqueda Difusa en Tiempo Real (PostgreSQL `pg_trgm`)
Buscador predictivo tolerante a errores de escritura utilizando índices GIN y similitud de trigramas.

![Búsqueda Difusa](assets/screenshots/02_catalog_fuzzy_search.png)

#### 3. Ficha de Detalle de Producto
Vista con sinopsis completa, metadatos bibliográficos (ISBN, autor, editorial), precio unitario y promociones por cantidad.

![Detalle de Libro](assets/screenshots/03_book_detail.png)

#### 4. Carrito de Compras & Flujo de Checkout en 3 Pasos
Carrito reactivo sincronizado en `localStorage` y asistente de checkout con validación de datos de entrega y generación de orden de compra antes de redirigir a WhatsApp.

| Carrito de Compras Lateral | Paso 1: Envío y Dirección |
|---|---|
| ![Carrito](assets/screenshots/04_cart_drawer.png) | ![Envío](assets/screenshots/05_checkout_shipping.png) |

| Paso 2: Datos Personales | Paso 3: Resumen & WhatsApp |
|---|---|
| ![Datos Personales](assets/screenshots/06_checkout_personal_info.png) | ![Resumen y WhatsApp](assets/screenshots/07_checkout_summary.png) |

#### 5. Catálogo de Accesorios & Combos Literarios
Sección de complementos (separadores, velas aromáticas, figuras decorativas) con soporte de promociones por volumen (ej: 5x$10.000).

![Catálogo de Accesorios](assets/screenshots/08_accesorios_catalog.png)

---

### ⚙️ Panel de Administración (Gestión Interna)

#### 1. Centro de Control & Autenticación
Portal seguro con rotación de Refresh Tokens (SHA-256) y hub modular de accesos rápidos.

| Login Administrativo | Hub Central de Control |
|---|---|
| ![Login](assets/screenshots/09_admin_login.png) | ![Dashboard](assets/screenshots/10_admin_dashboard.png) |

#### 2. Control de Inventario con Modificador Rápido de Stock
Tabla de gestión con actualización inline de existencias con un solo clic, control de estado (activo/archivado) y búsqueda instantánea.

![Tabla de Inventario](assets/screenshots/11_admin_books_table.png)

#### 3. Alta de Libros con Escáner de Código de Barras (ISBN) y Editor WYSIWYG
Integración con cámara para lectura de códigos EAN-13, consulta en cascada a APIs bibliográficas y editor de texto enriquecido (TipTap).

![Alta de Libro](assets/screenshots/12_admin_book_create.png)

#### 4. Pipeline de Pedidos & Cierre por WhatsApp
Gestión de leads entrantes, apertura de chat directo con un clic y confirmación transaccional con descuento atómico de stock.

![Gestión de Pedidos](assets/screenshots/13_admin_orders.png)

---

## Stack Tecnológico

### Frontend
* **React 19 + TypeScript**: Interfaz de usuario declarativa con tipado estricto.
* **Vite 8**: Herramienta de compilación rápida para desarrollo y empaquetado optimizado.
* **Tailwind CSS v4**: Estilos utilitarios para un diseño sobrio y responsive orientado a la lectura.
* **TanStack React Query v5**: Gestión del estado del servidor, caching en memoria e invalidación de datos.
* **Zustand**: Gestión del estado del carrito con middleware de persistencia en `localStorage`.
* **html5-qrcode**: Detección y lectura de códigos de barras EAN-13 mediante la API de cámara del dispositivo.
* **Tiptap (ProseMirror)**: Editor de texto enriquecido para sinopsis y descripciones.

### Backend
* **Node.js + Express 5**: API REST modular con soporte nativo de ESM y manejo asíncrono de errores.
* **Prisma ORM 7 + PostgreSQL**: Modelado relacional, migraciones declarativas y adaptador `@prisma/adapter-pg`.
* **PostgreSQL `pg_trgm`**: Extensión de base de datos para índices GIN y búsqueda por similitud de trigramas.
* **Zod**: Validación estricta de esquemas en middlewares antes de llegar a los controladores.
* **Sharp**: Procesamiento, redimensionado y conversión de imágenes a WebP en el servidor.
* **Supabase Storage**: Almacenamiento en la nube (bucket `catalog`) para servir imágenes optimizadas.
* **JWT + Cookies HttpOnly**: Autenticación segura con rotación estricta de Refresh Tokens (SHA-256 en base de datos).
* **Pino + Pino-HTTP**: Logging estructurado en formato JSON.
* **Helmet, CORS & Rate Limiter**: Capas de seguridad contra ataques comunes y limitación de peticiones por IP.

---

## Arquitectura del Sistema

El proyecto sigue una arquitectura cliente-servidor (SPA + REST API) organizada por módulos (*Feature-First*):

```
┌─────────────────────────────────────────────────────────────┐
│                    Cliente (React 19 + Vite)                │
│  - Catálogo & Carrito (Zustand)                             │
│  - Escáner de Cámara EAN-13 (html5-qrcode)                  │
│  - Cliente HTTP con cola de Refresh Silencioso              │
└──────────────────────────────┬──────────────────────────────┘
                               │ HTTPS / JSON + HttpOnly Cookies
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                 Backend (Node.js + Express 5)               │
│  ├── Middlewares: Helmet, CORS, RateLimit, Pino, Zod, Auth  │
│  ├── Módulos: Books, Accessories, Combos, Orders, Auth      │
│  └── Pipelines: Optimización WebP (Sharp) + Fallback ISBN   │
└──────────────┬───────────────────────────────┬──────────────┘
               │                               │
               ▼                               ▼
┌──────────────────────────────┐ ┌────────────────────────────┐
│   PostgreSQL + Prisma 7      │ │     Servicios Externos     │
│  - Tablas relacionales       │ │  - Google Books API        │
│  - Índices GIN (pg_trgm)     │ │  - Open Library API        │
│  - Transacciones ACID        │ │  - ISBN Argentina (CAL)    │
│  - Refresh Tokens (SHA-256)  │ │  - Supabase Storage (CDN)  │
└──────────────────────────────┘ └────────────────────────────┘
```

Para una explicación detallada del flujo de datos, responsabilidades por capa y diagramas entidad-relación, consultar [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Decisiones Técnicas Destacadas

1. **Autenticación con Refresh Token Rotation en base de datos**:
   * *Problema*: Los JWTs en `localStorage` son vulnerables a XSS y los JWTs puramente sin estado no se pueden revocar si una credencial se compromete.
   * *Solución*: Access Tokens de corta duración en cookies `HttpOnly` y Refresh Tokens con hash SHA-256 en PostgreSQL, rotándolos con cada uso.

2. **Búsqueda difusa en base de datos con `pg_trgm` vs. motores externos**:
   * *Problema*: Las búsquedas exactas con `LIKE` fallan ante errores tipográficos, pero montar Elasticsearch o Meilisearch sumaba costos e infraestructura innecesaria para esta escala.
   * *Solución*: Índices GIN trigramáticos en PostgreSQL con consultas vía `$queryRaw` y `LEFT JOIN LATERAL`.

3. **Cascada de resolución de metadatos en 3 niveles**:
   * *Problema*: Ninguna API pública contiene el 100% de los libros editados en Argentina y Latinoamérica.
   * *Solución*: Cascada secuencial (Google Books $\rightarrow$ Open Library $\rightarrow$ Cámara Argentina del Libro) con micro-búsqueda de rescate de portadas y traducción de sinopsis.

4. **Descuento atómico de stock para combos y pedidos**:
   * *Problema*: Los combos promocionales combinan libros y accesorios del inventario; confirmar pedidos sin control transaccional podía causar sobreventas.
   * *Solución*: Transacciones ACID (`prisma.$transaction`) que validan y descuentan el stock de cada componente individualmente al confirmar la orden.

Para profundizar en el análisis de problemas, soluciones y trade-offs, consultar [docs/TECHNICAL_DECISIONS.md](docs/TECHNICAL_DECISIONS.md).

---

## Desafíos Técnicos Resueltos

* **Selección de lente de cámara en dispositivos móviles**: En teléfonos con múltiples sensores (gran angular, 1X, macro), los navegadores solían abrir por defecto el lente 0.5x sin foco cercano. Se implementó un algoritmo de selección que filtra etiquetas de hardware para fijar el sensor 1X principal.
* **Manejo concurrente de 401 en el frontend**: Múltiples peticiones fallando en paralelo por token expirado provocaban condiciones de carrera al refrescar la sesión. Se resolvió con un patrón de suscriptores (*Silent Refresh Queue*) en el cliente HTTP.
* **Normalización de portadas externas**: Portadas de fuentes públicas presentaban enlaces HTTP inseguros, imágenes pesadas o servidores caídos. El backend descarga la imagen, la convierte a WebP y la almacena en un CDN propio.

---

## Estructura del Proyecto

El código original del proyecto está estructurado de la siguiente forma:

```
alma-lectora/
├── client/                     # Frontend SPA en React + Vite
│   ├── src/
│   │   ├── components/ui/      # Componentes atómicos (Botones, Modales, Drawer, Badges)
│   │   ├── context/            # Estado global de carrito (Zustand persistido)
│   │   ├── features/
│   │   │   ├── admin/          # Panel de administración, escáner y formularios
│   │   │   ├── catalog/        # Catálogo, grilla de libros, filtros y detalle
│   │   │   └── checkout/       # Flujo de finalización de compra
│   │   ├── services/           # Cliente API con silent refresh, compresor de imágenes
│   │   └── types/              # Tipos TypeScript compartidos
│   └── package.json
│
└── server/                     # Backend REST API en Express + Prisma
    ├── prisma/
    │   └── schema.prisma       # Esquema de base de datos relacional
    ├── src/
    │   ├── config/             # Conexión a DB y cliente Supabase
    │   ├── middlewares/        # Auth, CORS, RateLimiter, ErrorHandler, ZodValidator
    │   ├── modules/
    │   │   ├── auth/           # Autenticación y rotación de tokens
    │   │   ├── books/          # Catálogo, búsqueda pg_trgm, lookup ISBN
    │   │   ├── accessories/    # Gestión de accesorios y categorías
    │   │   ├── combos/         # Combos relacionales de productos
    │   │   ├── orders/         # Captura de leads y confirmación atómica
    │   │   └── admin/          # Upload a Supabase y configuración
    │   └── utils/              # JWT, Logger (Pino), AppError, procesamiento de texto
    └── package.json
```

---

## Fragmentos de Código Destacados

Para consultar implementaciones técnicas concretas, revisá los fragmentos documentados y sanitizados en [`snippets/`](snippets/README.md):

* **Frontend**:
  * [`silent-refresh-queue.ts`](snippets/client/silent-refresh-queue.ts): Patrón de cola de suscripción para refresco de sesión concurrente.
  * [`camera-sensor-picker.tsx`](snippets/client/camera-sensor-picker.tsx): Heurística de selección de sensor 1X y ciclo de vida de cámara.
* **Backend**:
  * [`isbn-lookup-cascade.ts`](snippets/server/isbn-lookup-cascade.ts): Pipeline de resolución de metadatos en 3 niveles y WebP.
  * [`pg-trgm-search.ts`](snippets/server/pg-trgm-search.ts): Búsqueda difusa trigramática con `LATERAL JOIN` en PostgreSQL.
  * [`atomic-combo-stock-transaction.ts`](snippets/server/atomic-combo-stock-transaction.ts): Transacción atómica ACID para deducción de stock en combos.

---

## Documentación Adicional

* 📐 [Arquitectura y Modelado de Datos](docs/ARCHITECTURE.md)
* 🧠 [Decisiones Técnicas y Trade-offs](docs/TECHNICAL_DECISIONS.md)
* 📡 [Especificación de la API REST](docs/API_SPECIFICATION.md)

---

## Estado Actual y Roadmap

### Estado actual
* [x] Catálogo público con filtros, búsqueda difusa y ordenamiento.
* [x] Carrito de compras persistente y derivación de pedidos a WhatsApp.
* [x] Autenticación administrativa con JWT y rotación de refresh tokens.
* [x] Panel de administración completo (Libros, Accesorios, Combos, Pedidos, Configuración).
* [x] Escáner de código de barras físico con control de sensor y linterna.
* [x] Ingesta automática de libros por ISBN con fallback de 3 niveles y optimización WebP.
* [x] Transacciones atómicas de control de inventario.

### Roadmap
* [ ] Generación automática de reportes de ventas mensuales en PDF/Excel.
* [ ] Integración opcional de pasarela de pago (Mercado Pago) para cobro automatizado.
* [ ] Notificaciones automáticas por correo electrónico al registrar un pedido.
