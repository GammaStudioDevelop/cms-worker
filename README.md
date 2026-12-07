# @gammastudio/cms-worker

Librería para armar el backend de un CMS liviano sobre **Cloudflare Workers**: un sitio estático (Astro o cualquier build) se sirve como *static assets* y el mismo Worker expone una API de administración protegida con **Cloudflare Access (Zero Trust)**, guarda los datos y las imágenes en **R2** y dispara el redeploy con un **deploy hook** de Workers Builds.

Qué resuelve: login con Access (validación del JWT), CSRF, lectura/escritura de `data.json` y `products.json` con control de concurrencia, subida validada de imágenes (optimizadas en el panel, en el navegador), servido de imágenes, deploy hook, redirección canónica e IndexNow opcional.

## Estado (v0.5.2)

| Pieza | Estado |
| --- | --- |
| Auth con Cloudflare Access, CSRF, headers de seguridad | Listo |
| Almacenamiento `r2-json` (datos en R2) | Listo |
| Imágenes (subida validada, servido, listado, limpieza) | Listo |
| Deploy hook (secret o guardado desde el panel) | Listo |
| Redirección canónica, redirecciones legacy, sitemap | Listo |
| IndexNow (cron + archivo de clave) | Listo |
| Rutas propias del sitio (`routes`) | Listo |
| Almacenamiento **D1** (`storage: { kind: 'd1' }`, con mappers del sitio) | Listo (v0.4.0) |
| Panel de administración compartido (`@gammastudio/cms-worker/admin`, configurado con `gammacms.config.json`) | Listo (v0.5.0). Ver [packages/cms-admin/README.md](packages/cms-admin/README.md) |
| `modules.catalogApi`, `modules.lifecycle` | **No implementados todavía.** Se aceptan en la config pero no hacen nada |

## Requisitos

- Una cuenta de Cloudflare con **Workers**, **R2** y **Zero Trust** (el plan gratuito de Zero Trust alcanza para equipos chicos).
- Un sitio que genere archivos estáticos en una carpeta (por ejemplo `dist/` en Astro).
- Node.js con **pnpm** o npm.
- **wrangler 4** (`wrangler@^4`).
- Declarar `global_fetch_strictly_public` en `compatibility_flags` del `wrangler.jsonc` del sitio es **obligatorio**: hace que `fetch()` solo alcance hosts públicos. La librería no puede verificarlo en runtime (ver el ejemplo de `wrangler.jsonc`).

## Instalación

Fijá siempre un tag. En el `package.json` del sitio:

```json
{
  "dependencies": {
    "@gammastudio/cms-worker": "github:GammaStudioDevelop/cms-worker#v0.3.0"
  }
}
```

O por línea de comandos:

```bash
pnpm add "@gammastudio/cms-worker@github:GammaStudioDevelop/cms-worker#v0.3.0"
```

Notas:

- El paquete exporta **TypeScript fuente** (`src/index.ts`). No hay build previo: lo bundlea wrangler (esbuild) al desplegar.
- **Imágenes:** el Worker no recodifica. El panel optimiza en el navegador (WebP, y además AVIF para el Hero) y sube el resultado; el servidor solo valida (magic bytes, tamaño), elige extensión y `Content-Type`, y guarda sin pisar. El Worker no tiene dependencias de runtime, así que el bundle queda chico (las de jSquash son del panel y corren en el navegador).
- Para desarrollar la librería en paralelo al sitio, cloná este repo al lado y usá un enlace local:

  ```json
  "@gammastudio/cms-worker": "link:../cms-worker/packages/cms-worker"
  ```

## Worker mínimo

`src/worker.js` (o `.ts`):

```js
import { createCmsWorker } from '@gammastudio/cms-worker';

export default createCmsWorker({
  site: { url: 'https://example.com' },
  storage: { kind: 'r2-json' },
  access: { serviceTokens: 'reject' },
});
```

`createCmsWorker` devuelve `{ fetch, scheduled }`, listo para exportar como Worker. Valida la configuración al arrancar y falla rápido con un mensaje claro si algo está mal. Lo que no es del CMS cae a `env.ASSETS` (tu sitio estático).

## Ejemplo completo comentado

