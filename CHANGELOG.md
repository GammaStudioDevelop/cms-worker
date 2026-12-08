# Changelog

Formato: cada versión lista **Seguridad** primero, para saber qué sitios hay que actualizar.

## [0.5.4] - 2026-12-08

Solo el panel; el Worker no cambia. Sin cambios para los sitios que no usen lo nuevo.

### Cambios
- `temporal.extend.options: []`: sin atajos de meses (+1, +3…) junto a "Extender"; queda solo el selector de meses. Antes la lista vacía era un error de validación.

## [0.5.3] - 2026-12-07

Solo el panel; el Worker no cambia. Sin cambios para los sitios que no usen lo nuevo.

### Cambios
- `theme.titleWeight`: peso de los títulos del panel (`"700"` = negrita). Los títulos llevan la clase `font-cms-heading`; sin la clave heredan el peso como antes.
- Ícono `gift`.

## [0.5.2] - 2026-12-07

Solo el panel; el Worker no cambia.

### Cambios
- Editor: el precio se muestra junto al título (con descuento: original tachado, final y pastilla "-X%") y se actualiza mientras se edita. Usa el mismo cálculo que la tarjeta. Solo con `card.subtitleFormat: "currency"`.
- `card.footer`: campo que se muestra abajo a la izquierda de la tarjeta, separado con " · " (de un campo `variants`, solo los talles con stock).
- Badges: el `label` admite `{value}`, el valor del propio campo (`"-{value}%"`).
- Campo `number`: flechas propias para subir y bajar (respetan `step`, `min`, `max` y ↑/↓ del teclado) en lugar de las nativas del navegador.
- `textarea`: crece con el texto (`field-sizing: content`) de ~3 a 6 líneas; después, barra de desplazamiento.
- Toggle apagado con el color principal translúcido (antes usaba un color que el tema no configura).
- Ícono `shirt` redibujado con proporciones de remera.

## [0.5.1] - 2026-12-06

### Cambios
- Panel: el pie "Desarrollado por" del menú lateral va en columna (texto arriba, logo abajo) para que no se corte en dos renglones.
- `.gitattributes` con `eol=lf`: en Windows con `core.autocrlf=true` el checkout dejaba CRLF y fallaban los tests que leen plantillas y el schema.

## [0.5.0] - 2026-12-05

Panel de administración compartido. El Worker (`@gammastudio/cms-worker`) no cambia: los sitios que no usan el panel nuevo pueden actualizar sin tocar nada.

### Seguridad
- El panel arma todo el DOM con `createElement` + `textContent`: sin `innerHTML` ni diálogos nativos (lo hace cumplir ESLint, también en extensiones). Las URLs de imágenes y enlaces se filtran (sin `javascript:`, `data:` ni hosts no permitidos).
- Los datos de arranque se inyectan con `jsonForScript` (escapa `<`, `>`, `&`, U+2028/2029) y los colores del tema se validan antes de ir al `<style>`.
- "Tu sesión venció" solo aparece si una prueba sin seguir redirects confirma el redirect de Access; un corte de red ya no lo dispara.
- `removeBackground: "browser"` es experimental y la validación avisa: descarga el modelo desde un CDN externo. `true` usa Cloudflare Images en el Worker del sitio.

