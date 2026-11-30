# Revisión de seguridad independiente: @gammastudio/cms-worker v0.1 (candidata)

Fecha: 2026-11-27. Alcance: `packages/cms-worker/src` (excluidos los stubs `modules/guest-list.ts`, `storage/d1.ts`, `modules/catalog-api.ts`, `modules/lifecycle.ts`, `modules/indexnow.ts`). Referencia: `PLAN-libreria-cms.md` §3-4, `docs/decisiones-contrato.md`, `README.md`.

Método: revisión de código fuente (perfil `standard` de la skill security-audit, acotada y en modo guía: sin artefactos de auditoría completa), más pruebas de concepto locales temporales en Miniflare (`test/_review/`, ya borradas). Sin requests a producción. No se modificó `src/` ni ningún test existente.

## Resumen

| Severidad | Cantidad |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 0 |
| Low | 4 |
| Info | 10 |

No encontré bypass de autenticación, CSRF, traversal en `/images/*`, filtrado de la URL del hook ni open redirect. Los hallazgos son de integridad de datos entre admins del mismo sitio, robustez (DoS autenticado) y endurecimiento. Además hay huecos de cobertura en algunos tests (sección final).

Verificado con PoC local:
- Variantes de path (`/api/admin%2fsave`, `/api//admin/save`, `/API/admin/save`, `/api/Admin/save`, `/api/admin/save/`, `/api/admin/./save`, `/api/admin/data%00`) sin JWT: siempre 404 o 401, nunca llegan a un handler y no escriben nada.
- `Origin: null` da 403. `Content-Type: Application/JSON; charset=utf-8` se acepta (correcto).
- L1, L2 y L4 reproducidos (detalles abajo).
- Después de un JPEG roto (mozjpeg hace `exit(1)`), el WASM sigue funcionando en el mismo isolate: no es un hallazgo.

## Requisitos 1-10 (sección 4 del plan)