```js
import { createCmsWorker } from '@gammastudio/cms-worker';

export default createCmsWorker({
  site: {
    url: 'https://example.com',
    // Host canónico: otros hosts se redirigen ahí (301 en GET/HEAD, 308 en el resto).
    canonicalHost: 'example.com',
    // Redirige *.workers.dev al host canónico (default: true si hay canonicalHost).
    workersDevRedirect: true,
    // 'www-and-workers-dev' (default) o 'all'. Nunca redirige localhost.
    redirectHosts: 'www-and-workers-dev',
  },

  storage: {
    kind: 'r2-json',
    collections: ['products'],        // default; podés sumar otras, siempre con 'products'
    stampDates: true,                 // sella createdAt/updatedAt por producto al guardar
    duplicateIds: 'collapse-identical',
    internalFields: [],               // campos que se quitan de /api/public/data
  },

  access: { serviceTokens: 'reject' }, // obligatorio: los Service Tokens se rechazan en admin

  images: {
    prefix: '/images/',               // o '/media/'
    assetsFallback: true,             // si no está en R2, cae a ASSETS (public/images)
    absoluteUrls: true,               // las `url` de listado/subida son absolutas
  },

  deploy: {
    // allowPanelHook: true,          // solo si querés guardar el hook desde el panel (ver "Deploy")
  },

  redirects: {
    sitemap: true,                    // /sitemap.xml -> /sitemap-index.xml
    legacy: { '/tienda': '/productos' },
  },

  modules: { indexnow: true },        // requiere INDEXNOW_KEY y un cron (ver wrangler.jsonc)

  serveDataFiles: true,               // sirve /data/data.json y /data/products.json desde R2
  protectAdminPages: true,            // /admin* también pasa por Access dentro del Worker
});
```

## `wrangler.jsonc`

Cada nombre de abajo es el que lee la librería.

```jsonc
{
  "name": "mi-sitio",
  "main": "src/worker.js",
  "compatibility_date": "2026-07-29",
  // OBLIGATORIO: hace que fetch() solo llegue a hosts públicos. La librería no puede verificarlo
  // en runtime, así que el sitio debe declararlo. (nodejs_compat no es necesario.)
  "compatibility_flags": ["global_fetch_strictly_public"],

  "assets": {
    "directory": "./dist",
    "binding": "ASSETS",              // la librería usa env.ASSETS como fallback
    "run_worker_first": true,         // el Worker ve todos los requests (admin, /images, redirects)
    "not_found_handling": "404-page"
  },

  "r2_buckets": [
    { "binding": "BUCKET", "bucket_name": "mi-sitio" }
  ],

  "vars": {
    // Zero Trust -> Settings -> Custom Pages / Team domain
    "ACCESS_TEAM_DOMAIN": "<team>.cloudflareaccess.com",
    // Application Audience (AUD) Tag. Uno, o varios separados por coma.
    "ACCESS_AUD": "<aud-tag>",
    // Solo si usás IndexNow: 8 a 128 caracteres [A-Za-z0-9-]. Es pública (se sirve en /<clave>.txt).
    "INDEXNOW_KEY": "<clave-indexnow>"
  },

  // Solo si usás IndexNow: compara el sitemap desplegado y avisa los cambios.
  "triggers": { "crons": ["*/15 * * * *"] }
}
```

Otros bindings que la librería reconoce (todos opcionales):

- `IMAGES` (Cloudflare Images): solo para `images.removeBackground`.
- `DEPLOY_HOOK_URL`: es un **secret**, no va en `vars` (ver "Deploy").

La librería no usa rate limiters propios. Si querés limitar rutas públicas tuyas (`routes`), declaralos vos en tu `wrangler.jsonc` y usalos en tu handler.

Si ponés `"workers_dev": false`, el sitio solo responde en tu dominio. Si lo dejás en `true`, recordá que `<account>.workers.dev` también necesita estar cubierto por Access (ver abajo) o redirigirse con `canonicalHost`.

## Cloudflare Zero Trust paso a paso

La librería **valida el JWT de Access dentro del Worker**; no confía en headers como `Cf-Access-Authenticated-User-Email`. Aun así conviene tener Access delante: bloquea el acceso antes de llegar al Worker.

1. **Team domain.** En Zero Trust -> Settings tenés tu dominio de equipo: `<team>.cloudflareaccess.com`. Va en `ACCESS_TEAM_DOMAIN` (sin `https://` ni path).
2. **Crear la aplicación.** Zero Trust -> Access -> Applications -> *Add an application* -> **Self-hosted**.
3. **Destinos** (los mismos que protege el Worker):
   - `example.com/admin*` (el panel; si usás `protectAdminPages`, es lo que el Worker valida).
   - `example.com/api/admin/*` (la API).
   - Si el Worker también responde en `<account>.workers.dev`, agregá los mismos paths de ese hostname.
4. **Política.** Acción *Allow*, regla *Emails* (o un dominio de email) con las personas que pueden administrar. No uses reglas *Service Auth*: los Service Tokens **se rechazan siempre** en el admin (JWT sin email o con `common_name`).
5. **AUD.** Abrí la aplicación -> *Overview* y copiá el **Application Audience (AUD) Tag**. Va en `ACCESS_AUD`. Si tenés varias aplicaciones (por ejemplo dominio y workers.dev), ponelas separadas por coma.
6. **Cookie.** Dejá la cookie de sesión con `SameSite=Lax` (el valor por defecto de Access para apps self-hosted). El JWT viaja en el header `Cf-Access-Jwt-Assertion`; la librería usa la cookie `CF_Authorization` como respaldo.
7. **Desplegar** el Worker con esas variables.

