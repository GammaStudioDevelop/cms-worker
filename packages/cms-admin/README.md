# Panel CMS compartido (`@gammastudio/cms-worker/admin`)

Panel de administración para los sitios de Gamma Studio. Es un conjunto de componentes Astro + TypeScript que se
instala desde git y se configura con **un solo archivo**, `gammacms.config.json`: de ahí salen las pestañas, los
formularios, el tema y las opciones de imágenes. Se distribuye como **código fuente** (no tiene build propio) y habla
con el backend del sitio (`cms-worker`) a través de `site.apiBase`.

Esta guía es para quien configura un sitio nuevo. Los ejemplos usan nombres inventados (`ejemplo.com`, "Mi Tienda").

**Contenido**

1. [Instalación e integración en un sitio](#1-instalación-e-integración-en-un-sitio)
2. [Referencia de configuración](#2-referencia-de-configuración)
3. [Ejemplos cortos](#3-ejemplos-cortos)
4. [Subdominio del panel](#4-subdominio-del-panel-siteadminhost)
5. [Extensiones](#5-extensiones)
6. [Seguridad](#6-seguridad)
7. [Migrar desde v1](#7-migrar-desde-v1)
8. [Desarrollo del paquete](#8-desarrollo-del-paquete)

---

## 1. Instalación e integración en un sitio

### 1.1 Dependencia

El sitio necesita Astro 7+ y Tailwind 4+ (el panel los declara como `peerDependencies`). El paquete se instala desde
la raíz del repo `cms-worker`, que reexpone el panel en `./admin`:

```json
{
  "dependencies": {
    "@gammastudio/cms-worker": "github:GammaStudioDevelop/cms-worker#<tag>"
  }
}
```

- Usá siempre un **tag** (`#v0.4.0`, `#<tag>`), no una rama.
- **No** uses la forma `...#<tag>&path:packages/cms-admin`: el pnpm de Workers Builds no la soporta. Con la dependencia
  de arriba alcanza, porque la raíz ya expone el panel.
- jSquash (`@jsquash/webp`, `@jsquash/avif`, el optimizador de imágenes del navegador) viene como dependencia del
  paquete: no hace falta agregarlo al sitio.

Lo que el sitio importa:

| Import | Qué es |
|---|---|
| `@gammastudio/cms-worker/admin` | API en JS: `loadConfig`, `resolveTab`, `cmsStaticPaths`, `cmsHostRedirect`, `defineExtensions`, `registerExtension`... |
| `@gammastudio/cms-worker/admin/components/CmsPage.astro` | La página completa del panel |
| `@gammastudio/cms-worker/admin/styles/cms.css` | CSS del panel (Tailwind + tokens `--color-cms-*`) |
| `@gammastudio/cms-worker/admin/schema/gammacms.config.schema.json` | JSON Schema para autocompletar en el editor |

### 1.2 Archivos que quedan en el sitio

| Archivo | Para qué |
|---|---|
| `gammacms.config.json` | La configuración (sección 2) |
| `src/pages/admin/cms/[...tab].astro` | La página del panel (una sola, sirve todas las pestañas) |
| `src/cms/adapter.ts` *(SSR, opcional)* | `access` (¿puede entrar?) y `loadInitial` (datos iniciales) |
| `src/cms/extensions.ts` *(opcional)* | Extensiones propias del sitio (sección 5) |
| `src/styles/cms.css` *(solo con extensiones con clases Tailwind propias)* | Ver 1.5 |

Para tener autocompletado en el editor, empezá el JSON con:

```json
{ "$schema": "https://raw.githubusercontent.com/GammaStudioDevelop/cms-worker/main/packages/cms-admin/schema/gammacms.config.schema.json", "version": 2 }
```

### 1.3 Página del panel, variante SSR (la que se usa con D1 o con acceso validado en el servidor)

```astro
---
// src/pages/admin/cms/[...tab].astro
import { cmsHostRedirect, resolveTab } from '@gammastudio/cms-worker/admin';
import CmsPage from '@gammastudio/cms-worker/admin/components/CmsPage.astro';
import config from '../../../../gammacms.config.json';
import extensions from '../../../cms/extensions'; // solo si hay pestañas de tipo "extension"
import * as adapter from '../../../cms/adapter';

export const prerender = false; // SSR. NO exportes getStaticPaths acá: Astro avisa "getStaticPaths() ignored".

// Con `site.adminHost`, el panel se sirve solo desde ese subdominio (sección 4). Sin esa clave devuelve null.
const hostRedirect = cmsHostRedirect(config, Astro.url);
if (hostRedirect) return hostRedirect;

const tab = resolveTab(config, Astro.params.tab); // slug desconocido -> null
if (!tab) return new Response(null, { status: 404 });

const denied = await adapter.access(Astro); // Response 403 (o similar) si no puede entrar, null si sí
if (denied) return denied;

const initial = await adapter.loadInitial(Astro); // { data, collections } o null; si no pasás nada, el cliente pide GET {apiBase}/data
---

<CmsPage config={config} tab={tab} initial={initial} extensions={extensions} />
```

Notas:

- `resolveTab(config, undefined)` devuelve la pestaña con `default: true` o, si no hay, la primera: esa vive en
  `/admin/cms` (el `site.basePath`). Las demás en `/admin/cms/<slug>`.
- `initial` es opcional. Con `initial` el panel arranca sin pedir `GET {apiBase}/data`. Al cambiar de pestaña el panel
  manda el header `X-Gamma-Cms-Handoff: 1`; si tu `loadInitial` lo ve, puede devolver `null` (el panel ya tiene el
  estado en memoria) y ahorrarse la lectura.
- `extensions` es obligatorio si el JSON tiene pestañas `type: "extension"`: si falta alguna, el build falla con un
  mensaje que dice cuál.
- `config` puede ser el JSON tal cual: `CmsPage` lo normaliza, aplica los defaults y lo valida. Si hay errores, el
  build/render falla con la ruta de cada clave inválida (`tabs[2].fields[0].type`).

### 1.4 Variante estática (prerender)

Para sitios sin SSR (el acceso lo pone Cloudflare Access en el borde y los datos llegan por `GET {apiBase}/data` desde
el navegador):

```astro
---
import { cmsStaticPaths, resolveTab } from '@gammastudio/cms-worker/admin';
import CmsPage from '@gammastudio/cms-worker/admin/components/CmsPage.astro';
import config from '../../../../gammacms.config.json';

export const prerender = true;
export const getStaticPaths = () => cmsStaticPaths(config); // una página por pestaña; la default va en /admin/cms

const tab = resolveTab(config, Astro.params.tab);
if (!tab) return new Response(null, { status: 404 });
---

<CmsPage config={config} tab={tab} />
```

`getStaticPaths` **solo** va con `prerender = true`. En estático no hay `Astro.url` útil para `cmsHostRedirect`: si usás
`adminHost`, hacé la redirección con una regla de Cloudflare (sección 4).

### 1.5 CSS del sitio

El panel trae su propio CSS (lo carga `CmsLayout`), así que **sin extensiones no hace falta tocar el CSS del sitio**.
Si una extensión usa clases Tailwind propias, el componente de la extensión importa un `src/styles/cms.css` del sitio:

```css
/* src/styles/cms.css */
@import "@gammastudio/cms-worker/admin/styles/cms.css";
@source "../cms"; /* carpeta donde están tus extensiones */
```

```astro
---
// src/cms/mi-extension/MiExtension.astro
import '../../styles/cms.css';
---
```

Astro lo empaqueta solo en la página de esa pestaña. El `@source` es necesario porque Tailwind v4 ignora
`node_modules` al detectar clases. Las extensiones usan los tokens del panel (`bg-cms-surface`, `text-cms-main`,
`border-cms-border`, `bg-cms-accent`, `font-cms-display`...), no los del sitio.

### 1.6 `astro.config.mjs`

```js
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  vite: {
    plugins: [tailwindcss()],
    // El panel se distribuye como fuente (.astro / .ts): Vite tiene que compilarlo.
    ssr: { noExternal: ['@gammastudio/cms-worker'] },
    // Solo si el sitio usa la optimización de imágenes del panel (jSquash):
    // los .wasm se cargan con new URL(..., import.meta.url) y el pre-bundle de dev rompería esas rutas,
    // y el Worker del optimizador importa los códecs con import() dinámico (necesita formato ES).
    optimizeDeps: { exclude: ['@jsquash/webp', '@jsquash/avif'] },
    worker: { format: 'es' },
  },
});
```

- `ssr.noExternal` es lo que resuelve el error típico de build al importar los `.astro` desde `node_modules`.
- `optimizeDeps` y `worker.format` solo hacen falta si prendés `images.optimizeImages` (o la prendés en algún campo).
  Con `removeBackground: true` (servidor) no se necesitan.
- Si el sitio usa el adaptador de Cloudflare, el resto de la config del sitio no cambia.

---

## 2. Referencia de configuración

Archivo `gammacms.config.json`, **versión 2**. Columnas: **Por defecto** es el valor real que aplica `normalizeConfig`
(o el widget del cliente, donde se aclara). "—" = clave opcional sin valor: sin ella no pasa lo que describe la última
columna.

**Cómo valida:** una clave de tipo/valor inválido es un **error** (el panel no arranca y el mensaje trae la ruta
exacta). Una clave desconocida es un **aviso** (se ignora, con sugerencia: `¿"currency"?`). Las pestañas y los campos
solo admiten las claves de su tipo.

### 2.1 Raíz

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `$schema` | texto | URL del schema del repo | Autocompletado en el editor. Se completa solo al normalizar. |
| `version` | `2` | — | Obligatoria. Sin `version` y con `tabs`, se asume 2 con un aviso; sin `version` ni `tabs` se lee como v1 (sección 7). Otro número es error. |
| `site` | objeto | — | **Obligatorio** (mínimo `site.id`). |
| `theme` | objeto | `{}` (colores del paquete) | Colores y tipografías del panel. |
| `images` | objeto | ver 2.4 | Optimización de fotos, variantes y quitado de fondo. |
| `capabilities` | objeto | ver 2.5 | Qué ofrece el backend. |
| `tabs` | lista | — | **Obligatoria**, al menos una. Cada pestaña es una página del panel; el orden del JSON es el del menú. |

### 2.2 `site`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `id` | texto `[a-z0-9_-]` | — | **Obligatorio y fijo.** Prefijo de localStorage (`cms:<id>:`) donde se guardan los borradores: si lo cambiás después de publicar, se pierden los borradores en curso. |
| `name` | texto | el `id` | Nombre del sitio. |
| `adminTitle` | texto | `"Panel de administración"` | Texto de la barra superior. Va también en el `<title>` de cada página. |
| `homeUrl` | `"/..."` o `https://...` | `"/"` | Destino del botón "Volver al sitio". Con `adminHost` tiene que ser una URL completa (sección 4). |
| `adminHost` | host | — | Subdominio propio del panel (`"admin.ejemplo.com"`, solo el host: sin `https://`, ruta ni puerto, en minúsculas). Sin esta clave el panel vive en el mismo dominio del sitio. Ver sección 4. |
| `locale` | etiqueta BCP 47 | `"es-AR"` | Idioma de fechas y números (`Intl`). |
| `currency` | ISO 4217 | `"ARS"` | Moneda para `card.subtitleFormat: "currency"`. |
| `timeZone` | zona IANA | `"America/Argentina/Buenos_Aires"` | Para "hoy" y los vencimientos. Se valida contra `Intl`. |
| `apiBase` | ruta con `/` | `"/api/admin"` | Prefijo de los endpoints del backend. Es relativo al host que sirve el panel. |
| `basePath` | ruta sin `/` final | `"/admin/cms"` | Dónde vive el panel. Tiene que coincidir con la carpeta de `[...tab].astro`. |
| `imagePrefix` | texto | `"/images/"` | Prefijo público de las fotos subidas (`"/images/"`, `"/media/"`). Tiene que coincidir con `images.prefix` del worker. |
| `imageUrls` | `"absolute"` \| `"relative"` | `"absolute"` | `absolute` reescribe las rutas con `imagePrefix`; `relative` deja rutas relativas (`/media/...`). |
| `labels` | objeto de textos | `{}` | Pisa los textos de la interfaz. Claves de la barra: `back` ("Volver al sitio"), `menu` ("Menú"), `sections` ("Secciones"), `save` ("Guardar"), `reset` ("Restablecer"), `deploy` ("Publicar"), `logout` ("Salir"), `draft` ("Cambios sin guardar"), `search` ("Buscar..."), `clearSearch` ("Limpiar búsqueda"), `add` ("Nuevo"). También aplica a los diálogos de deploy y confirmación. |
| `unsavedWarning` | booleano | `false` | Avisa al cerrar la pestaña del navegador con cambios sin guardar. |
| `poweredBy` | booleano | `true` | Muestra "Desarrollado por" + logo de Gamma Studio (con link a gammastudio.com.ar) al pie del menú lateral, como el footer de las páginas. `false` lo oculta. |
| `legacyDraftKeys` | lista de textos | `[]` | Claves de localStorage de un panel anterior que se migran una vez a `cms:<id>:*`. |

### 2.3 `theme`

El panel tiene su propio tema: **no** hereda los colores del sitio público. Cada color genera una variable
`--color-cms-<clave>` (en kebab-case: `accentStrong` → `--color-cms-accent-strong`), que se usa como clase
`bg-cms-<clave>` / `text-cms-<clave>`. Todo valor se valida: lo que no pasa se descarta.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `colors` | `{ clave: color }` | `{}` | Colores del panel. Claves conocidas: `bg`, `surface`, `surfaceAlt`, `border`, `accent`, `accentStrong`, `onAccent`, `danger`, `warning`, `info`, `success` (cualquier otra clave alfanumérica también se acepta). `bg` también pisa `tertiary` y `accentStrong` también pisa `accent-dark`. Formato: `#hex`, `rgb()`, `hsl()`, `oklch()`, `oklab()`, `lab()`, `lch()`. |
| `text` | `{ clave: color }` | `{}` | Colores de texto: `main`, `muted`, `inverse`. |
| `fonts` | `{ sans?, display? }` | `{}` | Tipografías: cada clave genera `--font-cms-<clave>` (clase `font-cms-sans`, `font-cms-display`). |
| `fonts.<k>.family` | texto | — (obligatorio) | Nombre de la familia (letras, números, espacios, `.`, `_`, `'`, `-`). |
| `fonts.<k>.src` | ruta o URL | — | Archivo `.woff2`: ruta del sitio (`"/fonts/x.woff2"`) o `https://fonts.gstatic.com/...`. Sin `src` solo se usa el nombre de la familia con fuentes del sistema de respaldo. |
| `fonts.<k>.weight` | `"400"` o `"200 800"` | — | `font-weight` del `@font-face`. Usá el rango en fuentes variables para que las negritas no salgan sintetizadas. |
| `titleWeight` | `"100"` a `"900"` | peso normal | Peso de los títulos del panel (los que usan `fonts.display`, clase `font-cms-heading`). `"700"` = negrita. La fuente tiene que traer ese peso (archivo o `googleHref`); si no, el navegador la engrosa a mano. |
| `googleHref` | URL | — | Alternativa a `fonts.*.src`: hoja de Google Fonts (solo `https://fonts.googleapis.com/...`). Requiere permitir esos hosts en la CSP (sección 6). |
| `dark` | objeto \| `false` | neutros oscuros del paquete | Modo oscuro, sigue la preferencia del sistema. Sin esta clave se aplican `main #f9fafb`, `secondary #111827`, `tertiary #030712`, `surface #161f33`, `border #1f2937`, `muted #9ca3af` (el acento propio del sitio se mantiene). Un objeto `{ colors, text }` pisa solo lo que cambia. `false` apaga el modo oscuro. |

Valores claros del paquete (si no definís nada): `main #111827`, `secondary #d1d5db`, `tertiary #e5e7eb`,
`accent #fc4432`, `accent-dark #d93222`, `surface #f9fafb`, `border #d1d5db`, `muted #4b5563`; fuentes
`Plus Jakarta Sans` (sans) y `Gagalin` (display) con respaldo del sistema.

### 2.4 `images`

La optimización corre **en el navegador** (jSquash) antes de subir la foto. **Está apagada por defecto.**

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `optimizeImages` | booleano u objeto | `{ enabled: false, ... }` | `true` la prende para todos los campos de imagen con los ajustes de abajo (equivale a `{ "enabled": true }`). Cada campo puede prenderla o apagarla con su propio `optimizeImages`. |
| `optimizeImages.enabled` | booleano | `false` | Prende la optimización. |
| `optimizeImages.maxSize` | entero 100–8000 | `1600` | Lado máximo en píxeles de las fotos comunes. |
| `optimizeImages.heroMaxSize` | entero 100–8000 | `1920` | Lado máximo de las fotos de portada (`preset: "hero"`). |
| `optimizeImages.webpQuality` | 1–100 | `80` | Calidad WebP. |
| `optimizeImages.avifQuality` | 1–100 | `55` | Calidad AVIF. |
| `optimizeImages.formats` | lista de `"webp"`/`"avif"` | `["webp"]` | Formatos de las fotos comunes (no vacía, sin repetidos). Con `"webp"` en la lista, WebP es la imagen principal y AVIF, si está, es una **versión extra** que se guarda en el dato `avifName` del campo (si el campo no tiene `avifName`, no se genera). `["avif"]` sola: AVIF es la principal. |
| `optimizeImages.heroFormats` | igual | `["webp", "avif"]` | Igual que `formats`, para campos con `preset: "hero"`. El AVIF solo se genera si el campo tiene `avifName`. |
| `variants` | lista de sufijos | `[]` | Sufijos de las versiones livianas (`["-w600", "-w1200"]`; el ancho sale del `w<número>` final). Siempre se generan en WebP, sea cual sea `formats`. Tienen que coincidir con `images.variants.suffixes` del worker. Con la optimización apagada o en fotos `hero` no se generan. |
| `removeBackground` | `false` \| `true` \| `"server"` \| `"browser"` | `false` | Quitar el fondo al subir. `true` = `"server"`. Ver abajo. |

**`removeBackground`**

- `false`: no se quita el fondo.
- `true` (o `"server"`): lo hace el **servidor con Cloudflare Images**. Requiere en el Worker del sitio
  `images.removeBackground: true` en la config de `cms-worker` y el binding `IMAGES` en `wrangler`. El panel manda
  `removeBg=1` al subir; la salida es WebP. Con este modo no se genera AVIF extra, y las versiones livianas se generan
  después, desde la foto ya sin fondo. Si el servidor no puede, la foto se sube igual y el panel avisa.
- `"browser"`: **experimental.** Corre un modelo en el navegador (~45 MB, se descarga la primera vez) y deja elegir
  entre la foto original y la recortada. **Descarga código de un CDN externo** (jsDelivr) y el modelo de Hugging Face:
  ver sección 6 antes de usarlo. Valida con un aviso.
- Se puede definir global (`images.removeBackground`) y pisar por campo (`fields[].removeBackground`).

### 2.5 `capabilities`

Qué ofrece el backend del sitio.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `storage` | `"auto"` \| `"r2-json"` \| `"d1"` | `"auto"` | `auto` detecta el backend por la respuesta de `GET /data` (`dataRev` → d1, `rev` → r2-json). Fijalo solo si la detección falla. |
| `itemEndpoint` | `false` o ruta con `{id}` | `false` | Endpoint de un ítem (`"/products/{id}"`, GET/PUT inmediato) para acciones que no esperan a "Guardar" (p. ej. "Mostrar" un producto oculto). |
| `temporalEndpoints` | `false` u objeto | `false` | `{ "list": "/lifecycle", "extend": "/products/{id}/extend" }`: endpoints del ciclo de vida. Hace falta si algún `temporal.extend.via` es `"endpoint"`. |

### 2.6 `tabs[]`: claves comunes

Cada pestaña es una página (`/admin/cms/<slug>`). El resto de las claves depende de `type`.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `slug` | texto `[A-Za-z0-9_-]` | — (obligatorio) | Forma la URL. Único. |
| `title` | texto | — (obligatorio) | Título de página y de menú, **tal cual se escribe**: el sitio elige si lleva emoji (`"📦 Catálogo"`), ícono (`icon`) o nada. En la pestaña del navegador se muestra siempre sin emojis. Admite `{count}` (con o sin paréntesis): pide el número de ítems; se quita del texto y se muestra como badge en el menú. Las colecciones, listas y extensiones ya muestran el número sin pedirlo. |
| `type` | ver abajo | — (obligatorio) | `collection`, `single`, `object_list`, `category_tree`, `view` o `extension`. |
| `description` | texto | — | Subtítulo bajo el título. |
| `icon` | nombre de ícono | — | Ícono de trazo del menú y del título, a la izquierda del texto. Es independiente del `title`: el panel no agrega ni quita emojis (si usás ícono, no pongas emoji en el título para no ver los dos). Con un nombre desconocido no se dibuja nada (aviso al validar). Válidos: `settings`, `tags`, `tag`, `star`, `clock`, `eye-off`, `trash`, `shirt`, `palette`, `image`, `brand`, `box`, `wrench`, `truck`, `scale`, `review`, `pin`, `moto`, `kitchen`, `guests`, `camera`, `bolt`, `gear`, `home`, `info`, `users`, `gift`, `calendar`, `list`, `phone`, `file`, `link`. |
| `group` | texto | — | Agrupa pestañas consecutivas en el menú (`"⚙️ Configuración"`); el orden es el del JSON. |
| `default` | booleano | `false` (la primera es la default) | La pestaña que se abre en `/admin/cms`. A lo sumo una. |
| `lifetime` | `"permanent"` \| `"temporal"` | `"permanent"` | `"temporal"`: los ítems vencen (solo `collection`; usa el bloque `temporal`). Si hay bloque `temporal`, se fuerza a `"temporal"`. |

**Tipos de pestaña**

| `type` | Para qué |
|---|---|
| `collection` | Lista de ítems de una colección del backend (productos, trabajos...): grilla de tarjetas con búsqueda, filtros, alta, edición en un panel lateral, duplicado y borrado. |
| `single` | Un único objeto de `data` (datos del sitio, contacto, textos): un formulario. Con `sections`, varios bloques en la misma página. |
| `object_list` | Lista de objetos dentro de `data` (reseñas, horarios, marcas): filas con alta, edición y borrado. |
| `category_tree` | Árbol de categorías con alta, renombre, movimiento y filtros principales; actualiza en cascada. |
| `view` | Vista filtrada de otra pestaña `collection` (ocultos, por vencer): hereda sus campos y tarjeta. |
| `extension` | Pestaña propia del sitio, montada por una extensión (sección 5). |

### 2.7 `type: "collection"`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `collection` | texto `[A-Za-z0-9_-]` | `listKey`, o `"products"` | Clave de la colección en `/data` y `/save` del backend. |
| `listKey` | texto | igual a `collection` | Clave de la lista dentro de la respuesta. |
| `idStrategy` | `"uuid"` \| `"increment"` | `"uuid"` | Cómo se generan los ids nuevos: `uuid` o `increment` (máximo + 1). |
| `entryLabel` | texto | `"Nuevo ítem"` | Texto del botón de alta (`"Nuevo producto"`). Si no empieza con un verbo (nuevo, agregar, crear...), el panel le antepone el label `add`. |
| `searchPlaceholder` | texto | — (usa el label `search`: "Buscar...") | Placeholder del buscador. |
| `searchFields` | lista de nombres de campo | los campos `string`, `tags` y `select` (este último solo con opciones en texto o con `optionsSource`) sin `.` en el nombre; si no hay, `card.title` | Dónde busca el buscador. |
| `card` | objeto | `{ "title": "name" }` | Qué mostrar en cada tarjeta (abajo). |
| `filters` | objeto | `{ category: false, featured: false, sort: false }` | Barra de filtros sobre la grilla (abajo). |
| `filter` | `{ field, equals \| in }` | — | Solo lista los ítems que cumplen el filtro (p. ej. `{ "field": "hidden", "equals": false }`); un ítem sin la clave cuenta como `false`. La `view` complementaria muestra el resto. Sin `filter`, se listan todos. (`temporal` no se admite acá.) |
| `duplicate` | objeto | `{ suffix: " (Copia)", reset: {}, omitFields: [] }` | Comportamiento de "Duplicar". |
| `newEntryPosition` | `"start"` \| `"end"` | `"start"` | Dónde se inserta el ítem nuevo. |
| `temporal` | objeto | — | Ciclo de vida (abajo). Requiere `lifetime: "temporal"`. |
| `fields` | lista | `[]` | Campos del formulario (sección 2.13). |

**`card`**

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `title` | nombre de campo | `"name"` | Campo que se muestra como título. |
| `subtitle` | nombre de campo | — | Campo del subtítulo (típicamente el precio). Sin él no hay subtítulo. |
| `subtitleFormat` | `"currency"` \| `"text"` \| `"date"` | — | Cómo formatear el subtítulo; `currency` usa `site.locale` y `site.currency`. Sin `subtitle` no tiene efecto (aviso). |
| `emptySubtitle` | texto | — | Texto cuando el subtítulo está vacío o es 0 (`"Consultar"`). |
| `image` | nombre de campo | — | Campo de imágenes: se usa la primera como foto de la tarjeta. |
| `chips` | nombre de campo | — | Campo (lista de textos) que se muestra como chips. |
| `badges` | lista | — | Etiquetas condicionales sobre la tarjeta (ofertas, sin stock). |
| `flags` | `{ estado: campo }` | — | Estados que atenúan la tarjeta: `{ "hidden": "hidden" }` muestra "Oculto". |
| `dates` | lista de campos de fecha | — | Fechas que se muestran en la tarjeta (publicación, vencimiento). |
| `footer` | nombre de campo | — | Abajo a la izquierda, separado con " · " (después de `dates`): de un campo `variants` solo los talles con stock ("S · M · L"); una lista de textos, unida; un texto o número, tal cual. Vacío no muestra nada. |
| `discount` | regla o lista de reglas | — | Precio con descuento sobre la foto (abajo). Sin descuento la tarjeta se ve igual que siempre. |

**`card.badges[]`**

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `field` | nombre de campo | — (obligatorio) | Campo que dispara el badge. |
| `equals` + `label` | valor + texto | — | Muestra `label` cuando el campo vale `equals`; sin `equals`, cuando el campo tiene un valor (no 0 ni vacío). `label` admite `{data.<ruta>}` y `{value}` (el valor del propio campo: `"-{value}%"` muestra "-20%"). |
| `map` | `{ valor: texto }` | — | Alternativa a `equals`/`label`: valor del campo → texto del badge. Hace falta `label` o `map`. |
| `tone` | `default`, `accent`, `muted`, `danger`, `warning`, `info`, `success` | — | Color del badge según el tema. |
| `position` | `"top"` \| `"bottom"` | `"top"` | `top`: arriba a la izquierda, junto a las categorías. `bottom`: abajo a la derecha de la foto, frente al precio (ideal para ofertas). |

**`card.discount`** (una regla o una lista; gana la **primera** que da un porcentaje válido, mayor que 0 y menor que 100,
sobre un precio base mayor que 0). El precio final es `round(base × (100 − porcentaje) / 100)`; se muestra el original
tachado y al lado el final. El editor muestra lo mismo junto al título (con la pastilla "-X%") y lo actualiza mientras se
edita; sin descuento muestra solo el precio. Requiere `subtitleFormat: "currency"`.

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `field` | nombre de campo | — (obligatorio) | Campo del ítem de donde sale el porcentaje (o la clave que busca `map`). |
| `map` | `{ valor: porcentaje }` | — | El valor del campo (comparado como texto) → porcentaje: un número (0–100 sin incluir) o una ruta `"data.<ruta>"` leída de los datos del sitio. Sin `map`, el valor del campo es el porcentaje (número o texto numérico). |
| `basePrice` | nombre de campo | `card.subtitle` | Campo con el precio base; si falta o está vacío se usa el de `card.subtitle`. Sin ninguno de los dos hay aviso y no se muestra el descuento. |

**`filters`** (barra sobre la grilla; **todo apagado por defecto**)

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `category` | booleano | `false` | Desplegable "Todas las categorías (n)" con contadores (lee el campo `category`). |
| `featured` | booleano | `false` | Botón "Destacados (n)" (lee el campo `carousel`). |
| `sort` | booleano | `false` | Desplegable de orden ("Orden del sitio", nombre, precio...). |

**`duplicate`**

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `suffix` | texto | `" (Copia)"` | Se agrega al nombre al duplicar. |
| `reset` | `{ campo: valor }` | `{}` | Campos que se reinician (`{ "publishedAt": "today" }`). |
| `omitFields` | lista de campos | `[]` | Campos que no se copian (claves de negocio como un código único). |

**`temporal`** (con `lifetime: "temporal"`; calcula los estados activo / por vencer / vencido)

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `startField` | nombre de campo | `"publishedAt"` | Fecha de inicio (se completa con hoy al crear). Si no existe en `fields`, aviso. |
| `endField` | nombre de campo | `"expiresAt"` | Fecha de fin. |
| `durationMonths` | `{ from?, default }` | `{ default: 6 }` | Meses de vida desde el inicio; calcula `endField` si está vacío. `from` (`"data.<clave>"`) permite que el cliente lo configure. `default` entero ≥ 1. |
| `warningDays` | `{ from?, default }` | `{ default: 14 }` | Días antes del fin en que pasa a "por vencer". |
| `minDays` | entero ≥ 0 | `7` | Mínimo de días desde hoy para un `endField` editado a mano. |
| `extend.options` | lista de enteros ≥ 1 | `[1, 3, 6, 12]` | Atajos de meses (+1, +3…) junto a "Extender". `[]` = sin atajos (queda solo el selector de meses). |
| `extend.max` | entero ≥ 1 | `36` | Máximo de meses acumulables. |
| `extend.via` | `"draft"` \| `"endpoint"` | `"draft"` | `draft` suma al borrador (se guarda con Guardar); `endpoint` llama a `capabilities.temporalEndpoints.extend` (y exige que exista). |

### 2.8 `type: "single"`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `rootKey` | ruta con puntos | — (edita la raíz de `data`) | Objeto dentro de `data` (`"website"`, `"kitchen.shifts"`). Sin `rootKey` edita claves sueltas de la raíz. |
| `fields` | lista | `[]` | Campos del formulario. |
| `sections` | lista | — | Varios bloques titulados en la misma página; **si hay `sections`, se ignoran los `fields` de la pestaña** (aviso). |

**`sections[]`**: `title` (obligatorio), `description`, `type` (obligatorio: `"single"` o `"object_list"`),
`rootKey` (obligatorio si es `object_list`), `fields`, y para `object_list` las mismas claves que en 2.9
(`itemLabel`, `displayField`, `secondaryTemplate`, `imageField`, `badgeField`, `newEntryPosition` = `"start"` por
defecto en `object_list`).

### 2.9 `type: "object_list"`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `rootKey` | ruta con puntos | — (obligatorio) | Lista dentro de `data` (`"reviews"`). |
| `itemLabel` | texto | `"ítem"` | Nombre de un elemento para los botones (`"turno"` → "Agregar turno"). |
| `displayField` | nombre de campo | — | Campo que se muestra como título de la fila. |
| `secondaryTemplate` | texto | — | Segunda línea con campos entre llaves: `"{from} a {to} hs"`. |
| `imageField` | nombre de campo | — | Campo de imagen (o lista) que se muestra como miniatura. |
| `badgeField` | nombre de campo | — | Campo que se muestra como badge. |
| `newEntryPosition` | `"start"` \| `"end"` | `"start"` | Dónde se inserta el ítem nuevo. |
| `referencedBy` | lista de `{ tab, field, separator? }` | — | Campos de colecciones que guardan el nombre de estos elementos; al renombrar se actualizan. `tab` es el slug de una pestaña `collection` u `object_list`; `separator` si el campo guarda varios valores en un solo texto (`", "`). |
| `onDelete` | `"keep"` \| `"remove"` | — (conserva los valores, como `"keep"`) | Al borrar un elemento referenciado: `keep` conserva el valor en los ítems, `remove` lo quita. |
| `fields` | lista | `[]` | Campos de cada fila. |

### 2.10 `type: "category_tree"`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `treeKey` | ruta con puntos | `"categoryTree"` | Clave del árbol en `data`. |
| `filtersKey` | ruta con puntos | `"filters"` | Clave de la lista de filtros principales en `data`. |
| `cascade` | lista de `{ tab, field, separator? }` | `[]` | Campos de colecciones que guardan la categoría; se actualizan al renombrar o borrar. |
| `onDelete` | `"keep"` \| `"remove"` | `"keep"` | Qué pasa con las referencias al borrar una categoría. |

### 2.11 `type: "view"`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `of` | slug | — (obligatorio) | Pestaña `collection` de la que muestra ítems; hereda sus campos y su tarjeta. Tiene que existir y ser `collection`. |
| `filter` | ver abajo | — (obligatorio) | Qué ítems muestra. |
| `quickActions` | lista de `{ label, set }` | `[]` | Botón por ítem que modifica campos en el borrador: `{ "label": "Mostrar", "set": { "hidden": false } }` (`set` no vacío). |

`filter` puede ser `{ "field": "hidden", "equals": true }`, `{ "field": "status", "in": ["a", "b"] }` (usá `equals` o
`in`, no ambos) o `{ "temporal": "active" | "expiring" | "expired" }` (la pestaña `of` tiene que ser `lifetime:
"temporal"`; se dibuja como lista con botón "Extender").

### 2.12 `type: "extension"`

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `extension` | nombre | — (obligatorio) | Nombre registrado con `defineExtensions` (letras, números, `-`, `_`; empieza con letra). |
| `options` | objeto libre | `{}` | Se pasa tal cual a la extensión (`ctx.options` y `options` del componente). |
| `usesSave` | booleano | `false` | `true` si la extensión escribe en el borrador común (usa Guardar): habilita `ctx.store.set`. |
| `count` | `{ endpoint, path? }` | — | Número del menú lateral que el panel pide solo, en cada página (GET a `site.apiBase` + `endpoint`, ruta con `/`, sin `//`, `https://` ni `..`). `path`: ruta con puntos dentro de la respuesta (`"trash"`, `"stats.total"`); si es una lista usa su largo, si es un entero ≥ 0 ese número. Sin `path` mira la respuesta entera. Se vuelve a pedir tras cada guardado y con `ctx.refreshCounts()`. Sin `count`, la extensión puede informar el número con `ctx.setCount`. |
| `searchable` | booleano | — (sin buscador) | Muestra el buscador de la barra superior; la extensión lo lee con `ctx.search`. |

### 2.13 `fields[]`: campos

Aplica a `collection`, `single`, `object_list` y `sections[]`. Claves comunes:

| Clave | Tipo | Por defecto | Qué hace |
|---|---|---|---|
| `name` | texto (con puntos para rutas) | — (obligatorio) | Clave del dato (`"owners.main.phone"`). Única dentro de la lista. |
| `label` | texto | derivado del `name` | Etiqueta del campo. |
| `type` | ver tabla de tipos | — (obligatorio) | Tipo de campo. |
| `required` | booleano | `false` | El panel no deja guardar si está vacío. |
| `hint` | texto | — | Ayuda debajo del campo. |
| `placeholder` | texto | — | Texto de ejemplo dentro del campo. |
| `default` | según el tipo | — | Valor inicial al crear un ítem (se valida según el tipo). |
| `readonly` | booleano | `false` | Se muestra pero no se edita. |
| `showWhen` | `{ field, equals \| in \| notIn }` | — | Muestra el campo solo si otro campo **de la misma lista** cumple la condición. Exactamente una de las tres condiciones; un campo no puede depender de sí mismo. |

**Tipos de campo**

| `type` | Opciones propias (por defecto) | Notas |
|---|---|---|
| `string` | `format` (—; `"phone-ar"`), `suggestionsSource` (—) | Texto de una línea. `suggestionsSource` (`"data.<ruta>"`, `"collection.<slug>.<campo>"` o `"tree:<treeKey>"`, uno o una lista) da autocompletado. |
| `textarea` | `rows` (`3`; entero 1–40) | Texto de varias líneas. |
| `number` | `step` (`1` si es entero, si no `0.01`; > 0), `min` (—), `max` (—), `unit` (—), `integer` (`false`) | `min` no puede ser mayor que `max`. `unit` es un sufijo visual (`"km"`, `"%"`). Un campo vacío vale 0. Alias: `int` y `integer` (con `integer: true`), `float` (decimales). |
| `boolean` | `labels` (—): `{ "on": "Sí", "off": "No" }` | Interruptor. `default` tiene que ser `true`/`false`. |
| `date` | `minDays` (—; entero ≥ 0) | Fecha `AAAA-MM-DD` con **calendario flotante** (también por teclado: flechas, RePág/AvPág, Enter, Esc). `default` admite `"today"` o una fecha `AAAA-MM-DD`. `minDays: 7` exige una fecha al menos 7 días en el futuro. Un valor existente con hora se conserva hasta que se edita. |
| `time` | — | Hora `HH:MM`. `default` con ese formato. |
| `select` | `options` o `optionsSource` (**uno de los dos es obligatorio**), `multiple` (`false`), `validateOptions` (`false`) | Desplegable. `options`: textos (`"Rojo"`) o `{ "value", "label" }` (el `label` admite `{data.<ruta>}`; el `value` puede ser vacío). `optionsSource`: `"data.<ruta>"`, `"collection.<slug>.<campo>"` o `"tree:<treeKey>"`, o una lista de orígenes (se unen). Con `multiple: true` se eligen varias (guarda una lista). `validateOptions: true` rechaza valores que ya no estén en las opciones. |
| `tags` | `options`/`optionsSource` (—), `selectLabel`, `chipsLabel`, `emptyLabel` (—) | Lista de textos como chips, con opciones existentes para elegir y alta libre. Los tres textos personalizan los rótulos (opciones existentes / asignados / vacío). Alias: `string_list`. |
| `color` | — | Selector de color; guarda `#hex`. `default` tiene que ser un color válido. |
| `phone` | `format` (`"phone-ar"`), `formattedName` (—), `syncTo` (—), `fallbackName` (—) | Teléfono con formateo. `formattedName`: dato donde guardar la versión formateada. `syncTo`: lista de datos que copian el valor. `fallbackName`: dato desde el que se lee el valor si el propio está vacío. |
| `image` | `avifName` (—), `preset` (—), `uploadPrefix` (—), `optimizeImages` (hereda `images`), `removeBackground` (hereda `images`), `allowUrl` (`false`) | Una imagen: subir o elegir de la biblioteca. Ver abajo. |
| `image_list` | `max` (— sin tope; entero ≥ 1), `allowUrl` (`false`), `uploadPrefix`, `preset`, `optimizeImages`, `removeBackground` | Galería ordenable. Guarda solo la imagen principal (no hay `avifName`: con formatos `webp`+`avif` hay un aviso; ponele `optimizeImages: { "formats": ["webp"] }` en el campo). `max` solo aplica acá. |
| `variants` | `defaultVariants` (`["S","M","L"]`), `immediate` (`false`) | Variantes con stock (`[{ "name", "stock" }]`: talles, tamaños, colores). `immediate: true` agrega el tercer estado "entrega inmediata" además de en stock / agotado. Alias: `talles`. |

**Opciones de imagen (`image` / `image_list`)**

| Clave | Por defecto | Qué hace |
|---|---|---|
| `optimizeImages` | — (vale lo de `images.optimizeImages`) | `true`/`false` prende o apaga la optimización en este campo; un objeto parcial (`{ "maxSize": 1200, "formats": ["webp", "avif"] }`) cambia ajustes solo acá (mismas claves que en 2.4). |
| `removeBackground` | — (vale `images.removeBackground`) | `true`/`"server"`, `"browser"` o `false`, como en 2.4. |
| `avifName` | — | Solo `image`: nombre del dato donde guardar la ruta de la versión AVIF extra. Sin él, no se genera AVIF (aviso si los formatos lo piden). |
| `preset` | — | `"hero"` usa `heroMaxSize` y `heroFormats` (portadas). Es el único valor con efecto. |
| `uploadPrefix` | — | Prefijo del nombre del archivo al subir (`[A-Za-z0-9_-]`). |
| `max` | — | Solo `image_list`: máximo de fotos. |
| `allowUrl` | `false` | Permite agregar una foto pegando una URL `https://` (hay que permitir `img-src https:` en la CSP). |

---

## 3. Ejemplos cortos

### 3.1 Configuración mínima

Un sitio con un catálogo y los datos del negocio. Todo lo demás toma los valores por defecto.

```json
{
  "version": 2,
  "site": { "id": "mi-tienda", "name": "Mi Tienda", "adminTitle": "Administrador de Mi Tienda" },
  "tabs": [
    {
      "slug": "products",
      "title": "📦 Productos {count}",
      "type": "collection",
      "entryLabel": "Nuevo producto",
      "card": { "title": "name", "subtitle": "price", "subtitleFormat": "currency", "image": "images" },
      "fields": [
        { "name": "name", "type": "string", "required": true },
        { "name": "price", "type": "number", "integer": true, "unit": "$" },
        { "name": "images", "type": "image_list", "max": 6 }
      ]
    },
    {
      "slug": "business",
      "title": "🏪 Mi negocio",
      "type": "single",
      "rootKey": "website",
      "fields": [
        { "name": "name", "label": "Nombre", "type": "string" },
        { "name": "whatsapp", "label": "WhatsApp", "type": "phone" }
      ]
    }
  ]
}
```

### 3.2 Catálogo con descuento y oferta abajo a la derecha

El campo `promo` define qué oferta tiene el producto; cada oferta mapea a un porcentaje (uno fijo y otro que el
cliente cambia desde la pestaña "Promociones", en `data.promotions.high`). La tarjeta muestra el precio original
tachado + el final, y una etiqueta "Oferta" abajo a la derecha, frente al precio.

```json
{
  "slug": "products",
  "title": "📦 Productos {count}",
  "type": "collection",
  "card": {
    "title": "name",
    "subtitle": "price",
    "subtitleFormat": "currency",
    "image": "images",
    "discount": { "field": "promo", "map": { "low": 10, "high": "data.promotions.high" } },
    "badges": [
      { "field": "promo", "map": { "low": "Oferta", "high": "Súper oferta" }, "tone": "danger", "position": "bottom" }
    ]
  },
  "filters": { "sort": true },
  "fields": [
    { "name": "name", "type": "string", "required": true },
    { "name": "price", "type": "number", "integer": true },
    {
      "name": "promo",
      "label": "Oferta",
      "type": "select",
      "options": [
        { "value": "", "label": "Sin oferta" },
        { "value": "low", "label": "Oferta (10%)" },
        { "value": "high", "label": "Súper oferta" }
      ]
    },
    { "name": "images", "type": "image_list" }
  ]
}
```

### 3.3 Optimizar imágenes y quitar el fondo en un campo

Optimización prendida para todo el sitio, y quitado de fondo en el servidor solo en la foto de cada producto:

```json
{
  "images": {
    "optimizeImages": { "enabled": true, "maxSize": 2048, "webpQuality": 85 },
    "variants": ["-w600", "-w1200"]
  }
}
```

```json
{ "name": "image", "label": "Foto del producto", "type": "image", "removeBackground": true, "uploadPrefix": "producto" }
```

Y una portada con WebP + AVIF (guarda la ruta del AVIF en `heroAvif`):

```json
{ "name": "hero", "type": "image", "preset": "hero", "avifName": "heroAvif" }
```

Para que `removeBackground: true` funcione, el Worker del sitio necesita `images.removeBackground: true` en la config
de `cms-worker` y el binding `IMAGES` (Cloudflare Images) en `wrangler.jsonc`. Para apagar la optimización en un campo
puntual: `"optimizeImages": false`.

### 3.4 Panel en un subdominio

```json
{ "site": { "id": "mi-tienda", "homeUrl": "https://ejemplo.com/", "adminHost": "admin.ejemplo.com" } }
```

Los pasos en Cloudflare están en la sección siguiente.

---

## 4. Subdominio del panel (`site.adminHost`)

Por defecto el panel vive en el mismo dominio del sitio (`ejemplo.com/admin/cms`). Servirlo desde un subdominio propio
(`admin.ejemplo.com`) es más seguro: la cookie de Cloudflare Access queda atada a ese host, así que un script de
terceros del sitio público no corre en el mismo origen que el panel.

**Qué hace el paquete:** con `adminHost` configurado, `cmsHostRedirect(config, Astro.url)` responde un **308** a
`https://<adminHost><misma ruta y query>` cuando la página del panel se pidió desde otro host. No redirige si ya estás
en ese host ni en `localhost`/`127.0.0.1`/`::1` (para poder probar en local). Sin `adminHost` devuelve `null`.

**Qué tenés que hacer en Cloudflare:**

1. **Subdominio al mismo Worker.** En el Worker del sitio, agregá `admin.ejemplo.com` como *Custom Domain* (o una
   *Route* `admin.ejemplo.com/*` con el registro DNS proxied). Es el **mismo Worker**: sirve el panel
   (`/admin/cms/*`) y la API (`/api/admin/*`) en los dos hosts. `site.apiBase` es relativo, así que el panel llama a
   la API en su propio host.
2. **Aplicación de Access en el subdominio.** En Zero Trust → Access → Applications, creá una aplicación
   *self-hosted* para `admin.ejemplo.com` que cubra todo el host (o, como mínimo, `/admin/cms`, `/admin/cms/*` y
   `/api/admin/*`, exacto y subrutas), con la misma política de quién puede entrar.
3. **Quitá la aplicación de Access del dominio principal** (`ejemplo.com/admin/*` y `ejemplo.com/api/admin/*`). El
   subdominio es ahora la única entrada; si la dejás en los dos, el panel sigue accesible desde el dominio público y
   perdés el aislamiento. Con `adminHost`, el sitio principal redirige las páginas del panel al subdominio, pero la
   API sigue respondiendo en el principal si no la protegés: verificá que ya no quede ruta pública abierta.
4. **`homeUrl` absoluto.** Poné `site.homeUrl: "https://ejemplo.com/"`: con una ruta relativa, "Volver al sitio" te
   dejaría en el subdominio del panel (la validación avisa).
5. **Sitio estático (`prerender = true`):** `cmsHostRedirect` necesita la URL de la request. Si no tenés SSR, hacé la
   redirección con una *Redirect Rule* de Cloudflare de `ejemplo.com/admin/cms*` a `https://admin.ejemplo.com/admin/cms*`.

**Para tener en cuenta:**

- **Los borradores locales no pasan de un dominio a otro.** Se guardan en el `localStorage` del navegador, que es
  distinto en cada origen. Al activar `adminHost`, los cambios sin guardar hechos en `ejemplo.com/admin/cms` no
  aparecen en el subdominio: guardalos o descartalos antes de cambiar. Si había un panel anterior con otras claves,
  usá `legacyDraftKeys`.
- Cada origen tiene su propia sesión de Access: la primera vez en el subdominio te va a pedir loguearte de nuevo.
- La CSP del panel (sección 6) se configura para el host del panel.

---

## 5. Extensiones

Una extensión es una pestaña propia del sitio (invitados, papelera, reportes...) que el panel monta dentro de su
shell, con `type: "extension"`. Se registra en **dos lugares**:

**1. Servidor (build):** `defineExtensions` con el componente Astro que dibuja el marcado. Se pasa a `<CmsPage
extensions={...}>`.

```ts
// src/cms/extensions.ts
import { defineExtensions } from '@gammastudio/cms-worker/admin';
import Notas from './notas/Notas.astro';

export default defineExtensions({
  notas: { component: Notas }, // nombre: letras, números, "-" y "_"; empieza con letra
});
```

**2. Cliente:** el componente incluye un `<script>` que llama `registerExtension(nombre, mount)`. Como el script vive en
el componente, solo se carga en la página de esa pestaña.

```astro
---
// src/cms/notas/Notas.astro
import '../../styles/cms.css'; // solo si usa clases Tailwind propias (sección 1.5)
interface Props { tab: { title: string }; options?: { saludo?: string } }
const { options } = Astro.props;
---

<section class="flex flex-col gap-3 p-4 rounded-2xl bg-cms-surface border border-cms-border">
  <p data-info class="text-xs text-cms-muted"></p>
  <button type="button" data-saludar class="self-start px-3 py-1.5 rounded-xl bg-cms-accent text-white text-xs font-semibold">
    {options?.saludo ?? 'Saludar'}
  </button>
</section>

<script>
  import { registerExtension } from '@gammastudio/cms-worker/admin';

  registerExtension('notas', (root, ctx) => {
    const info = root.querySelector('[data-info]');
    const render = () => info && ctx.dom.setText(info, `Sitio: ${String(ctx.store.get('website.name', 'sin nombre'))}`);
    render();
    const off = ctx.store.subscribe(render);

    const btn = root.querySelector('[data-saludar]');
    btn?.addEventListener('click', async () => {
      if (await ctx.confirm({ title: 'Saludar', message: '¿Mostrar un aviso?' })) ctx.toast('¡Hola!', 'success');
    }, { signal: ctx.signal });

    return () => off(); // limpieza opcional: el panel la llama al navegar
  });
</script>
```

Y en el JSON: `{ "slug": "notas", "title": "📝 Notas", "type": "extension", "extension": "notas", "options": { "saludo": "Hola" } }`.

`mount(root, ctx)` puede ser `async` y devolver una función de limpieza. Si el JSON pide una extensión que no está en
`defineExtensions`, el build falla con el nombre faltante.

### Contexto (`ctx`)

Un objeto congelado con solo esto (no se expone el store completo ni los globals internos). No es un límite de
seguridad: la extensión es código de confianza del sitio y corre en la misma página.

| Miembro | Qué es |
|---|---|
| `tab`, `options` | La pestaña del JSON y su `options` (copias de solo lectura). |
| `signal` | `AbortSignal` que se aborta al dejar la página: usalo en `addEventListener(..., { signal })` y `fetch`. |
| `api(path, init?)` | Pedido JSON a la API del sitio (`site.apiBase`; Access y Origin los resuelve el worker). Devuelve el cuerpo parseado o lanza `CmsHttpError`/`CmsAccessError`/`CmsNetworkError`. `init.json` serializa el cuerpo; `init.query` arma la query. Antes de navegar el panel espera los pedidos en curso. |
| `describeError(err)` | Texto legible (seguro para mostrar) de un error de `api`. |
| `toast(mensaje, tipo?)` | Aviso. Tipos: `success` (por defecto), `error`, `warning`, `info`. |
| `confirm({ title?, message, confirmLabel?, cancelLabel?, destructive? })` | Modal propia, devuelve `Promise<boolean>`. |
| `alert(mensaje, { title?, confirmLabel? })` | Modal de aviso, `Promise<void>`. |
| `prompt({ title?, message?, defaultValue?, placeholder?, ... })` | Modal con campo de texto, `Promise<string \| null>`. |
| `dom` | `h` (crear elementos seguros), `escapeHtml`, `safeUrl`, `setText`, `clearChildren`, `replaceChildren`. |
| `format` | `date`, `dateTime`, `currency` (con `site.locale`/`currency`) y `today()`. |
| `store` | `get(ruta, fallback?)` (devuelve copias), `subscribe(fn)` (devuelve la baja) y `set(ruta, valor)` **solo si la pestaña declara `usesSave: true`**. |
| `setCount(n \| null)` | Número del menú lateral para esta pestaña (queda guardado al cambiar de pestaña). |
| `refreshData()` | Vuelve a traer los datos del servidor y reemplaza el documento del panel, **solo si no hay cambios sin guardar**. Devuelve `'synced'`, `'dirty'` (había cambios pendientes: no toca nada, decile a la persona que guarde o descarte) o `'error'`. No muestra aviso propio. Usalo después de cambiar datos en el servidor (restaurar, importar). |
| `refreshCounts()` | Vuelve a pedir los números del menú que salen del sitio (`count`). Errores de red: silenciosos. |
| `search` | `value()` (texto del buscador de la barra) y `subscribe(fn)`. Solo se muestra con `searchable: true`; si no, `value()` es siempre `''`. |

Reglas para el código de la extensión: nada de `innerHTML` con datos (usá `ctx.dom.h` / `setText`) ni de
`alert`/`confirm`/`prompt` del navegador (usá los de `ctx`). Ver sección 6.

---

## 6. Seguridad

### 6.1 Qué hace el panel

- **Sin `innerHTML`.** Todo el DOM se arma con `createElement` + `textContent` (helper `h()` / `setText`), nunca con
  HTML armado con datos. Las plantillas estáticas usan `<template>`.
- **Diálogos propios.** `alert`, `confirm` y `prompt` del navegador están prohibidos: el panel (y sus extensiones)
  usan modales propias, accesibles (foco atrapado, Esc, `role="dialog"`), con textos escapados.
- **Lint que lo hace cumplir.** El `eslint.config.js` del paquete trae `cmsClientRules`: prohíbe `alert/confirm/prompt`
  (también por `window.`/`globalThis.` o por desestructuración), `innerHTML`, `outerHTML`, `insertAdjacentHTML`,
  `setHTMLUnsafe`, `createContextualFragment`, `srcdoc`, `document.write`, `setAttribute("on...")`, `eval` y `new
  Function`. No se publica con el paquete: si tu sitio tiene extensiones, copiá esas reglas a su ESLint.
- **URLs filtradas.** `safeUrl()` deja pasar solo `https:`, mismo origen o `site.imagePrefix` (nunca `javascript:`).
  Las fotos por URL externa solo se muestran con `allowUrl: true`.
- **Tema validado.** Colores por regex, familias por lista de caracteres, `src` de fuentes solo ruta del sitio o
  `fonts.gstatic.com`, `googleHref` solo `fonts.googleapis.com`. Se valida al cargar el JSON y se vuelve a filtrar al
  emitir el `<style>`.
- **Datos iniciales** en un `<script type="application/json">` con `<`, `>`, `&` y separadores de línea escapados.
- **Pedidos** con `fetch` propio: `credentials: 'same-origin'`, `cache: 'no-store'`, JSON con `Content-Type`
  (compatible con `siteAdminCsrf: 'strict'` del worker). Una sesión de Access vencida se detecta y avisa.
- **Borrador** en localStorage en claro (prefijo `cms:<id>:`); solo existe mientras hay cambios sin guardar.
- La página lleva `<meta name="robots" content="noindex, nofollow">`.

### 6.2 CSP recomendada

El panel es una página de `/admin/*`: poné la CSP en `_headers` o en el worker solo para esas rutas.

**Base** (sin quitado de fondo en el navegador):

```
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
font-src 'self' https://fonts.gstatic.com;
img-src 'self' data: blob:;
connect-src 'self';
worker-src 'self' blob:;
frame-ancestors 'none';
base-uri 'none';
object-src 'none';
form-action 'self'
```

Notas:

- `'wasm-unsafe-eval'` y `worker-src blob:` son por el optimizador (jSquash corre en un Web Worker).
- `style-src 'unsafe-inline'` es por el `<style id="cms-theme">` y por Astro. Se puede cambiar por el hash del tema (se
  calcula en el build: `buildThemeCss` es determinista).
- Sumá `https://fonts.googleapis.com` / `https://fonts.gstatic.com` solo si usás `theme.googleHref` o fuentes de
  `gstatic`; si servís tus fuentes desde `/fonts/`, sacalos.
- `img-src https:` solo si algún campo usa `allowUrl`. Si `imagePrefix` apunta a otro host (un bucket público), agregalo
  a `img-src`.
- Con `adminHost`, esta CSP es la del subdominio del panel.
- Probala en el navegador (pestaña de consola) antes de dejarla en producción: un recurso bloqueado se ve ahí.

**Con `removeBackground: "browser"`** hay que sumar (y **probarlo**: las URLs exactas dependen de la versión):

- `script-src` y `connect-src`: las rutas exactas de jsDelivr que se usan, es decir
  `https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/` y la de `onnxruntime-web` que esa versión pide
  (la ves en la pestaña Red del navegador). **Nunca** `https://cdn.jsdelivr.net` entero.
- `connect-src`: `https://huggingface.co` y `https://cdn-lfs.huggingface.co` (el modelo).
- `worker-src blob:` y `script-src 'wasm-unsafe-eval'` (ya están en la base).

### 6.3 `removeBackground: "browser"` descarga código de un tercero

En ese modo el panel carga **código en tiempo de ejecución desde un CDN externo** (jsDelivr, con la versión fijada en
el código) y **un modelo de ~45 MB desde Hugging Face**, en cada navegador (el navegador lo cachea). Eso ensancha la
superficie de ataque del panel: un compromiso del CDN ejecutaría código en la página donde se administra el sitio. Por
eso es experimental y la validación da un aviso. La opción recomendada es `removeBackground: true` (servidor con
Cloudflare Images), que no carga nada externo en el navegador.

---

## 7. Migrar desde v1

Las configs v1 (`collections[]`) se siguen leyendo en memoria (`normalizeConfig`), pero cada sitio debería pasar a v2.
La CLI convierte, valida e informa:

```bash
# desde una copia de este repo (no desde node_modules del sitio)
node packages/cms-admin/bin/cms-admin.mjs migrate-config <entrada.json> [salida.json] [opciones]
```

Requiere **Node ≥ 22.18** (ejecuta los `.ts` del paquete con la transformación de tipos nativa). Node no hace esa
transformación dentro de `node_modules`, por eso la CLI se corre desde el repo y no se instala con el sitio.

| Opción | Qué hace |
|---|---|
| `<entrada.json>` | `gammacms.config.json` v1 (o v2 incompleto). |
| `[salida.json]` | Archivo a escribir; sin él, imprime el JSON por stdout (los avisos van a stderr). |
| `--site-id <id>` | `site.id` si la config v1 no lo trae (por defecto se deriva de `site.name`). |
| `--slug nombre=slug` | Cambia el slug (y la URL `/admin/cms/<slug>`) de la pestaña `nombre`; actualiza las vistas y cascadas que la referencian. Se puede repetir. |
| `--check` | Solo valida e informa, sin escribir nada. |
| `--force` | Permite sobrescribir un archivo existente. Sin `--force` nunca pisa la entrada ni una salida existente. |
| `-h`, `--help` | Muestra el uso. |

Termina con el resumen (`v1 -> v2: N pestañas, E errores, A avisos`). Si queda algún error, no escribe nada.

**Qué revisar a mano después** (la CLI los imprime como avisos):

- **`site.id`:** si v1 no lo tenía, se derivó de `site.name`. Fijalo a mano: es el prefijo de localStorage y no debe
  cambiar.
- **Slugs / URLs:** cada slug sale del `name` de la colección v1; las URLs `/admin/cms/<slug>` pueden no coincidir con
  las del panel anterior (favoritos). Ajustalos con `--slug`.
- **`site.adminTitle`:** queda el genérico "Panel de administración". Poné el nombre que ve la persona.
- **`images.variants`:** v1 no los declara; quedan vacíos. Completalos con los sufijos que genera el sitio.
- **`filters`:** la barra de filtros (categoría, destacados, orden) queda **apagada**; prendela si el panel v1 la tenía.
- **`navGroups`:** la agrupación de pestañas en una sola página no se migra; usá `sections` en una pestaña `single` o
  `group` para el menú.
- **Pestañas especiales de v1** (papelera, listas de invitados): pasan a pestañas `extension`; el sitio tiene que
  registrar la extensión con `defineExtensions` (sección 5).
- **`category_tree`:** solo edita el árbol; los demás campos de esa colección se descartan.
- **Campos con "hero" en el nombre:** se les pone `preset: "hero"` como en v1. Revisá `avifName`.
- **`optionsSource` sin prefijo** se reescribe a `data.<ruta>` / `collection.<slug>.<campo>`; revisá que apunte donde
  corresponde.
- **Claves de v1 sin uso en v2** (ids, rutas de guardado): se ignoran con un aviso; el backend decide dónde guarda.
- **Optimización de imágenes:** en v2 está **apagada por defecto**; prendela (`images.optimizeImages`) si el panel v1
  la hacía.

Después de migrar, corré de nuevo con `--check` hasta que no queden errores, y abrí el panel: el build/render falla con
la ruta de cada clave inválida.

---

## 8. Desarrollo del paquete

El panel vive en `packages/cms-admin` del repo `cms-worker` (monorepo con pnpm). Scripts, desde esa carpeta:

| Script | Qué hace |
|---|---|
| `pnpm test` | `vitest run`: config (normalize, validate, migración, fixtures), cliente, shell y vistas. Incluye un test que falla si el JSON Schema publicado se desfasa de `src/config/vocab.ts`. |
| `pnpm typecheck` | `tsc --noEmit`. |
| `pnpm lint` | `eslint src` con las reglas de seguridad de la sección 6.1. |
| `pnpm build:schema` | `node schema/build.mjs`: regenera `schema/gammacms.config.schema.json` (descripciones en español). **Corrélo cada vez que cambies `vocab.ts` o `schema/build.mjs`** y commiteá el resultado. |

Dónde está cada cosa:

- `src/config/vocab.ts`: vocabulario cerrado (tipos de pestaña y campo, claves válidas); lo comparten `normalize`,
  `validate` y el generador del schema.
- `src/config/normalize.ts`: aplica los **defaults** y resuelve alias; `validate.ts`: reglas, errores y avisos;
  `fromV1.ts`: conversión v1 → v2.
- `src/components/` (Astro) y `src/client/` (TS del navegador); `styles/cms.css`: tokens por defecto.
- `bin/migrate-config.mjs`: la CLI de la sección 7.

**Playground:** `playground/` es un sitio Astro de ejemplo (estático) que consume el paquete como lo haría un sitio
real, con un `gammacms.config.json` y una extensión mínima. Desde la raíz del repo: `pnpm build:playground`; para
verlo en vivo, `pnpm --filter @gammastudio/cms-admin-playground dev`. Probá ahí los cambios de UI y la CSP antes de
publicar un tag.

Al agregar una clave de configuración: súmala a `vocab.ts`, dale su default en `normalize.ts` (si lo tiene), su regla en
`validate.ts` y su descripción en `schema/build.mjs`; corré `pnpm build:schema` y `pnpm test`. Al publicar, creá un
tag en el repo: los sitios lo referencian como `github:GammaStudioDevelop/cms-worker#<tag>`.