### Cambios
- Paquete `packages/cms-admin`, expuesto como `@gammastudio/cms-worker/admin` (componentes Astro, `styles/cms.css`, schema JSON). Se configura con `gammacms.config.json` v2 (schema en `admin/schema/`); las v1 se leen y se migran con la CLI `bin/cms-admin.mjs migrate-config`, que se corre desde una copia del repo.
- Pestañas: `collection`, `view`, `single` (con `sections`), `object_list`, `category_tree`, `temporal`, `group` y `extension` (con `count`, `searchable`, `ctx.refreshData()`, `ctx.search`).
- Tema con tokens `cms-*`, modo oscuro automático (`theme.dark: false` lo apaga), fuentes con peso configurable y 31 íconos (`icon`), sin emojis en la pestaña del navegador.
- Imágenes: optimización en el navegador opcional (`optimizeImages`, apagada por defecto) con `formats`/`heroFormats` (WebP, AVIF o ambos), biblioteca, arrastrar para ordenar y portada; `removeBackground` por campo o global (apagado por defecto).
- Tarjetas con descuento (`card.discount`), badges abajo (`position: "bottom"`) y barra de filtros configurable (`filters`, apagada por defecto).
- `site.adminHost` + `cmsHostRedirect` (subdominio del panel) y `site.poweredBy` (pie "Desarrollado por", activo por defecto).
- Calendario DD/MM/AAAA que se puede tipear y marca el día mientras se escribe, papelera con contador y búsqueda, borradores locales con autoguardado, transiciones entre pestañas y animaciones sin librerías (respetan `prefers-reduced-motion`).

### Compatibilidad
- Requiere Astro ≥ 7 y Tailwind ≥ 4 en el sitio.
- Con `capabilities.storage: "d1"`, `listKey` tiene que coincidir con la colección (el backend usa la misma clave); la validación lo marca como error.

## [0.4.0] - 2026-12-02

Storage D1. Los sitios con `r2-json` no cambian.

### Seguridad
- El guardado d1 es atómico: todo va en un solo `db.batch` con un guard que aborta si una versión leída (por ítem o del documento) cambió entre la lectura y la escritura. Se replanifica una vez; si vuelve a cruzarse otra escritura, `409` con `concurrent: true` y nada escrito. `force` salta el 409 del plan pero nunca el guard.
- Las versiones que devuelve el save se releen después de escribir: si otra escritura se metió en el medio, el rev vuelve como `''` (el panel lo trata como desconocido) en vez de quedar marcado como propio.
- Topes antes de normalizar o hashear: body de `/save` 5 MB (`413`), 5000 ítems, 64 niveles de anidamiento; body de `/deploy` 16 KiB.
- Los identificadores SQL de la config (`versionColumn`, `settingsTable`) se validan como nombres simples; `revField` no puede ser un campo reservado.

### Cambios
- `storage: { kind: 'd1', items, data }` con dos mappers del sitio (`D1ItemMapper`, `D1DataMapper`): `/api/admin/data`, `/save` y `/deploy` pasan a funcionar con d1 (antes respondían 500).
- Protocolo por ítem: `_rev` por ítem (`stableHash`) y `dataRev`; el save acepta `knownProducts`/`knownDataRev` y devuelve conflictos `edited`/`deleted` con nombre visible, `stats`, `revs`, `siteChanged`, `settingsChanged`, `dataSkipped`.
- `CmsValidationError` para que el mapper devuelva `400 validation_error` con `details`.
- `onWrite(env, { kind: 'save', siteChanged })`: gancho de invalidación de caché tras un save que escribió algo; si falla se loguea y el save sigue en 200.
- Deploy con d1: solo si el plan del documento marca `deployNeeded`; estado en `settingsTable` (default `site_settings`) bajo `deployStatusKey` (default `deploy_status`).
- Exportados: `D1_STORAGE_DEFAULTS`, `CmsValidationError`, `stableHash`, `planItemSync`, `planDataSync` y los tipos del protocolo (`D1ItemMapper`, `D1DataMapper`, `ItemSaveResult`, `CmsD1StorageConfig`, `CmsWriteInfo`, …).

### Compatibilidad
- Sitios con `r2-json`: sin cambios.
- Sitios con `storage.kind: 'd1'` y rutas propias (`adminRoutes: { data: false, ... }`) siguen funcionando igual; para usar las rutas internas hay que pasar los mappers.
- `modules.catalogApi` y `modules.lifecycle` siguen sin implementar.

## [0.3.0] - 2026-12-01