Respuestas de la librería:

| Situación | Respuesta |
| --- | --- |
| Falta `ACCESS_AUD` o `ACCESS_TEAM_DOMAIN` (o son inválidos) y no hay bypass | `500` JSON `access_not_configured` |
| Sin token | `401` JSON `unauthenticated` |
| Token inválido, vencido, de otra audiencia, o Service Token | `401`/`403` JSON |
| Páginas `/admin*` con `protectAdminPages` y sin sesión válida | `403` HTML |

Solo se acepta RS256, con `kid`, y se verifican `iss`, `aud`, `exp` y `nbf`. Las claves JWKS se cachean y solo se vuelven a descargar, como mucho, una vez por minuto ante un `kid` desconocido.

## R2

1. Crear el bucket: `wrangler r2 bucket create mi-sitio` (el nombre va en `bucket_name`).
2. Keys que usa la librería:

| Key | Contenido |
| --- | --- |
| `data/data.json` | Datos generales del sitio (opaco para la librería) |
| `data/products.json` | Colección `products` |
| `data/<colección>.json` | Una por cada colección extra configurada |
| `data/*.prev.json` | Backup de la versión anterior de cada archivo |
| `private/settings.json` | Settings privados (deploy hook guardado desde el panel, último deploy) |
| `images/<nombre>` o `media/<nombre>` | Imágenes subidas (según `images.prefix`) |
| `indexnow/submitted.json` | Estado de IndexNow |

3. **Sembrar datos iniciales** (opcional; sin datos el panel arranca vacío):

```bash
wrangler r2 object put mi-sitio/data/data.json --file ./data/data.json --content-type application/json --remote
wrangler r2 object put mi-sitio/data/products.json --file ./data/products.json --content-type application/json --remote
```

4. `data/`, `private/` e `indexnow/` **nunca se sirven** por `/images/*` (ni por el fallback a ASSETS). El archivo de datos solo es público por `/api/public/data` y, si lo activás, `/data/data.json` y `/data/products.json` (con `internalFields` aplicado).

## Deploy

Con **Workers Builds** (Workers & Pages -> tu Worker -> Settings -> Build -> conectar el repo):

- **Build command:** el de tu sitio, por ejemplo `pnpm install && pnpm build` (genera `dist/`).
- **Deploy command:** `npx wrangler deploy`.

Para que guardar en el panel republique el sitio, creá un **Deploy Hook** (Settings -> Build -> *Deploy Hooks*) y guardalo como secret:

```bash
wrangler secret put DEPLOY_HOOK_URL
```

Con eso, `POST /api/admin/save` dispara el hook (con timeout de 10 s) después de escribir, y `POST /api/admin/deploy` con `{"trigger": true}` lo dispara a mano. Si el hook falla, el guardado igual responde 200 y avisa en `deploy.error`. La API **nunca devuelve la URL** del hook.

**Modo alternativo (hook desde el panel):** activá `deploy: { allowPanelHook: true }` y el panel puede mandar `deployHookUrl` en `POST /api/admin/deploy`. Se guarda en `private/settings.json`, tiene que ser `https` y de un host permitido (`deploy.allowedHosts`, por defecto `['api.cloudflare.com']`). El secret `DEPLOY_HOOK_URL` siempre tiene prioridad.

## Desarrollo local

1. Creá `.dev.vars` (no lo subas al repo):

   ```
   ACCESS_DEV_BYPASS=true
   ```

   El bypass solo funciona con el valor exacto `true` **y** un request a `localhost`, `127.0.0.1` o `[::1]`. En producción no lo definas.

   Si el `wrangler.jsonc` tiene `routes` con el dominio de producción, `wrangler dev` presenta las requests con ese host y el bypass no aplica. Levantalo con `--local-upstream`, **siempre junto con `--ip 127.0.0.1`**:

   ```bash
   wrangler dev --ip 127.0.0.1 --port 8787 --local-upstream 127.0.0.1:8787
   ```

   Con `--local-upstream` el host de toda request se reescribe a `127.0.0.1`, así que cualquiera que llegue al puerto entra con el bypass. `--ip 127.0.0.1` hace que solo escuche en loopback (sin él, según la versión de wrangler, puede escuchar en todas las interfaces y otra máquina de la red local tendría acceso al CMS).

   Al rechazar una request sin leer el body, la librería lo drena solo en `localhost` (hasta 1 MiB y 2 s) para que el proxy de `wrangler dev` no corte la request siguiente ("Network connection lost"); en producción lo cancela sin esperar.

