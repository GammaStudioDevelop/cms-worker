# Decisiones de contrato (cierre ola 0, 2026-11-27)

Resuelven las dudas surgidas del inventario interno de los sitios. Son la referencia para los tests de contrato y de seguridad (ola 1) y para la implementación (ola 2). Si un inventario contradice este archivo, gana este archivo.

## Contrato del panel (no puede romperse)
1. **Errores siempre JSON** `{ success: false, error: string, code?: string }` en todas las rutas `/api/*`, incluidos 400, 401, 403, 404, 405, 413, 415, 500. Las respuestas OK conservan `success: true` y los campos actuales.
2. **`rev` opcional.** Ningún panel manda `rev`/`force` ni maneja 409. `GET /api/admin/data` puede agregar `rev`; `POST /api/admin/save` sin `rev` = last-write-wins (como hoy) con backup `.prev.json`; con `rev` desactualizado y sin `force` → 409 `{success:false, code:'conflict'}`.
3. **Colecciones configurables:** `collections: ['products']` (default) o `['products','accessories']` (variante B). La variante B además lee/manda `migrated`. `data` y cada colección son opacos para la librería (no se asume esquema de producto; el campo mayorista (`wholesaleId`) de un sitio pasa tal cual).
4. **`source`:** se conserva en data/public data (`'r2'` / `'empty'`), por archivo si hace falta; algún sitio lo usa.
5. **Upload:** `multipart/form-data` con `file`, `filename`, `avif`, `optimize`. Debe aceptar `.avif` con `optimize=0`. Devuelve `url` y `name` reales (si el servidor renombra o cambia extensión, devuelve el nombre final).
6. **Deploy:** `GET /api/admin/deploy` → `{ success: true, configured: boolean, lastDeploy?... }`, **nunca** la URL. `POST /api/admin/deploy` con `{trigger:true}` dispara el hook configurado. Guardar el hook desde el panel (`deployHookUrl` en el body) solo si el sitio activa `deploy.allowPanelHook`; va a `private/settings.json`, exige https + host permitido. Default: secret `DEPLOY_HOOK_URL`.
7. **Save + hook:** si `save` dispara el hook, lo hace con timeout (10 s) y nunca falla el save por el hook: responde 200 con `deploy: { triggered: boolean, error?: string }`.
8. **Prefijo de imágenes configurable:** `/images/` (A, B) o `/media/` (C). El requisito 1 se prueba sobre el prefijo configurado.

9. **Campos legacy de deploy:** el panel lee `hasDeployHook` (GET deploy) y `redeployTriggered` (save). Se devuelven además de `configured` y `deploy:{triggered}`.
10. **Sellado de fechas (familia A):** las variantes con sellado (A y un sitio hermano) sellan `createdAt`/`updatedAt` por producto en save (`stampProductDates`); IndexNow depende de eso. Se conserva como opción `storage.stampDates` (default `false`; `true` en esas variantes; otra variante a revisar). Requiere test de contrato (agregar en ola 2).

## Correcciones tras la ola 3 (compatibilidad + seguridad, 2026-11-27)
Ver `docs/revision-v0.1.md`.
- **C1** `/api/public/data` y `/api/admin/data`: documento inexistente → `null` (no `{}`), como hoy. Lo leen los builds de varios sitios.
- **C2** `<imagePrefix>*`: si el objeto no está en R2 y el sitio tiene `env.ASSETS`, fallthrough a ASSETS (un sitio sirve `public/images/ig`). Opción `images.assetsFallback` (default `true`). Nunca para keys bajo data/, private/, indexnow/.
- **C3** Exportar desde `index.ts` `authenticate`, `checkCsrf`, `jsonOk`, `jsonError`, `withAdminHeaders` para handlers propios del sitio (p. ej. una lista de invitados si queda local).
- **C5** Canónica: opción `site.redirectHosts: 'www-and-workers-dev' | 'all'` (default `'www-and-workers-dev'`, como los Workers actuales). Nunca redirigir localhost/127.0.0.1/[::1] (reemplaza un `LOCAL_DEV` propio de un sitio).
- **C6** `url` de imágenes (listado y upload) en el mismo formato que hoy (absoluta, según el inventario). Opción `images.absoluteUrls` (default `true`); keys codificadas.
- **C7** `storage.dataDefaults?: Record<string, unknown>`: claves que se inyectan en `data` si faltan (p. ej. `accessoryFilters` en la variante B).
- **C9** El `.avif` hermano conserva el mismo nombre base que el `.webp` final.
- **Legacy redirects:** match exacto por defecto; por prefijo solo si la clave termina en `/*` (p. ej. `/admin` → `/admin/cms`).
- **`protectAdminPages`** (default `false`; un sitio lo usa en `true`): rutas no-API bajo `/admin` pasan por auth; si falla → 403.
- **Hook guardado** en `data/settings.json`: no se lee (ubicación filtrable). Se migra a secret en ola 4/5 (paso del usuario).
- **L1** save multi-archivo: verificar los etags de TODOS los archivos contra `knownRev` antes de escribir cualquiera.
- **L2** si jSquash no puede decodificar → 415 (no se guarda el crudo). Solo se guarda el original si se pudo decodificar y falla el encode.
- **L3** límite de píxeles antes del decode (leer dimensiones del header; default 40 MP) → 413.
- **L4** `imageKeyFromString` solo acepta URLs relativas o del propio sitio (`site.url`, canonicalHost, hosts propios configurados).

