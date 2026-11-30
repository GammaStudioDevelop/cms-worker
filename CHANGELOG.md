# Changelog

Formato: cada versión lista **Seguridad** primero, para saber qué sitios hay que actualizar.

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