2. Sembrá el R2 local con `--local`:

   ```bash
   wrangler r2 object put mi-sitio/data/data.json --file ./data/data.json --local
   ```

3. Compilá el sitio y levantá el Worker: `pnpm build && wrangler dev`.

## Contrato HTTP

Todas las respuestas de `/api/*` son JSON. Los errores tienen la forma `{ "success": false, "error": "...", "code": "..." }`. Todo `/api/admin/*` lleva `Cache-Control: no-store` y nunca manda `Access-Control-Allow-Origin`.

| Ruta | Método | Auth | Descripción |
| --- | --- | --- | --- |
| `/api/admin/data` | GET, HEAD | Access | Datos y colecciones + `rev` |
| `/api/admin/save` | POST (JSON) | Access + Origin | Guarda datos y/o colecciones |
| `/api/admin/deploy` | GET, HEAD / POST (JSON) | Access + Origin en POST | Estado del hook / disparar |
| `/api/admin/images` | GET, HEAD | Access | Lista las imágenes |
| `/api/admin/upload` | POST (multipart) | Access + Origin | Sube una imagen |
| `/api/public/data` | GET, HEAD | Pública | Lo que lee el build del sitio |
| `/images/*` (o `/media/*`) | GET, HEAD | Pública | Sirve imágenes desde R2 |
| `/data/data.json`, `/data/products.json` | GET, HEAD | Pública | Solo con `serveDataFiles: true` |
| `/<INDEXNOW_KEY>.txt` | GET, HEAD | Pública | Solo con `modules.indexnow` |

Un método no soportado en una ruta conocida responde `405` con `Allow`. `OPTIONS` en admin responde `405`.

### `GET /api/admin/data`

```json
{ "success": true, "data": { }, "products": { "products": [ ] }, "source": "r2", "rev": "..." }
```

Si el documento no existe, `data` / `products` son `null` y `source` es `"empty"`. Cada colección extra aparece con su nombre como clave.

### `POST /api/admin/save`

Request (`Content-Type: application/json`, `Origin` igual al del sitio):

```json
{ "data": { }, "products": { "products": [ ] }, "rev": "...", "force": false }
```

- Hay que mandar al menos `data`, `products` o una colección extra.
- `rev` es opcional. Sin `rev`, gana la última escritura (con backup `.prev.json`). Con un `rev` desactualizado y sin `force`: **`409`** `{ "success": false, "code": "conflict", "currentRev": "..." }`.
- IDs repetidos (según `duplicateIds`): `400` con `code: "duplicate_id"`.

Response:

```json
{
  "success": true, "savedAt": "2026-01-01T00:00:00.000Z", "rev": "...",
  "deletedImages": [], "deploy": { "triggered": true },
  "hasDeployHook": true, "redeployTriggered": true
}
```

Las imágenes de productos eliminados se borran de R2 solo si ya no están referenciadas.

### `/api/admin/deploy`

- `GET` -> `{ "success": true, "configured": true, "hasDeployHook": true, "source": "env", "lastDeploy": { } }`
- `POST {"trigger": true}` -> `{ "success": true, "configured": true, "deploy": { "triggered": true } }`
- `POST {"deployHookUrl": "https://..."}` -> solo con `allowPanelHook`; no dispara el deploy por sí solo.

### `/api/admin/images` y `/api/admin/upload`

