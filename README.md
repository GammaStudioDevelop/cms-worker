# @gammastudio/cms-worker

Librería para armar el backend de un CMS liviano sobre **Cloudflare Workers**: un sitio estático (Astro o cualquier build) se sirve como *static assets* y el mismo Worker expone una API de administración protegida con **Cloudflare Access (Zero Trust)**, guarda los datos y las imágenes en **R2** y dispara el redeploy con un **deploy hook** de Workers Builds.

Qué resuelve: login con Access (validación del JWT), CSRF, lectura/escritura de `data.json` y `products.json` con control de concurrencia, subida validada de imágenes (optimizadas en el panel, en el navegador), servido de imágenes, deploy hook, redirección canónica e IndexNow opcional.

## Estado (v0.2.0)

| Pieza | Estado |
| --- | --- |
| Auth con Cloudflare Access, CSRF, headers de seguridad | Listo |
| Almacenamiento `r2-json` (datos en R2) | Listo |
| Imágenes (subida validada, servido, listado, limpieza) | Listo |
| Deploy hook (secret o guardado desde el panel) | Listo |
| Redirección canónica, redirecciones legacy, sitemap | Listo |
| IndexNow (cron + archivo de clave) | Listo |
| Rutas propias del sitio (`routes`) | Listo |
| **D1** (`storage: { kind: 'd1' }`, `modules.catalogApi`, `modules.lifecycle`) | **No soportado todavía (planificado).** El código existe como esqueleto sin funcionalidad. No lo uses en producción |

`config.ts` ya acepta `storage.kind: 'd1'`, `modules.catalogApi` y `modules.lifecycle` para dejar fijada la forma de la configuración, pero en v0.2.0 no hacen nada útil. Usá `r2-json`.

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
    "@gammastudio/cms-worker": "github:GammaStudioDevelop/cms-worker#v0.2.0&path:/packages/cms-worker"
  }
}
```

O por línea de comandos:

```bash
pnpm add "@gammastudio/cms-worker@github:GammaStudioDevelop/cms-worker#v0.2.0&path:/packages/cms-worker"
```

Notas:

- El paquete exporta **TypeScript fuente** (`src/index.ts`). No hay build previo: lo bundlea wrangler (esbuild) al desplegar.
- **Imágenes:** el Worker no recodifica. El panel optimiza en el navegador (WebP, y además AVIF para el Hero) y sube el resultado; el servidor solo valida (magic bytes, tamaño), elige extensión y `Content-Type`, y guarda sin pisar. La librería no tiene dependencias de runtime, así que el bundle queda chico.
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
| `storage.kind` | `'r2-json' \| 'd1'` | (obligatorio) | Usar `'r2-json'`. `'d1'` aún no funciona |
| `storage.collections` | `string[]` | `['products']` | Colecciones; debe incluir `products`; no usar `data` ni `settings` |
| `storage.internalFields` | `string[]` | `[]` | Campos que se quitan de la API pública |
| `storage.stampDates` | `boolean` | `false` | Sella `createdAt`/`updatedAt` por producto |
| `storage.duplicateIds` | `'allow' \| 'collapse-identical' \| 'reject'` | `'collapse-identical'` | Política ante IDs repetidos |
| `storage.dataDefaults` | `Record<string, unknown>` | sin definir | Claves que se inyectan en `data` si faltan |
| `access.serviceTokens` | `'reject'` | (obligatorio) | Único valor válido |
| `images.prefix` | `'/images/' \| '/media/'` | `'/images/'` | Prefijo público y en R2 |
| `images.rootFallback` | `boolean` | `false` | También sirve/lista imágenes de la raíz del bucket |
| `images.assetsFallback` | `boolean` | `true` | Si falta en R2, cae a `env.ASSETS` |
| `images.absoluteUrls` | `boolean` | `true` | `url` absolutas en listado y subida |
| `images.maxUploadBytes` | `number` | `15728640` (15 MiB) | Tamaño máximo de subida |
| `images.removeBackground` | `boolean` | `false` | Habilita `removeBg` (binding `IMAGES`, salida WebP) |
| `images.maxPixels`, `images.avifForHero` | — | — | **Deprecadas en v0.2.0:** se aceptan y se ignoran (el servidor ya no decodifica ni genera AVIF) |
| `deploy.allowPanelHook` | `boolean` | `false` | Permite guardar el hook desde el panel |
| `deploy.allowedHosts` | `string[]` | `['api.cloudflare.com']` | Hosts válidos para el hook del panel |
| `deploy.userAgent` | `string` | `'GammaStudio-CMS'` | User-Agent del hook |
| `deploy.timeoutMs` | `number` | `10000` | Timeout del hook |
| `redirects.legacy` | `Record<string, string>` | sin definir | Origen -> destino (paths relativos). Exacto, o por prefijo si la clave termina en `/*` |
| `redirects.sitemap` | `boolean` | `false` | `/sitemap.xml` -> `/sitemap-index.xml` |
| `modules.indexnow` | `boolean \| { sitemapPath?: string }` | `false` | IndexNow; `sitemapPath` default `/sitemap-index.xml` |
| `modules.catalogApi` | `boolean` | `false` | Requiere D1 (no soportado todavía) |
| `modules.lifecycle` | `boolean` | `false` | Requiere D1 (no soportado todavía) |
| `serveDataFiles` | `boolean` | `false` | Sirve `/data/data.json` y `/data/products.json` desde R2 |
| `routes` | `(request, env, ctx, helpers) => Promise<Response \| null>` | sin definir | Rutas propias del sitio (ver abajo) |
| `protectAdminPages` | `boolean` | `false` | Las páginas `/admin*` pasan por Access (403 si falla) |
| `publicCors.allowOrigins` | `string[]` | sin definir | Orígenes permitidos en `/api/public/*` (nunca `*`) |

Variables y bindings del entorno: `BUCKET` (R2), `ASSETS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_DEV_BYPASS`, `DEPLOY_HOOK_URL`, `INDEXNOW_KEY`, `IMAGES` (opcional).

### Rutas propias (`routes`)

Corre después de redirects y de las rutas de la librería, y antes del fallback a ASSETS. Bajo `/api/admin/*` la librería ya aplicó Access y el chequeo de `Origin` (el `Content-Type` lo validás vos); la respuesta lleva `no-store` y sin CORS. Devolvé `null` si no atendés la ruta.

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

La librería también exporta `authenticate`, `checkCsrf`, `jsonOk`, `jsonError`, `withAdminHeaders` y `validateConfig`.

## Seguridad

- **CSRF:** en `POST/PUT/PATCH/DELETE` de `/api/admin/*` el `Origin` tiene que ser igual al origen del request (sin `Origin`, 403) y el `Content-Type` tiene que ser `application/json` (o `multipart/form-data` en `upload`).
- **Subidas:** el formato se detecta por *magic bytes* (JPEG, PNG, WebP, AVIF); extensión y `Content-Type` los elige el servidor. Límite de tamaño y nunca se pisa una key existente. El servidor no decodifica ni recodifica.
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