## Comportamientos que se corrigen (cambian respecto de algún sitio)
- Método no soportado en ruta conocida → **405** JSON (no 404, no "cualquier método" en `/api/public/data`, que pasa a GET/HEAD).
- JSON inválido o `null` en save → **400** (no 500).
- 500 nunca filtra `err.message`; mensaje genérico + log.
- `decodeURIComponent` de keys de imagen con try/catch → 400 si está mal formado. Las keys se codifican en `url` del listado y se decodifican al servir (comportamiento de un sitio existente).
- `GET /api/admin/images` lista solo bajo el prefijo de imágenes (y la raíz con extensión de imagen si el sitio usa fallback); nunca `data/`, `private/`, `indexnow/`.
- Limpieza de imágenes por comparación exacta de keys (no substring sobre el JSON).
- `save`, `upload`, `deploy` y todo `/api/admin/*` con `Cache-Control: no-store`.
- Sin CORS en `/api/admin/*` (ni `*` ni `x-admin-token`). OPTIONS en admin → 405 o 204 sin ACAO.
- Redirección canónica: 301 para GET/HEAD, **308** para el resto. Host `workers.dev` con `endsWith`. Destino con `new URL(canonicalOrigin)` + pathname/search asignados aparte.
- `/images/*`: `Cache-Control` immutable solo es seguro porque nunca se pisa una key (req. 3).
- `ACCESS_DEV_BYPASS` solo con valor exacto `'true'` **y** hostname localhost/127.0.0.1/[::1]. Falta `ACCESS_AUD`/`ACCESS_TEAM_DOMAIN` sin bypass → 500 JSON de configuración.
- `User-Agent` del deploy hook configurable (default `GammaStudio-CMS`).
- CSRF: `Origin === url.origin` en POST/PUT/PATCH/DELETE de `/api/admin/*` (sin Origin → 403). `Content-Type: application/json` solo en endpoints JSON; `upload` exige `multipart/form-data`.
- Service Tokens en admin: siempre rechazados (decisión del usuario).

## Tests
- Comparar status, forma del JSON y `code`; no el texto literal del mensaje (salvo donde el panel lo muestra tal cual).
- Rate limiters (`ratelimits`) se simulan con un fake determinista en los tests.

## Abiertos (no bloquean ola 1; se preguntan al usuario al migrar cada sitio)
- Sitio con IndexNow ausente: ¿falta IndexNow y `/sitemap.xml` → `/sitemap-index.xml` a propósito? (opciones apagadas por defecto).
- Sitio mayorista: el plan propone `wholesaleId` como `internalFields`, pero el build lo lee de los datos públicos. No configurarlo sin confirmar.
- Variante C (ola 5): lista de invitados a la librería o no; PIN en claro; `cupo` por debajo de anotados; `clientKey` con IPv4 mapeada.
- Sitio D1 (ola 6): no existe `/api/public/data` en D1; no tiene tests (hay que escribir tests de caracterización); carrera en la purga (R2 se borra antes de re-verificar en D1); `/save` no restaura de la papelera; TOCTOU en `planProductSync`; rev = FNV 32 bits.