- `GET` -> `{ "success": true, "images": [{ "key", "name", "url", "size", "uploaded" }] }` (más nuevas primero).
- `POST` multipart con `file` y, opcional, `filename` y `removeBg` (`1`, requiere `images.removeBackground` y el binding `IMAGES`; el resultado se guarda como WebP con transparencia). Los campos `optimize` y `avif` se aceptan por compatibilidad pero no tienen efecto: el archivo se guarda tal cual. Para el Hero, el panel sube el `.webp` y el `.avif` por separado con el mismo nombre base.
- Respuesta: `{ "success": true, "key", "name", "url", "size", "contentType", "optimized": false, "optimizeError": null, "avifKey": null, "avifUrl": null, "originalSize", "backgroundRemoved", "removeBgError" }`. `name` y `url` son los **finales** (el servidor elige extensión y nunca pisa una key existente: agrega un sufijo).
- Límites: 15 MiB por defecto (`413`, configurable con `images.maxUploadBytes`), formato no soportado (`415`).
- Opt-in (v0.3.0):
  - `images.overwrite: true`: la respuesta agrega `replaced: boolean`. Reemplaza `<prefijo><nombre>.<ext>` solo si el `filename` pedido es canónico (`[a-zA-Z0-9_-]`, máx. 80, sin cambios al sanearlo) y no trae extensión o trae la del formato real (`jpg`/`jpeg` para JPEG; se respeta la pedida, así `foo.jpeg` legado se reemplaza en `foo.jpeg`). Con otra extensión (p. ej. pide `foo.png` y manda WebP) o un nombre que el saneo altera, se comporta como sin overwrite (sufijo). Con `images.variants`, si ya existe otro original con el mismo nombre base y otra extensión de origen (en el prefijo o, con `rootFallback`, en la raíz), tampoco reemplaza: va con sufijo, para que dos originales no compartan variantes. Con overwrite, las imágenes que sirve la librería pasan a `Cache-Control: public, max-age=300, must-revalidate` con `ETag` y `304` ante `If-None-Match`. Nombres con `/`, `\`, `..` o caracteres de control → `400 invalid_filename`. El put de R2 reemplaza de forma atómica después de validar todo: si la validación falla, el objeto anterior queda intacto.
  - `images.uploadFormats: ['webp', 'avif']`: otro formato (detectado por magic bytes) → `415 format_not_allowed`. Lo que no es imagen sigue siendo `415 unsupported_media_type`.
  - `images.variants: { suffixes: ['-w600', '-w1200'] }`: el `GET` oculta las variantes (`foo-w600.webp`) y agrega `missingVariants: boolean` a cada original con extensión de origen (default `webp`, `jpg`, `jpeg`, `png`); las variantes se buscan siempre bajo el prefijo. Si el archivo subido es un original (extensión de origen), un base que ya tenga un original de otro formato cuenta como ocupado (sufijo). Con `deleteWithOriginal: true` (default `false`) la limpieza tras guardar borra también las variantes del original borrado, salvo que otro original con el mismo base siga referenciado o en R2; un original real con nombre de variante (p. ej. `banner-w600.webp`) se trataría como variante de `banner.jpg`, así que activalo solo si el panel controla los nombres.

### `/api/public/data`

```json
{ "success": true, "data": { }, "products": { "products": [ ] }, "source": "r2" }
```

Incluye también los productos `hidden`; solo se quitan los campos de `storage.internalFields`. Es lo que debería leer el build del sitio.

## Referencia de configuración

`createCmsWorker(config)`. Obligatorios: `site.url`, `storage.kind`, `access.serviceTokens`.

| Opción | Tipo | Default | Descripción |
| --- | --- | --- | --- |
| `site.url` | `string` | (obligatorio) | URL del sitio (http/https) |
| `site.canonicalHost` | `string` | sin definir | Host canónico sin esquema (`example.com`) |
| `site.workersDevRedirect` | `boolean` | `true` si hay `canonicalHost` | Redirige `*.workers.dev` al canónico |
| `site.redirectHosts` | `'www-and-workers-dev' \| 'all'` | `'www-and-workers-dev'` | Qué hosts se redirigen. Nunca localhost |
| `storage.kind` | `'r2-json' \| 'd1'` | (obligatorio) | `'d1'` desde v0.4.0 (ver [Storage D1](#storage-d1-v040)). Las opciones de abajo hasta `dataDefaults` son de `r2-json` |
| `storage.collections` | `string[]` | `['products']` | Colecciones; debe incluir `products`; no usar `data` ni `settings` |
| `storage.internalFields` | `string[]` | `[]` | Campos que se quitan de la API pública |
| `storage.stampDates` | `boolean` | `false` | Sella `createdAt`/`updatedAt` por producto |
| `storage.duplicateIds` | `'allow' \| 'collapse-identical' \| 'reject'` | `'collapse-identical'` | Política ante IDs repetidos |
| `storage.dataDefaults` | `Record<string, unknown>` | sin definir | Claves que se inyectan en `data` si faltan |
| `storage.items` / `storage.data` | `D1ItemMapper` / `D1DataMapper` | sin definir | d1. Mappers del sitio; van juntos y son obligatorios si `data`/`save` están activas |
| `storage.settingsTable` | `string` | `'site_settings'` | d1. Tabla clave-valor (`key`, `value`, `updated_at`) |
| `storage.deployStatusKey` | `string` | `'deploy_status'` | d1. Clave del estado del último deploy |
| `storage.revField` | `string` | `'_rev'` | d1. Campo de versión que se agrega a cada ítem en `/data` |
| `storage.maxBodyBytes` | `number` | `5242880` (5 MB) | d1. Tope del body de `/save` (`413 payload_too_large`) |
| `access.serviceTokens` | `'reject'` | (obligatorio) | Único valor válido |
| `images.prefix` | `'/images/' \| '/media/'` | `'/images/'` | Prefijo público y en R2 |
| `images.rootFallback` | `boolean` | `false` | También sirve/lista imágenes de la raíz del bucket |
| `images.assetsFallback` | `boolean` | `true` | Si falta en R2, cae a `env.ASSETS` |
| `images.absoluteUrls` | `boolean` | `true` | `url` absolutas en listado y subida |
| `images.maxUploadBytes` | `number` | `15728640` (15 MiB) | Tamaño máximo de subida |
| `images.removeBackground` | `boolean` | `false` | Habilita `removeBg` (binding `IMAGES`, salida WebP) |
| `images.overwrite` | `boolean` | `false` | v0.3.0. La subida puede reemplazar una key con el mismo nombre (ver contrato). Las imágenes que sirve la librería pasan de `immutable` 1 año a `public, max-age=300, must-revalidate` + `ETag`/`304`. Si el sitio sirve las imágenes por otro camino (p. ej. su propio router con Cache API), invalidar esa caché es responsabilidad del sitio |
| `images.uploadFormats` | `('jpeg' \| 'png' \| 'webp' \| 'avif')[]` | los 4 | v0.3.0. Allowlist de formatos en la subida (`415 format_not_allowed`) |
| `images.variants` | `{ suffixes: string[]; extension?: 'webp' \| 'avif' \| 'jpg' \| 'png'; sourceExtensions?: string[]; deleteWithOriginal?: boolean }` | sin definir | v0.3.0. Oculta variantes en el listado y marca `missingVariants`. `extension` default `'webp'`; `sourceExtensions` default `['webp','jpg','jpeg','png']`; `deleteWithOriginal` default `false` |
| `images.maxPixels`, `images.avifForHero` | — | — | **Deprecadas en v0.2.0:** se aceptan y se ignoran (el servidor ya no decodifica ni genera AVIF) |
| `deploy.allowPanelHook` | `boolean` | `false` | Permite guardar el hook desde el panel |
| `deploy.allowedHosts` | `string[]` | `['api.cloudflare.com']` | Hosts válidos para el hook del panel |
| `deploy.userAgent` | `string` | `'GammaStudio-CMS'` | User-Agent del hook |
| `deploy.timeoutMs` | `number` | `10000` | Timeout del hook |
| `redirects.legacy` | `Record<string, string>` | sin definir | Origen -> destino (paths relativos). Exacto, o por prefijo si la clave termina en `/*` |
| `redirects.sitemap` | `boolean` | `false` | `/sitemap.xml` -> `/sitemap-index.xml` |
| `modules.indexnow` | `boolean \| { sitemapPath?: string }` | `false` | IndexNow; `sitemapPath` default `/sitemap-index.xml` |
| `modules.catalogApi` | `boolean` | `false` | Requiere D1. Todavía no hace nada |
| `modules.lifecycle` | `boolean` | `false` | Requiere D1. Todavía no hace nada |
| `onWrite` | `(env, { kind: 'save', siteChanged }) => Promise<void>` | sin definir | v0.4.0 (d1). Se llama tras un `/save` que escribió algo (p. ej. invalidar una caché KV). Si lanza, se loguea y el save sigue siendo 200 |
| `serveDataFiles` | `boolean` | `false` | Sirve `/data/data.json` y `/data/products.json` desde R2 |
| `routes` | `(request, env, ctx, helpers) => Promise<Response \| null>` | sin definir | Rutas propias del sitio (ver abajo) |
| `adminRoutes` | `{ data?, save?, deploy?, images?, upload?: boolean }` | todas `true` | v0.3.0. Una ruta admin interna en `false` la atiende el sitio vía `routes` (ver abajo) |
| `siteAdminCsrf` | `'origin' \| 'strict'` | `'origin'` | v0.3.0. CSRF de las rutas propias bajo `/api/admin/*`. `'strict'`: además del Origin, métodos no seguros **con body** exigen `application/json` o `multipart/form-data` (415) |
| `protectAdminPages` | `boolean` | `false` | Las páginas `/admin*` pasan por Access (403 si falla). Se compara el path decodificado y en minúsculas (`/ADMIN`, `/%61dmin` también) |
| `publicCors.allowOrigins` | `string[]` | sin definir | Orígenes permitidos en `/api/public/*` (nunca `*`) |
| `bindings` | `{ bucket?: string; db?: string; kv?: string }` | `BUCKET`, `DB`, `CACHE` | v0.3.0. Nombres de los bindings del sitio (p. ej. `{ bucket: 'CMS_BUCKET', kv: 'CACHE_KV' }`). Las rutas propias reciben un env donde `env.BUCKET` apunta al binding configurado (y el original sigue disponible) |

Variables y bindings del entorno: `BUCKET` (R2; otro nombre con `bindings.bucket`), `ASSETS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_DEV_BYPASS`, `DEPLOY_HOOK_URL`, `INDEXNOW_KEY`, `IMAGES` (opcional).

### Rutas propias (`routes`)

Corre después de redirects y de las rutas de la librería, y antes del fallback a ASSETS. Bajo `/api/admin/*` la librería ya aplicó Access y el chequeo de `Origin` (el `Content-Type` lo validás vos con `h.checkCsrf(request, { expect: 'json' })`, o activá `siteAdminCsrf: 'strict'`); la respuesta lleva `no-store` y sin CORS. Devolvé `null` si no atendés la ruta (bajo `/api/*` → 404 JSON). Si tu handler responde un error (`>= 400`) sin leer el body, la librería lo descarta (ver "Desarrollo local"); las respuestas exitosas no se tocan.

Bajo `/api/admin/*`, `h.identity` trae la identidad que la librería ya validó: `{ email }` (JWT de Access de una persona) o `{ devBypass: true }` (bypass local). No hace falta revalidar. En cualquier otra ruta `h.identity` es `undefined`. Los Service Tokens nunca llegan acá (se rechazan siempre).

```js
createCmsWorker({
  // ...
  async routes(request, env, ctx, h) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/admin/hola') return h.jsonOk({ hola: 'mundo' });
    return null;
  },
});
```

La librería también exporta `authenticate`, `checkCsrf`, `jsonOk`, `jsonError`, `withAdminHeaders` y `validateConfig` (tipos: `CmsIdentity`, `CmsAdminRouteName`, `AuthResult`, …). `checkCsrf` acepta `expect: 'json' | 'multipart' | 'json-or-multipart' | 'none'` (`'json-or-multipart'` solo exige tipo si hay body).

#### Atender rutas admin internas desde el sitio (`adminRoutes`, v0.3.0)

Un sitio con su propia lógica de datos (p. ej. D1) puede apagar rutas internas y atenderlas con `routes`, sin perder la auth/CSRF/headers de la librería:

```ts
createCmsHandler({
  // ...
  adminRoutes: { data: false, save: false, deploy: false }, // images/upload siguen en la librería
  siteAdminCsrf: 'strict',
  async routes(request, env, ctx, h) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/admin/data' && request.method === 'GET') return h.jsonOk(await miData(env, h.identity));
    return null;
  },
});
```

Una ruta desactivada se comporta como cualquier ruta propia bajo `/api/admin/*`: 401/403 sin sesión válida (aunque `routes` exista), 403 sin `Origin` correcto en POST/PUT/PATCH/DELETE, `OPTIONS` → 405, `no-store` y sin CORS, y 404 JSON si `routes` devuelve `null`. El método lo valida el sitio (la librería ya no responde 405 por ella). Sin `adminRoutes` no cambia nada.

### Montar en un Worker existente (`createCmsHandler`, v0.3.0)

Para sitios que ya tienen su Worker (p. ej. Hono) y delegan rutas en la librería:

```ts
import { createCmsHandler } from '@gammastudio/cms-worker';

const cms = createCmsHandler({
  site: { url: 'https://example.com' },
  storage: { kind: 'r2-json' },
  access: { serviceTokens: 'reject' },
  protectAdminPages: true,
  images: { overwrite: true, uploadFormats: ['webp', 'avif'], variants: { suffixes: ['-w600', '-w1200'] } },
  bindings: { bucket: 'CMS_BUCKET', kv: 'CACHE_KV' },
});

// Todo el admin (API y páginas) pasa por la librería; si devuelve null, sigue el sitio.
const viaCms = async (c, next) => (await cms.handle(c.req.raw, c.env, c.executionCtx)) ?? next();
app.all('/api/admin/*', viaCms);
app.all('/admin', viaCms);
app.all('/admin/*', viaCms);

export default {
  fetch: app.fetch,
  // handle() no cubre el cron: si usás modules.indexnow / lifecycle, llamalo desde tu scheduled.
  scheduled: (controller, env, ctx) => cms.scheduled(controller, env, ctx),
};
```

- `handle()` devuelve `null` si la ruta no es del CMS (o si es una página `/admin*` con sesión válida: el sitio la sirve), nunca cae a `env.ASSETS` (404 JSON para imágenes ausentes) y responde 500 JSON (`no-store` en admin) ante errores no controlados. Bajo `/api/*` nunca devuelve `null`.
- Valida la config al crearse, igual que `createCmsWorker`.
- Las respuestas de la librería que no leen el body (401/403/404/405/413/415) lo descartan antes de responder (evita "Network connection lost" en `wrangler dev`).
- Las `routes` del sitio reciben en modo handler un env **sin `ASSETS`** (y con los alias de `bindings`).
- `protectAdminPages` solo protege lo que el host le pase: montá también `/admin` y `/admin/*` (como arriba). Cloudflare Access en el edge sobre `/admin*` y `/api/admin/*` sigue siendo obligatorio; la validación del Worker es una segunda capa.
- Con `storage.kind: 'd1'` el storage se crea recién al usarlo, así que imágenes, upload y rutas propias funcionan aunque `data`/`save` estén desactivadas.

### Storage D1 (v0.4.0)

Para sitios con su catálogo en D1. La librería es dueña del protocolo con el panel (versiones por ítem, conflictos, guardado atómico, deploy). El sitio solo aporta dos mappers que conocen su esquema:

```ts
import { createCmsHandler, CmsValidationError, type D1ItemMapper, type D1DataMapper } from '@gammastudio/cms-worker';

const products: D1ItemMapper<Item, Row> = {
  collection: 'products',
  versionColumn: { table: 'products', id: 'id', column: 'updated_at' }, // cambia en TODA escritura
  // id, name, normalize, load, isActive, editable, prepare, toPanel,
  // upsertStatements, removeStatements, referencedImageKeys...
};
const siteData: D1DataMapper = {
  versionQuery: { sql: 'SELECT MAX(updated_at) AS v FROM site_settings' }, // cubre todas las tablas del documento
  // load, plan
};

const cms = createCmsHandler({
  site: { url: 'https://example.com' },
  storage: { kind: 'd1', items: products, data: siteData },
  access: { serviceTokens: 'reject' },
  bindings: { db: 'DB', bucket: 'CMS_BUCKET' },
  onWrite: async (env) => { /* invalidar caché */ },
});
```

- `GET /api/admin/data` → `{ success, data, dataRev, products: { products: [...] }, source: 'd1' }`; cada ítem lleva `_rev` (`revField`).
- `POST /api/admin/save` acepta `data`, la lista de ítems, `knownProducts` (id → rev que conocía el panel), `knownDataRev` y `force`. Respuestas: 200 con `stats`, `revs`, `dataRev`, `siteChanged`, `settingsChanged`, `dataSkipped` y el resultado del deploy; 409 `conflict` con `conflicts: [{ id, name, reason: 'edited' | 'deleted' }]`, `dataConflict` y, si otra escritura se cruzó dos veces, `concurrent: true`; 400 `validation_error` con `details` cuando el mapper lanza `CmsValidationError`.
- Todo el guardado va en un solo `db.batch` con un guard que aborta si alguna versión leída cambió en el medio (nunca pisa en silencio). `force` salta el 409 pero respeta el guard.
- El deploy se dispara solo si `D1DataMapper.plan` devuelve `deployNeeded` (o con `POST /api/admin/deploy`); el estado queda en `settingsTable` bajo `deployStatusKey`.
- Topes: body de `/save` 5 MB, 5000 ítems, 64 niveles de anidamiento; body de `/deploy` 16 KiB.
- `stableHash`, `planItemSync` y `planDataSync` se exportan para que el sitio pueda probar sus mappers. Detalle del contrato en `docs/diseno-d1.md` (sección 10).

## Seguridad

- **CSRF:** en `POST/PUT/PATCH/DELETE` de `/api/admin/*` el `Origin` tiene que ser igual al origen del request (sin `Origin`, 403) y el `Content-Type` tiene que ser `application/json` (o `multipart/form-data` en `upload`).
- **Subidas:** el formato se detecta por *magic bytes* (JPEG, PNG, WebP, AVIF); extensión y `Content-Type` los elige el servidor. Límite de tamaño y nunca se pisa una key existente (salvo `images.overwrite`, opt-in). El servidor no decodifica ni recodifica.
- **Imágenes servidas** con `X-Content-Type-Options: nosniff` y `CSP: default-src 'none'; sandbox`. Nunca salen `data/`, `private/` ni `indexnow/`.
- **Sin `Access-Control-Allow-Origin: *`**: el admin no manda CORS; `/api/public/*` solo con `publicCors.allowOrigins` explícito.
- **Access:** JWT RS256 validado contra el JWKS del equipo (cooldown de 60 s ante `kid` desconocido); Service Tokens siempre rechazados; bypass de dev solo en localhost.
- **Deploy hook:** secret o `https` + host permitido; la URL nunca se devuelve por la API.
- **Redirección canónica segura:** el destino se arma con `new URL(origin)` y el path aparte (sin open redirect); 301 en GET/HEAD y 308 en el resto.
- Los errores 500 no filtran el mensaje interno.

**Reportar una vulnerabilidad:** no abras un issue público. Usá *Report a vulnerability* en la pestaña *Security* del repositorio (github.com/GammaStudioDevelop/cms-worker/security) con los pasos para reproducirla.

## Desarrollo de la librería

```bash
pnpm install
pnpm typecheck
pnpm test      # vitest + @cloudflare/vitest-pool-workers (Miniflare)
```

Versionado [SemVer](https://semver.org/lang/es/). Los cambios se registran en [CHANGELOG.md](./CHANGELOG.md), con la sección **Seguridad** primero. Los sitios fijan un tag exacto y actualizan a conciencia.

## Licencia

[MIT](./LICENSE) © 2026 Gamma Studio