Todo es opt-in: sin las opciones nuevas, el comportamiento es el de v0.2.1.

- Tipos: `base64UrlToBytes` devuelve `Uint8Array<ArrayBuffer>` (compila con TypeScript 6 en sitios que usan TS 6). Sin cambio en tiempo de ejecución.

### Seguridad
- `images.overwrite` (default `false`) es la única forma de reemplazar una imagen. Solo dentro del prefijo de imágenes, solo con un nombre canónico cuya extensión coincide con el formato real (magic bytes); nombres con `/`, `\`, `..` o caracteres de control → `400 invalid_filename` (no se sanean hacia otra key). Nunca se borra antes de escribir: el put reemplaza atómicamente después de toda la validación.
- Con `images.overwrite`, las imágenes servidas por la librería pasan a `Cache-Control: public, max-age=300, must-revalidate` con `ETag`/`304` (sin overwrite sigue `immutable` 1 año).
- Con `images.variants`, un original de otro formato con el mismo nombre base ocupa el nombre (sufijo; con overwrite no reemplaza), para que dos originales no compartan variantes.
- `protectAdminPages` compara el path decodificado y en minúsculas (`/ADMIN`, `/%61dmin` ya no esquivan la auth). Afecta a `createCmsWorker` solo en esos paths raros.
- Sin cambios en Access: los Service Tokens se siguen rechazando siempre.
- Dev local: con `--local-upstream` hay que usar también `--ip 127.0.0.1` (el host se reescribe a 127.0.0.1 y el bypass aplicaría a cualquiera que llegue al puerto). Documentado en el README.
- `adminRoutes` (default todas `true`): una ruta admin interna desactivada (`data`, `save`, `deploy`, `images`, `upload`) pasa a `routes` con la misma auth (401/403), chequeo de Origin, `OPTIONS` 405 y headers admin (`no-store`, sin CORS); 404 JSON si `routes` devuelve null. Nunca queda sin auth.
- `siteAdminCsrf: 'strict'` (opt-in): en rutas propias bajo `/api/admin/*`, métodos no seguros con body exigen `application/json` o `multipart/form-data` (`415 unsupported_media_type`), igualando el CSRF de las rutas internas. Default `'origin'` (solo Origin, como v0.2.x; un sitio puede validar su Content-Type con `h.checkCsrf`).

### Cambios
- `createCmsHandler(config)`: handler montable dentro del router de un Worker existente (`handle()` → `Response | null`, sin fallback a ASSETS). Tipo `CmsHandler` exportado.
- Storage perezoso (`lazyStorage`, exportado): se crea en el primer uso, así images/upload funcionan con `storage.kind: 'd1'` (aún sin implementar).
- Las respuestas de la librería en `/api/admin/*` que no leyeron el body (401/403/404/405 y 413/415 tempranos del upload) lo descartan (`rejectEarly`). No cambia ninguna respuesta.
- `images.uploadFormats`: allowlist de formatos (`415 format_not_allowed`).
- `images.variants`: `GET /api/admin/images` oculta variantes (`-w600`, `-w1200`, …) y marca `missingVariants`. `deleteWithOriginal` (opt-in) borra las variantes del original borrado, nunca si otro original con el mismo base sigue referenciado o en R2.
- Overwrite respeta `foo.jpeg` legado (reemplaza `foo.jpeg`, no crea `foo.jpg`).
- `createCmsHandler().scheduled()` para sitios que usan crons.
- `bindings`: la unicidad se valida contra los nombres efectivos (incluye los defaults).
- Se quita `validateEnv` (código muerto, no exportado).
- `bindings: { bucket?, db?, kv? }`: nombres de bindings del sitio, validados en `validateConfig`. Aplica a `createCmsWorker` (fetch y cron) y `createCmsHandler`. La vista del env es un Proxy sobre un objeto vacío (funciona con envs congelados).
- Tipos exportados: `CmsImageFormat`, `CmsRouteHelpers`, `CmsRoutesHandler`, `CmsIdentity`, `CmsAdminRouteName`, `AuthResult`.
- `routes` recibe `h.identity` (`{ email?, devBypass? }`) bajo `/api/admin/*`: la identidad ya validada, sin revalidar. Fuera de admin la clave no existe.
- `checkCsrf` acepta `expect: 'json-or-multipart'` (tipo exigido solo si hay body).
- Rechazos con body sin leer (`rejectEarly`): en producción `cancel()` sin esperar, como v0.2.1 (un body que nunca termina no retiene el 401). Solo con host `localhost`/`127.0.0.1`/`[::1]` (wrangler dev, "Network connection lost") se drena leyendo, con tope de 1 MiB y 2 s; pasado el tope, `cancel()`. Se aplica a errores generados por la librería y a respuestas `>= 400` de rutas propias bajo `/api/admin/*`; nunca a respuestas exitosas ni a un body ya leído o bloqueado (p. ej. `new Response(request.body)`). No cambia ninguna respuesta.

### Compatibilidad
- Los 6 sitios en v0.2.1 no necesitan cambios: sin `adminRoutes`/`siteAdminCsrf` las rutas admin son las de siempre y las propias solo verifican Origin; sin `overwrite` la respuesta del upload no incluye `replaced`; sin `variants` el listado no incluye `missingVariants`; sin `bindings` se pasa el `env` original (sin Proxy).

## v0.2.1 — 2026-11-30

### Seguridad
- Sin cambios.

### Cambios
- La raíz del repo reexpone el paquete (`main`/`exports` → `packages/cms-worker/src/index.ts`), así que se instala con `github:GammaStudioDevelop/cms-worker#v0.2.1`, sin `&path:`. Con pnpm 9 (el de Cloudflare Workers Builds) el selector `&path:` no instalaba el subpaquete y el build fallaba con `Could not resolve "@gammastudio/cms-worker"`.

### Compatibilidad
- Los sitios cambian la dependencia a `github:GammaStudioDevelop/cms-worker#v0.2.1`. Sin cambios de código ni de configuración.

## v0.2.0 — 2026-11-30

Se quita la optimización de imágenes del servidor (jSquash/WASM). Los paneles ya optimizan en el navegador (WebP, y AVIF para el Hero) y suben con `optimize=0`; en producción el Worker nunca llegó a optimizar por los límites de CPU, y el WASM era ~90 % del bundle.

### Seguridad
- Sin cambios en las garantías de los requisitos 3 y 4: detección por magic bytes (jpeg/png/webp/avif), extensión y `Content-Type` elegidos por el servidor, tamaño máximo (15 MiB por defecto), nunca se pisa una key, 415 para lo que no es imagen, `nosniff` + `CSP: default-src 'none'; sandbox` al servir.
- Ya no existen el límite de píxeles ni el rechazo de archivos no decodificables: solo protegían el decode WASM y solo corrían sin `optimize=0` (los paneles siempre lo mandan). Un archivo con cabecera de imagen válida se guarda tal cual; al servirse con `nosniff` y CSP `sandbox` no puede ejecutarse como HTML.

### Cambios
- `POST /api/admin/upload` guarda siempre el archivo validado tal cual. `optimize` y `avif` se aceptan y se ignoran; la respuesta mantiene la forma de v0.1 con `optimized: false`, `optimizeError: null`, `avifKey: null`, `avifUrl: null` (sin `width`/`height`). Ya no puede responder 500 `optimizer_unavailable`, 413 `too_many_pixels` ni 415 por imagen no decodificable.
- `removeBg` (Cloudflare Images, binding `IMAGES`) pide siempre salida WebP (antes PNG si se optimizaba después).
- Se quitan las dependencias `@jsquash/*`: el paquete no tiene dependencias de runtime. Bundle de ~6 MB a menos de 100 KiB.

### Compatibilidad
- Sin cambios en el contrato del panel: no hace falta tocar los sitios ni los paneles, solo subir el tag a `v0.2.0`.
- `images.maxPixels` e `images.avifForHero` quedan `@deprecated`: se aceptan, no se validan y no tienen efecto.
- Un panel que suba sin `optimize=0` esperando conversión en el servidor ahora recibe el archivo original (p. ej. `.jpg`); los paneles actuales ya optimizan en el navegador.

## v0.1.0 — 2026-11-28

Primera versión. Reemplaza el backend de los CMS sobre R2 (familias A, B y C) sin cambiar el contrato del panel (`/api/admin/*`) ni el de `/api/public/data`.

### Seguridad
- Login con Cloudflare Access: solo RS256, `kid` obligatorio, iss/aud/exp/nbf, varias audiencias. Las claves JWKS se descargan como mucho una vez cada 60 s ante un `kid` desconocido. Los Service Tokens se rechazan siempre. El bypass de dev funciona solo con `ACCESS_DEV_BYPASS='true'` y desde localhost. Sin `ACCESS_AUD`, el admin responde 500 JSON.
- CSRF: `Origin === url.origin` en POST/PUT/PATCH/DELETE del admin, y `Content-Type` JSON o multipart según el endpoint.
- Subidas: el formato se detecta por magic bytes (jpeg/png/webp/avif) y la extensión y el Content-Type los elige el servidor. Hay tamaño máximo (15 MiB) y límite de píxeles (40 MP). Nunca se pisa una key existente (escritura condicional), y un archivo que no se puede decodificar se rechaza.
- Servido de imágenes: solo bajo el prefijo configurado, nunca `data/`, `private/` ni `indexnow/`, con `nosniff` y `CSP: default-src 'none'; sandbox`.
- El deploy hook va como secret `DEPLOY_HOOK_URL`, o desde el panel en `private/settings.json` con https y un host permitido. La API nunca devuelve la URL.
- Redirección canónica sin open redirect: 301 para GET/HEAD y 308 para el resto; `workers.dev` se detecta con `endsWith`.
- El admin no manda `Access-Control-Allow-Origin`. En `/api/public/*` solo se manda con `publicCors` explícito.
- Los errores 500 no filtran `err.message`.
- `global_fetch_strictly_public` es un requisito documentado del `wrangler.jsonc` de cada sitio.

### Agregado
- `createCmsWorker(config)` con router propio y `validateConfig` al arrancar.
- Almacenamiento `r2-json`:
  - Control de concurrencia con CAS sobre el etag (`rev` opcional, 409 `conflict`) y reintento interno cuando no viene `rev`.
  - Backups `.prev.json` coherentes con la versión anterior real.
  - Colecciones configurables (`products`, `accessories`) y opción `stampDates`.
  - Política de IDs duplicados `duplicateIds` (por defecto `collapse-identical`).
- Limpieza de imágenes de productos eliminados, solo con hosts propios y solo si el guardado ganó.
- Optimización WebP/AVIF con jSquash y quitado de fondo opcional (`removeBackground`).
- Opciones de compatibilidad: `images.prefix` (`/images/` o `/media/`), `images.absoluteUrls`, `images.assetsFallback`, `serveDataFiles`, `storage.dataDefaults`, `internalFields`, `redirects.legacy` (exacto o `/*`), `redirects.sitemap`, `site.redirectHosts`, `protectAdminPages`.
- `config.routes` para rutas propias del sitio, que bajo `/api/admin/*` pasan por el login y el CSRF de la librería.
- Exporta `authenticate`, `checkCsrf`, `jsonOk`, `jsonError` y `withAdminHeaders`.
- Módulo `indexnow` (cron sobre el sitemap desplegado y archivo de clave).

### Pendiente
- Adaptador `d1`, `catalog-api` y `lifecycle` (ola de D1).