| # | Requisito | Estado | Dónde se cumple | ¿El test lo prueba de verdad? |
|---|---|---|---|---|
| 1 | `/images/*` solo bajo el prefijo (o la raíz plana con extensión de imagen); nunca `data/`, `private/` ni `indexnow/` | Cumple | `core/images.ts:360-379` (prefijo fijo, `decodeURIComponent` con try/catch, `isSafeRelativeName` rechaza `..`, `.`, `\`, controles; extensión de imagen obligatoria; fallback solo sin `/`). Router: `core/router.ts:165` | Sí. `security/req01-images-prefix.test.ts` cubre `..` codificado y doble codificado, `/media/`, el fallback con y sin flag, y `data/leak.png` (extensión de imagen fuera del prefijo). Fallaría con una implementación rota. |
| 2 | CSRF: `Origin === url.origin` en métodos no seguros + Content-Type | Cumple | `core/csrf.ts:14-31`; se aplica en `core/router.ts:206-208` después de auth y del chequeo de método. Todas las rutas admin no seguras tienen `csrf` `json` o `multipart` (`router.ts:30-40`) | Mayormente. Unidad y e2e prueban Origin ajeno, sin Origin y `text/plain`. Faltan: `Origin: null`, `application/json; charset=…` (que no se rechace) y CSRF e2e en `POST /api/admin/deploy`. Los e2e usan el bypass de dev, así que no prueban el orden auth→CSRF con un JWT real. |
| 3 | Subidas: magic bytes, extensión y tipo del servidor, tamaño máximo, sin pisar keys, sin fallback crudo | Cumple con desviación (ver L2) | `core/images.ts:95-104` (magic), `112-124` (nombre), `150-195` (`onlyIf etagDoesNotMatch:'*'` + reintento con sufijo), `230-246` (413). **Desviación:** `images.ts:301-307` guarda el original sin decodificar si jSquash falla (está documentado en el código, pero contradice "no hay fallback que guarde el archivo crudo") | Parcial. El test `.html`→415 y el de "bytes no imagen"→415 son buenos. No hay test de un políglota (magic válido + contenido arbitrario): hoy pasa y se guarda. `subir dos veces` acepta 409 o 200, lo cual está bien. |
| 4 | `nosniff` + `CSP default-src 'none'; sandbox` al servir | Cumple | `core/images.ts:343-352`. El Content-Type sale de la extensión, nunca de la metadata | Sí. `security/req04-image-headers.test.ts` incluye un objeto con metadata `text/html`. |
| 5 | `/api/public/data` publica los ocultos; solo `internalFields` | Cumple | `storage/r2-json.ts:187-200, 292-304`; router `core/router.ts:220-226` (GET/HEAD; otro método da 405) | Sí. Con internalFields vacío no quita nada, quita solo lo configurado y mantiene `hidden`. (Nota: `public/visibility.ts` no se usa, ver I9.) |
| 6 | Deploy hook: secret preferido; desde el panel solo con https + host permitido, en storage privado; GET solo `configured` | Cumple | `core/deploy.ts:201-213` (https, sin credenciales, hostname exacto), `221-229` (el hook guardado se revalida al leer), `241-251` (GET sin URL), `326-332` (`redirect:'manual'`; un 3xx cuenta como fallo), `343-347` (no incluye `err.message`). Settings en `private/settings.json` (`r2-json.ts:62`) | Mayormente. El test de seguridad cubre el host, el esquema, `@` y que GET no devuelve la URL. `redirect:'manual'` y el no filtrado solo se cubren en `unit/deploy.test.ts:41-158`. No hay test de que un hook inválido ya guardado (p. ej. escrito a mano en R2) se ignore. El secret no se valida (decisión, ver I1). |
| 7 | Redirección canónica sin open redirect | Cumple | `core/redirects.ts:56-75` (`new URL(origin)` + `pathname`/`search` asignados aparte), legacy `78-89` con chequeo `t.origin === url.origin`, `config.ts:162-172` | Sí. `//evil`, `/\evil`, `///evil`, 308 para métodos no seguros, `workers.dev` con `endsWith`. |
| 8 | JWKS: como mucho una descarga forzada cada 60 s con un `kid` desconocido | Cumple | `core/auth.ts:132-204` (cooldown por `lastAttempt`, deduplicación `inflight`, TTL 1 h). Además: `alg` exacto RS256, `crit` rechazado, `kid` obligatorio, `jwk.alg`/`use`, iss/aud/exp/nbf, Service Tokens y usuarios sin email dan 403 | Sí para el cooldown (dos kids desconocidos seguidos = 1 descarga; pasado el cooldown, la rotación funciona). El caso "HS256" no se prueba (solo `alg:none`), aunque el código compara exacto. Faltan: token sin `exp`, la cookie `CF_Authorization` como fuente y un usuario sin email. |
| 9 | Sin ACAO `*` en admin; en público solo si el sitio lo necesita | Cumple | `core/headers.ts:18-31` (borra todas las `access-control-*` y pone `no-store`), `router.ts:149, 184`; público `headers.ts:37-48` (allowlist exacta y sin credenciales); `config.ts:174-187` rechaza `*` | Sí, incluso en 401/403/404/405/500 y en el preflight. |
| 10 | `global_fetch_strictly_public` documentado | Cumple | `README.md:23-30`; también en `test/wrangler.jsonc` | Sí, en la medida posible: el test verifica la sección del README. No es verificable en runtime. |

## Hallazgos

### L1. Un 409 por `rev` desactualizado puede dejar escritos los slots anteriores (escritura parcial)
- **Severidad:** low. **Módulo:** deploy/r2-json/config.
- **Dónde:** `storage/r2-json.ts:255-280` (el chequeo de `knownRev` se hace slot por slot, línea 259, dentro del bucle que ya hizo `put` del slot anterior, línea 268).
- **Escenario (reproducido):** el admin A carga (`rev = eData.eProducts`). El admin B guarda `products`. A guarda `{data, products, rev}`: `data.json` pasa el chequeo y se escribe (y se pisa `data.prev.json`), `products` falla y la respuesta es 409 `conflict`. A ve "recargá", pero `data.json` ya cambió. Si el sitio tiene hook, el deploy no se dispara (`written` se ignora en el 409), así que el sitio publicado queda desfasado respecto de R2. Hoy ningún panel manda `rev` (contrato 2), así que el impacto es para clientes futuros.
- **Recomendación:** validar primero todos los etags contra `known` (lectura de todos los slots) y recién después escribir. Para las carreras restantes entre el chequeo y el `put`, documentar que el CAS es por archivo o compensar restaurando desde `cur.raw` los slots ya escritos si un slot posterior da conflicto. Agregar un test de regresión con dos slots.

### L2. Fallback que guarda el archivo crudo cuando jSquash falla (políglotas)
- **Severidad:** low. **Módulo:** images/optimize.
- **Dónde:** `core/images.ts:301-307` (y `95-104`: los magic bytes solo miran la cabecera).
- **Escenario (reproducido):** subida de `FF D8 FF E0` + `<html><script>…</script></html>` con `optimize` por defecto. mozjpeg falla y se guarda `images/poly.jpg` con el HTML adentro (`optimized:false`). Se sirve como `image/jpeg` con `nosniff` y `CSP sandbox`, así que en un navegador actual no ejecuta. El riesgo residual aparece si el archivo se copia a otro origen sin esas cabeceras (build estático, CDN externo) o si lo procesan herramientas que hacen sniffing. Contradice la letra del req. 3 ("no hay fallback que guarde el archivo crudo"). Con `optimize=0` el comportamiento es igual por contrato (subida de `.avif`).
- **Recomendación:** si el decode falla con `optimize` activo, responder 415/422 en vez de guardar el original (el panel ya tiene el reintento con `optimize=0`). O, como mínimo, validar la estructura básica del contenedor (p. ej. un EOI `FF D9` en JPEG, o el chunk `IEND` en PNG). Agregar un test con un políglota.

### L3. Sin límite de píxeles antes del decode WASM (bomba de descompresión)
- **Severidad:** low (requiere un admin autenticado). **Módulo:** images/optimize.
- **Dónde:** `core/optimize.ts:78-82`, `core/images/jsquash.ts:153-168`. Solo se limita el tamaño en bytes (`images.ts:230-246`, 15 MB por defecto).
- **Escenario:** un PNG/WebP de unos cientos de KB que declara 20000×20000 hace que el decoder reserve unos 1.6 GB RGBA. Se excede el límite de 128 MB del isolate, Workers corta el isolate y fallan también las requests públicas concurrentes en ese isolate. No lo ejecuté (por los límites de recursos del host); la conclusión sale del código: no hay lectura de dimensiones previa.
- **Recomendación:** parsear ancho y alto de la cabecera (IHDR de PNG, SOFn de JPEG, VP8/VP8L/VP8X de WebP, ispe de AVIF) antes de decodificar y rechazar por encima de N megapíxeles (p. ej. 40 MP) con 413/422. Opcional: un tope superior en `validateConfig` para `images.maxUploadBytes`.

### L4. `imageKeyFromString` acepta cualquier host y puede borrar una imagen local con el mismo nombre
- **Severidad:** low. **Módulo:** deploy/r2-json/config (el borrado lo ejecuta images).
- **Dónde:** `storage/r2-json.ts:121-143` (líneas 126-128: cualquier `https?://` sirve). En cambio, `core/images.ts:471-485` (`imageUrlToKey`) sí exige hosts propios, pero no se usa en la limpieza.
- **Escenario (reproducido):** un producto con `images: ['https://cdn.otro.example/images/shared.webp']` se elimina y el save borra `images/shared.webp` del bucket propio (`deletedImages: ["images/shared.webp"]`). El borrado solo ocurre si ningún otro string del JSON la referencia, pero una imagen usada fuera del JSON (hardcodeada en el sitio, o restaurable desde `.prev.json`) se pierde. Hay que tener en cuenta que `Cache-Control: immutable` hace que el problema no se note enseguida.
- **Recomendación:** en `imageKeyFromString`, aceptar URLs absolutas solo si el host es `site.url`/`canonicalHost` (pasar los hosts a `createR2JsonStorage`), o reutilizar `imageUrlToKey`. Agregar un test.

### I1. El secret `DEPLOY_HOOK_URL` no se valida (https ni host)
- **Módulo:** deploy/r2-json/config. `core/deploy.ts:222-223`. Por decisión del usuario el secret es confiable, pero un secret mal cargado con `http://` mandaría el token del hook en claro. Recomendación: exigir `https:` también al secret (sin exigir el host) y loguear un warning sin la URL.

### I2. Huecos de `validateConfig`
- **Módulo:** deploy/r2-json/config. `config.ts:431, 489` aceptan `host:puerto` en `deploy.allowedHosts`, pero `deploy.ts:211-212` compara solo `hostname`: un host con puerto nunca coincide (falla cerrado). `images.maxUploadBytes` no tiene tope superior (`config.ts:481`). `site.url` acepta `http:` (`config.ts:445`). `validateEnv` (`config.ts:531`) no se usa. Recomendación: rechazar puertos en `allowedHosts`, poner un tope razonable a `maxUploadBytes` y eliminar o usar `validateEnv`.

### I3. `saveSettings` es read-modify-write sin CAS
- **Módulo:** deploy/r2-json/config. `storage/r2-json.ts:314-324`. Un `lastDeploy` concurrente (`deploy.ts:350`) puede reescribir un `deployHookUrl` recién borrado desde el panel (lost update: el hook revocado reaparece). La ventana es de milisegundos y solo aplica con `allowPanelHook`. Recomendación: `onlyIf etagMatches` con reintento, como en `save`.

### I4. Carrera en la limpieza de imágenes (TOCTOU)
- **Módulo:** router/index. `core/router.ts:372-379` + `core/images.ts:519-522`. Entre `referencedImageKeys()` y `BUCKET.delete`, otro save (de otro admin o de otra pestaña con last-write-wins) puede volver a referenciar la imagen, que se borra igual. Recomendación: aceptarlo y documentarlo, o diferir el borrado (marcar y purgar en un cron revalidando).

### I5. El bypass de dev depende de `request.url` y es inalcanzable con `canonicalHost`
- **Módulo:** auth + router/index. `core/auth.ts:84-93`, `core/router.ts:144-145`. Con `canonicalHost` configurado, `http://localhost:8787/api/admin/*` se redirige (301) antes de llegar a auth (reproducido), así que el bypass no sirve en dev y empuja a quitar `canonicalHost` localmente. Además, si `ACCESS_DEV_BYPASS='true'` se filtrara a producción, una llamada por service binding con `http://localhost/...` pasaría sin auth. Recomendación: documentar que no hay que definir `ACCESS_DEV_BYPASS` en los vars desplegados (que vaya solo en `.dev.vars`) y considerar saltear la redirección canónica cuando aplica el bypass.

### I6. Body JSON sin límite de tamaño ni de profundidad en el admin
- **Módulo:** router/index. `core/router.ts:327-328`, `core/deploy.ts:255-256`. `request.json()` acepta hasta el límite de la plataforma. `stableStringify`/`collectStrings` (`r2-json.ts:81-92, 145-149`) son recursivos: un JSON muy anidado puede dar `RangeError` después de escribir (500 con datos ya guardados) o romper `/api/public/data`. Solo afecta al admin autenticado. Recomendación: rechazar `content-length` mayor a N MB (p. ej. 5 MB) con 413 antes de parsear.

### I7. `/api/public/data` hace 2-3 lecturas de R2 por request anónima, sin caché
- **Módulo:** router/index. `core/router.ts:220-225` (`cache-control: no-cache`), `r2-json.ts:292-304`. Es una amplificación de costo para un actor anónimo (operaciones Clase B). Recomendación: Cache API con TTL corto o `s-maxage`, invalidando en save.

### I8. JWKS vencido + refresh fallido = 500 en vez de usar las claves viejas en el primer intento
- **Módulo:** auth. `core/auth.ts:187-197`. Si vence el TTL y la descarga falla, esa request da 500; dentro de los 60 s siguientes sí se usan las claves viejas. Solo afecta la disponibilidad. Recomendación: capturar el fallo de `downloadKeys` cuando hay `cached` y seguir con las claves viejas.

### I9. Código muerto relacionado con req. 5
- **Módulo:** csrf/headers/redirects/visibility. `core/router.ts:5` importa `applyInternalFields`, que no se usa. `r2-json.ts:187-200` tiene su propia `stripInternal`. Dos implementaciones del mismo control tienden a divergir (p. ej. al hacer d1). Recomendación: una sola función compartida.

### I10. Se sirven SVG legados
- **Módulo:** images/optimize. `core/images.ts:36`. `image/svg+xml` está mitigado por `CSP default-src 'none'; sandbox` + `nosniff` (los scripts no corren ni en navegación directa). Recomendación: mantener la CSP como invariante con test (ya existe para PNG; agregar uno para `.svg`).

## Huecos de tests (no son vulnerabilidades)
- Req. 2: agregar `Origin: null`, `application/json; charset=utf-8` aceptado y CSRF e2e en `POST /api/admin/deploy` con un JWT real (no con el bypass).
- Req. 3: test de políglota (ver L2) y de un PNG con dimensiones enormes (ver L3).
- Req. 6: test de que un `deployHookUrl` inválido escrito directamente en `private/settings.json` no se usa, y de que la respuesta de `save` no contiene la URL.
- Req. 8: `alg: HS256` real, token sin `exp`, la cookie `CF_Authorization` como fuente, usuario sin email → 403.
- r2-json: un test de conflicto con dos slots (L1) y de una URL de otro host (L4).

## Dueños por módulo
- **auth:** I5 (parte), I8.
- **images/optimize:** L2, L3, I10.
- **csrf/headers/redirects/visibility:** I9.
- **deploy/r2-json/config:** L1, L4, I1, I2, I3.
- **router/index:** I4, I5 (orden redirect/bypass), I6, I7.
