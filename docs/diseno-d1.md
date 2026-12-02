# Diseño: storage D1 en la librería (ola 6, paso 3)

Estado: propuesta, sin implementar. Base: `main` = v0.3.0.
Objetivo: que el sitio D1 de referencia use `storage: { kind: 'd1' }` y las rutas internas
`/api/admin/data`, `/api/admin/save` y `/api/admin/deploy` en lugar de sus rutas propias, sin cambiar
lo que ve su panel y sin tocar el comportamiento de los sitios `r2-json`.

Restricción principal: los sitios `r2-json` en producción (v0.2.1) esperan el contrato actual de `/data`
y `/save` (rev global, 409 `{ code: 'conflict', currentRev }`). Todo lo que sigue es aditivo y depende
de `config.storage.kind`. El camino `r2-json` del router no cambia.

---

## 1. Estado actual del sitio D1

### 1.1 Esquema (migraciones 0001..0007, ya aplicadas en producción)

| Tabla | Columnas relevantes | Índices |
|---|---|---|
| `products` | `id TEXT PK`, `name`, `description`, `price INTEGER`, `original_price`, `discount`, `promo_tier ('high'\|'low')`, `in_stock`, `hidden`, `priority`, `attributes TEXT JSON`, `created_at`, `updated_at`, `published_at`, `expires_at`, `deleted_at NULL`, `deleted_reason ('manual'\|'expired')` (epoch ms) | `idx_products_feed (priority DESC, published_at DESC, id DESC) WHERE hidden=0 AND deleted_at IS NULL`; `idx_products_promo`; `idx_products_expires (expires_at) WHERE deleted_at IS NULL`; `idx_products_trash (deleted_at) WHERE deleted_at IS NOT NULL` |
| `product_images` | `(product_id, position) PK`, `url`, `r2_key NULL` (ON DELETE CASCADE) | `idx_product_images_r2 (r2_key) WHERE r2_key IS NOT NULL` |
| `categories` | `id`, `name UNIQUE NOCASE`, `parent_id`, `position`, `is_filter`, `in_menu` | `idx_categories_parent` |
| `product_categories` | `(product_id, category_id) PK`, `position` (CASCADE) | `idx_product_categories_category` |
| `products_fts` | FTS5 `product_id UNINDEXED, name, description, taxonomy` (`unicode61 remove_diacritics 2`, `prefix '2 3'`), mantenida a mano dentro del mismo `batch` | — |
| `site_settings` | `key PK`, `value TEXT JSON`, `updated_at` | — |

Claves de `site_settings`: `website`, `promotions`, `colors`, `reviews`, `lifecycle` (documento del sitio),
`_data_hash` y `_static_hash` (detección de cambios del documento), `deploy_status`
(`{ lastDeployAt, lastDeployStatus }`). Existe una clave vieja `deploy` (URL del hook de versiones
anteriores) que ya no se lee y no se debe volver a leer.

Volumen del D1 local (copia de desarrollo): 17 productos, 0 en papelera, 34 imágenes, 90 categorías,
documentos de `site_settings` de hasta ~1,5 KB. Producción tiene más filas, pero el mismo orden de magnitud
(decenas a cientos).

### 1.2 Versiones (concurrencia)

- No hay columna de versión. `_rev` de un producto = `stableHash(editable)`: FNV-1a de 32 bits, base36, sobre
  JSON con claves ordenadas, de los campos que edita el panel (`id, name, description, price, originalPrice,
  discount, promoTier, inStock, hidden, priority, images[{url,r2Key}], categories, attributes, publishedAt`).
  Excluye `expiresAt`, `deletedAt`, `deletedReason` (los maneja el servidor).
- `dataRev` = `stableHash(getSiteData())`, el documento del sitio reconstruido desde `site_settings` + árbol
  de categorías.
- El panel guarda en `localStorage` la "base" del borrador `{ products: { id: _rev }, dataRev }`. **Si cambia
  el algoritmo de hash, todas las bases guardadas dejan de coincidir** (ver riesgos).

### 1.3 Papelera, vencimientos, caché, deploy

- "Eliminar" = papelera (`deleted_at`, `deleted_reason='manual'`). El cron horario mueve vencidos
  (`expires_at <= now`, motivo `expired`) y purga a los 30 días: borra R2 (con variantes `-w600`/`-w1200`) y
  después D1 re-verificando que sigan en la papelera. Lunes además `PRAGMA optimize`.
- Al cambiar `lifecycle.expirationMonths`, todos los activos corren su vencimiento el mismo delta.
- Invalidación de caché: tras cualquier escritura se escribe una versión nueva en una clave de KV; las lecturas
  públicas usan la Cache API con la versión en la clave. Hay un memo en memoria de 5 s por isolate que la propia
  función de "bump" actualiza.
- Deploy: el hook sale **solo** del secret `DEPLOY_HOOK_URL`. Se dispara únicamente si cambió la parte
  "estática" del documento del sitio (todo menos `lifecycle`). Los productos se renderizan on-demand: guardar
  productos no redeploya. El resultado se persiste en `site_settings.deploy_status`.

### 1.4 Contrato que espera el panel

**GET `/api/admin/data`** → 200
```json
{ "success": true, "data": { ...documento del sitio... }, "dataRev": "<hash>",
  "products": { "products": [ { ...producto legacy..., "_rev": "<hash>" } ] }, "source": "d1" }
```
Productos activos (fuera de la papelera) ordenados por `created_at DESC, id DESC`. Cada producto legacy:
atributos aplanados + `id, name, price, originalPrice?, discount?, category[], description, images[] (urls),
stock, carousel, hidden, priority, publishedAt (ISO), expiresAt (ISO), deletedAt?, deletedReason?, _rev`.
El panel exige `success && data && products`.

**POST `/api/admin/save`** body:
```json
{ "data": {...}, "products": { "products": [...] } | [...],
  "knownProducts": { "<id>": "<_rev o ''>" }, "dataRev": "<hash o ''>", "force": false }
```
- `knownProducts` presente debe ser objeto no-array (si no, 400). Sin `knownProducts`/`dataRev`: modo
  clásico (la lista es la verdad completa; los faltantes van a la papelera).
- Plan por producto (base = `knownProducts[id]`, actual = rev guardado):
  - no está activo en el servidor y el panel lo conocía → no se reescribe (`trashedElsewhere`, `keepServer`);
  - incoming == actual, o base == actual → se aplica;
  - base == incoming (el panel no lo tocó) y cambió en el servidor → se conserva el del servidor (`keptServer`);
  - si no → conflicto `edited`;
  - activo en el servidor, no vino en la lista, base conocida y distinta de la actual → conflicto `deleted`.
  - Si el producto trae un vencimiento elegido a mano (`expiresAt` no nulo tras normalizar), nunca se considera
    "sin cambios".
- Plan del documento: `apply` (incoming == actual o base == actual), `skip` (incoming == base: no lo tocó y
  cambió en el servidor), `conflict`.
- **409** (sin `force`): `{ success:false, error, conflicts:[{ id, name, reason:'edited'|'deleted' }], dataConflict:boolean }`.
  El panel detecta el caso por `Array.isArray(json.conflicts)`, pide confirmación y reenvía con `force:true`.
  `force` salta el 409 pero respeta `keepServer` y `skip`.
- **200**:
```json
{ "success": true, "savedAt": "ISO", "siteChanged": false, "settingsChanged": false, "dataSkipped": false,
  "stats": { "created":0, "updated":0, "deleted":0, "unchanged":0, "preserved":0, "keptServer":0, "trashedElsewhere":0 },
  "revs": { "<id>": "<rev nuevo>" }, "dataRev": "<hash>",
  "hasDeployHook": false, "redeployTriggered": false, "redeployStatus": null }
```
  `stats`/`revs` son `null` si no vino `products`. `revs` solo incluye enviados que quedaron activos.
  El panel usa: `revs`, `dataSkipped`, `dataRev`, `stats.*`, `siteChanged`, `redeployTriggered`,
  `hasDeployHook`, `redeployStatus`. Hoy `hasDeployHook` vale `false` cuando `siteChanged` es false (el panel
  mira `siteChanged` primero, así que devolver el valor real no cambia nada).
- **400** validación: `{ error, details?: string[] }` (el panel muestra `error` y hasta 3 `details`). 413 si
  el body supera 5 MB; 415 sin `application/json`.

**GET `/api/admin/deploy`** → `{ success:true, configured, source:'env'|null, lastDeployAt, lastDeployStatus }`.
**POST `/api/admin/deploy`**: campos de hook en el body (`deployHookUrl`, `hookUrl`, `url`, `deploy_hook_url`) →
403 `panel_hook_disabled`; `{trigger:false}` → estado; si no, dispara: 400 `not_configured`, 502 `deploy_failed`,
o 200 `{ success, configured:true, redeployTriggered, redeployStatus, lastDeployAt, lastDeployStatus, message }`.
El panel manda `{trigger:true}` y lee `configured`, `code`, `lastDeployAt`, `lastDeployStatus`, `redeployStatus`,
`error`, `message`.

Otras rutas admin del sitio (no entran en este paso): `GET/POST/PUT/DELETE /products[/:id]` (el panel usa
GET+PUT para "volver a mostrar"), `GET /lifecycle`, `POST /products/:id/extend`, `POST /maintenance/run`.
Hoy llegan al sitio por `config.routes` con la identidad ya validada; eso sigue igual.

---

## 2. Brecha con la librería (v0.3.0)

| Tema | Librería hoy | Sitio D1 |
|---|---|---|
| Concurrencia | `rev` global (etags R2), todo o nada | rev por ítem + `dataRev`, plan con `keepServer`/`skip` |
| 409 | `{ code:'conflict', currentRev }` | `{ conflicts[], dataConflict }` |
| Request de save | `{ data, products, <extra>, rev, force }` | `{ data, products, knownProducts, dataRev, force }` |
| Respuesta de save | `{ savedAt, rev, deletedImages, deploy, hasDeployHook, redeployTriggered }` | `{ savedAt, siteChanged, settingsChanged, dataSkipped, stats, revs, dataRev, hasDeployHook, redeployTriggered, redeployStatus }` |
| Respuesta de data | `{ data, products, ..., source:'r2'\|'empty', rev }` | `{ data, dataRev, products, source:'d1' }` |
| Cuándo deploya | si hubo escritura | solo si cambió la parte estática del documento |
| Borrado | elimina del JSON y limpia imágenes huérfanas al guardar | papelera; las imágenes se borran en la purga |
| Validación | solo forma (`duplicate_id`) | normalización completa con `details[]` |
| Settings | `private/settings.json` en R2, `lastDeploy:{at,ok,status}` | `site_settings.deploy_status = {lastDeployAt,lastDeployStatus}` |
| Respuesta de deploy | `lastDeploy` | `lastDeployAt`, `lastDeployStatus`, `redeployStatus` |
| Caché | no existe | bump de versión en KV tras escribir |
| `SaveResult` | 3 variantes (ok, conflict, duplicate) | además conflicto detallado e inválido con detalles |
| `lazyStorage` | reenvía 6 métodos fijos | necesita reenviar los métodos nuevos |
| Config | `{ kind: 'd1' }` sin opciones | necesita mapeo del esquema, settings, invalidación |

Conclusión clave: **el esquema del sitio es de dominio** (categorías en árbol, promociones, atributos aplanados,
fechas de ciclo de vida con zona horaria local, mapeo legacy de `carousel`). Una tabla genérica de la librería
obligaría a migrar datos y reescribir la API pública y las páginas SSR del sitio. Por eso se propone:
**la librería es dueña del protocolo** (revs, plan, conflictos, batch, respuestas, deploy, settings, caché) y
**el sitio aporta un "mapper"** que traduce entre su esquema y el formato del panel. El esquema existente no se
toca y la librería no trae migraciones propias en esta ola.

---

## 3. Contrato propuesto

### 3.1 `storage/types.ts` (todo aditivo)

```ts
// LoadResult.source se amplía; r2-json nunca devuelve 'd1'.
source: 'r2' | 'empty' | 'd1';

/** Conflicto detallado por ítem (protocolo por ítem). */
export interface ItemConflict { id: string; name: string; reason: 'edited' | 'deleted' }

export interface ItemSyncStats {
  created: number; updated: number; deleted: number; unchanged: number;
  preserved: number; keptServer: number; trashedElsewhere: number;
}

export interface ItemLoadResult {
  data: SiteData;
  dataRev: string;
  /** Ítems en formato del panel, cada uno con el campo de rev (default `_rev`). */
  items: Record<string, unknown>[];
}

export interface ItemSaveInput {
  data?: SiteData;
  /** Lista cruda del panel (todavía sin normalizar). */
  items?: unknown[];
  /** id → rev que conocía el panel. Ausente = modo clásico (la lista es completa). */
  knownItems?: Map<string, string>;
  /** Solo si vino como string. */
  knownDataRev?: string;
  force?: boolean;
  /** Para normalizar URLs de imagen. */
  context: { imageOrigin: string; ownHosts: string[] };
}

export type ItemSaveResult =
  | {
      ok: true;
      written: boolean;
      /** El router dispara el hook solo si es true (en d1: cambió la parte estática del documento). */
      deployNeeded: boolean;
      siteChanged: boolean;
      settingsChanged: boolean;
      dataSkipped: boolean;
      stats: ItemSyncStats | null;
      revs: Record<string, string> | null;
      dataRev: string;
    }
  | { ok: false; conflict: true; conflicts: ItemConflict[]; dataConflict: boolean }
  | { ok: false; invalid: true; error: string; details?: string[] };

export interface CmsStorage {
  // ...los 6 métodos actuales, sin cambios...
  /** Protocolo por ítem (solo storages que lo soportan, p. ej. d1). */
  loadItems?(): Promise<ItemLoadResult>;
  saveItems?(input: ItemSaveInput): Promise<ItemSaveResult>;
}
```

`SaveResult`, `SaveInput` y `LoadResult` (salvo la unión de `source`) no cambian: `r2-json` queda idéntico.
Se exportan además como funciones puras: `stableHash(value)` (idéntico byte a byte al del sitio) y
`planItemSync(...)` / `planDataSync(...)` (ver 4.2), para que el sitio y los tests las reutilicen.

`lazyStorage` reenvía `loadItems`/`saveItems` (si el storage real no los tiene, lanza un error que el router
traduce a 500 genérico; no debería pasar porque la elección es por config).

### 3.2 Config (`config.ts`)

```ts
| {
    kind: 'd1';
    /** Mapeo del esquema del sitio. Obligatorio si data/save están activas. */
    items?: D1ItemMapper;
    data?: D1DataMapper;
    /** Tabla clave-valor JSON del sitio (default 'site_settings'): columnas key, value, updated_at. */
    settingsTable?: string;
    /** Clave del estado del último deploy (default 'deploy_status'). */
    deployStatusKey?: string;
    /** Campo de versión que se agrega a cada ítem (default '_rev'). */
    revField?: string;
    /** Tope del body de /save en bytes (default 5 MB) → 413. */
    maxBodyBytes?: number;
  }
```
Más una opción genérica, válida para cualquier storage pero usada por d1:
```ts
/** Se llama una vez tras cada escritura exitosa (save con cambios). Errores: se loguean, nunca 500. */
onWrite?: (env: CmsEnv, info: { kind: 'save'; siteChanged: boolean }) => Promise<void>;
```
`onWrite` es el gancho de invalidación de caché: el sitio pasa su propia función de "bump" (así conserva su memo
en memoria). Alternativa simple para sitios futuros: `cache: { kvVersionKey: string }` que escribe un valor
nuevo en la clave del binding KV de la librería. Se puede dejar para después; con el callback alcanza.

Validación (`validateConfig`), sin romper la config actual del sitio D1 (que pasa `{ kind:'d1' }` y desactiva
data/save/deploy con `adminRoutes`):
- `kind:'d1'` con `adminRoutes.data` o `adminRoutes.save` activas (no `false`) exige `items` y `data`.
- `settingsTable`/`deployStatusKey` deben cumplir `^[A-Za-z_][A-Za-z0-9_]{0,63}$` (se interpolan en SQL).
- `kind:'d1'` + `deploy.allowPanelHook` → error (hook solo por secret; además evita leer la clave vieja `deploy`).
- `kind:'d1'` + `serveDataFiles` → error.
- `onWrite` debe ser función.

### 3.3 Router

La forma de respuesta se elige por `config.storage.kind` (se conoce sin instanciar el storage, compatible con
`lazyStorage`), no por la presencia de métodos:

```ts
'/api/admin/data': handler: (_r,_e,_c,rc) => rc.config.storage.kind === 'd1' ? adminDataItems(rc) : adminData(rc)
'/api/admin/save': handler: (r,e,c,rc) => rc.config.storage.kind === 'd1' ? adminSaveItems(r,e,c,rc) : adminSave(r,e,c,rc)
```
`adminData` y `adminSave` (r2-json) no se tocan.

`adminDataItems` → `{ success:true, data, dataRev, [collection]: { [collection]: items }, source:'d1' }`.

`adminSaveItems`:
1. `content-length > maxBodyBytes` → 413 `payload_too_large` (antes de leer). JSON inválido → 400.
2. Forma: `data` objeto si viene; `products` objeto con array o array; `knownProducts` objeto no-array si viene;
   `dataRev` solo si es string; `force === true`. Vacío → 400 `bad_request`.
3. `storage.saveItems(...)`.
4. `invalid` → 400 `{ success:false, error, code:'validation_error', details }`.
5. `conflict` → 409 `{ success:false, error, code:'conflict', conflicts, dataConflict }` (`code` es aditivo; el
   panel mira `conflicts`). Nada escrito, sin `onWrite`, sin deploy.
6. ok: si `written` → `onWrite` (try/catch). Si `deployNeeded` y hay hook → `triggerDeploy`.
7. 200 `{ success:true, savedAt, siteChanged, settingsChanged, dataSkipped, stats, revs, dataRev,
   hasDeployHook, redeployTriggered, redeployStatus, deploy:{ triggered, error? }, deletedImages:[] }`.
   `hasDeployHook` es el valor real. `triggerDeploy` pasa a devolver también `status?` (aditivo, interno).

`/api/admin/deploy` con d1: mismo `handleDeploy`, más los campos legacy `lastDeployAt` y `lastDeployStatus`
(derivados de `settings.lastDeploy`) y `redeployStatus` en el POST. Se agregan solo con `kind:'d1'` para no
cambiar las respuestas `r2-json` que ya cubren los tests. Diferencias aceptables con el sitio: la librería
dispara solo con `trigger:true` (el panel siempre lo manda), tiene timeout de 10 s y `redirect:'manual'`
(mejoras). Un body con `hookUrl`/`url`/`deploy_hook_url` se ignora en vez de 403; si se quiere el 403 exacto,
agregar esos nombres a la lista que rechaza `handleDeploy` cuando `allowPanelHook` es false (aditivo, aplica a todos).

### 3.4 Settings con d1

`getSettings()`/`saveSettings()` del adaptador leen y escriben `settingsTable` por clave:
- `lastDeploy` ⇄ fila `deployStatusKey` con la forma existente `{ lastDeployAt, lastDeployStatus }`
  (`ok` = status 2xx; `status` numérico o `'network_error'` → `ok:false`). Así la fila actual sigue válida en
  ambas direcciones (rollback seguro).
- `deployHookUrl`: no se lee ni se escribe con d1.
- UPSERT con `ON CONFLICT(key) DO UPDATE` (nunca `INSERT OR REPLACE`).

---

## 4. Adaptador `storage/d1.ts`

### 4.1 Interfaz del mapper (la implementa el sitio)

```ts
export interface D1ItemMapper<Item = unknown, Stored = Item> {
  /** Nombre de la colección en el payload (p. ej. 'products'). */
  collection: string;
  id(x: Item | Stored): string;
  /** Nombre visible en los conflictos. */
  name(s: Stored): string;
  /** Valida y normaliza la lista del panel. Lanza CmsValidationError(message, details) si algo falla (incluye ids repetidos). */
  normalize(raw: unknown[], ctx: { imageOrigin: string; ownHosts: string[] }): Item[];
  /** Sin ids: activos (fuera de la papelera) en el orden del panel. Con ids: esos, estén donde estén. */
  load(db: D1Database, ids?: string[]): Promise<Stored[]>;
  isActive(s: Stored): boolean;
  /** Lo que entra en el rev (solo campos que edita el panel). */
  editable(x: Item | Stored): unknown;
  /** Ajusta el entrante contra el guardado (fechas). forceWrite = trae un override de un campo del servidor. */
  prepare(item: Item, stored: Stored | undefined, now: number): { item: Item; forceWrite: boolean };
  /** Formato del panel, sin rev (la librería agrega `revField`). */
  toPanel(s: Stored): Record<string, unknown>;
  upsertStatements(db: D1Database, items: Item[], now: number): Promise<D1PreparedStatement[]>;
  /** Papelera o borrado (decide el sitio). */
  removeStatements(db: D1Database, ids: string[], now: number): D1PreparedStatement[];
  cleanupStatements?(db: D1Database): D1PreparedStatement[];
  /** Keys de R2 en uso, incluidos los ítems en papelera. */
  referencedImageKeys(db: D1Database): Promise<Set<string>>;
  /** Vista para /api/public/data (opcional). */
  publicView?(s: Stored): Record<string, unknown>;
  /** Fase 2 (opcional): columna que cambia en cada escritura, para el guard atómico (4.4). */
  versionColumn?: { table: string; id: string; column: string };
}

export interface D1DataMapper {
  load(db: D1Database): Promise<SiteData>;
  /** Valida (CmsValidationError) y arma las sentencias. changed=false → statements vacío. */
  plan(db: D1Database, data: SiteData, now: number): Promise<{
    statements: D1PreparedStatement[]; changed: boolean; deployNeeded: boolean;
  }>;
}
```
En el sitio de referencia el mapper envuelve funciones que ya existen (normalización legacy, `toLegacyProduct`
sin `_rev`, sentencias de upsert/papelera/limpieza, `getSiteData`, y `syncSiteData` partido en "plan de
sentencias" + flags `changed`/`staticChanged`). No cambia el SQL.

### 4.2 Responsabilidades de la librería

- `stableHash`: copia exacta del algoritmo del sitio (FNV-1a 32 bits, claves ordenadas con `localeCompare`,
  base36), con vectores dorados en los tests generados desde la implementación del sitio.
- `rev(x) = stableHash(mapper.editable(x))`; `dataRev = stableHash(await data.load(db))`.
- `planItemSync(stored[], incoming[], knownItems, now)` y `planDataSync(...)`: función pura con exactamente las
  reglas de 1.4 (incluido `forceWrite` en lugar de `expiresAt !== null`).
- `saveItems`: lee activos + settings necesarios → plan → si hay conflictos y no `force`, devuelve conflicto →
  calcula `changed`, `removed` (solo los de `knownItems` en modo con base; todos en modo clásico), `stats` →
  arma **un solo `db.batch`** con: sentencias del documento (si no es `skip`) + `removeStatements` +
  `upsertStatements(changed)` + `cleanupStatements` → recarga los ids escritos para `revs` (solo activos) →
  `dataRev` nuevo. Hoy el sitio usa dos batches (documento y productos); unirlos hace atómico el guardado
  completo (mejora sin cambio visible). Sin sentencias, no escribe (`written:false`).
- `loadItems`: `Promise.all([data.load, items.load()])`, agrega `revField` a cada ítem.
- `load()`/`save()` del contrato clásico (para `routes` del sitio y scripts): `load()` devuelve
  `{ data, products:{[collection]: items}, extra:{}, rev: stableHash({dataRev, revs}), source:'d1' }`; `save()`
  compara ese rev global y, si coincide (o `force`), hace un `saveItems` en modo clásico. Prioridad baja: en la
  primera iteración puede lanzar `not supported`.
- `publicData()`: `data` + activos visibles vía `publicView` (o `toPanel` sin rev y sin campos de papelera).
- `referencedImageKeys()`: delega en el mapper. `removedImageKeys` siempre `[]` en d1 (las imágenes se borran
  en la purga, no al mandar a la papelera).

### 4.3 Límites de D1

El patrón del sitio (cada lote viaja como **un** parámetro JSON expandido con `json_each`, lotes de ~1,5 MB,
número constante de sentencias por lote) se mantiene dentro del mapper. La librería suma solo lecturas
(2-3 consultas) y, en fase 2, una sentencia de guard. Un test verifica el número de sentencias de un guardado
típico para no acercarse al tope de consultas por invocación del plan Free.

### 4.4 Concurrencia

- Igual que hoy: plan (lectura) y luego `batch` (transacción). Queda la ventana TOCTOU ya documentada entre
  ambos pasos; con un solo administrador real es aceptable y es el comportamiento actual.
- Fase 2 (opcional, detrás de `versionColumn`): guard dentro del mismo batch que aborta la transacción si alguna
  fila leída cambió (`updated_at` distinto, o ya no existe), p. ej. con una sentencia que solo falla cuando la
  condición se cumple. Si el batch falla por el guard → 409 con los conflictos recalculados. Requiere que todas
  las escrituras del sitio actualicen la columna (hoy el corrimiento masivo de vencimientos no la toca, pero ese
  campo está fuera del rev, así que no rompe el guard). Se valida primero en miniflare; si el truco no aborta de
  forma confiable, se descarta.

### 4.5 Migraciones

La librería **no** trae migraciones SQL en esta ola: usa el esquema existente a través del mapper. El único
nombre que toca directamente es la tabla de settings (configurable). Un mapper genérico con tabla propia
(`cms_items(collection, id, doc JSON, updated_at, deleted_at)`) queda como opción futura para sitios D1 nuevos,
cuando exista un segundo caso.

### 4.6 Pruebas en la librería

- `vitest-pool-workers` ya configura el binding `DB`. Agregar `readD1Migrations('test/fixtures/d1/migrations')`
  en `vitest.config.ts`, pasar las migraciones como binding de test y aplicarlas con `applyD1Migrations` en un
  setup por archivo (el almacenamiento está aislado por archivo de test).
- Fixture `test/fixtures/d1/`: esquema anonimizado derivado del sitio de referencia (productos, imágenes,
  categorías, FTS, settings) y un **mapper de referencia mínimo** escrito para los tests, con datos genéricos.
  No se copia código ni nombres del sitio.

---

## 5. `modules/lifecycle`

Recomendación: **queda en el sitio en esta ola.** Las rutas `lifecycle`, `products/:id/extend` y
`maintenance/run` y el cron siguen como hoy (por `config.routes`, ya autenticadas por la librería, y el
`scheduled` propio del Worker). `modules.lifecycle` sigue como stub apagado.

Motivos: todo depende de columnas de dominio (`published_at`, `expires_at`, `deleted_at`, meses con calendario
de SQLite, variantes de imagen); generalizarlo hoy significa otra superficie grande de mapper para un solo
sitio; y no bloquea el objetivo (data/save/deploy). Revisarlo cuando haya un segundo sitio con vencimientos.

Lo que sí conviene hacer (en el sitio, tarea aparte y chica):
- **Carrera de la purga**: hoy borra R2 antes de re-verificar en D1; si alguien restaura un producto durante la
  purga, pierde las fotos. Orden propuesto: (1) borrar en D1 con re-verificación y `RETURNING` de las keys
  exclusivas, (2) borrar en R2, (3) si R2 falla, guardar las keys pendientes en `site_settings` y reintentar en
  el próximo cron. D1 es la verdad; un huérfano en R2 es recuperable, una foto borrada no.
- Tras `extend`/`maintenance`, el sitio sigue llamando a su propio bump de caché (la misma función que se pasa a
  `onWrite`).

Diseño para cuando se extraiga (referencia): `modules.lifecycle: { mapper: D1LifecycleMapper, trashDays,
warningDays }` con rutas internas opt-in (`adminRoutes.lifecycle`, `extend`, `maintenance`), `runLifecycle`
llamado desde `scheduled` de la librería, y el orden seguro de purga de arriba.

## 6. `catalog-api`

Recomendación: **dejarlo en el sitio** (sin fecha). Quitar `modules.catalogApi` del plan de esta ola (o dejar el
stub con una nota).

- Costo de moverlo: reescribir sin Hono la paginación keyset, filtros por árbol de categorías (CTE recursivo),
  precio efectivo con promociones, FTS con prefijos, ETag por versión y la caché por versión; las páginas SSR del
  sitio comparten ese servicio, así que habría que exponerlo también como API de JS. Es casi todo código de
  dominio: terminaría siendo otro mapper grande.
- Beneficio hoy: ninguno visible (un solo sitio D1; la API funciona y tiene su propia caché).
- Revisar cuando aparezca un segundo catálogo D1; ahí se extrae lo común (cursor, caché por versión, ETag).

---

## 7. Plan de implementación en paralelo

Versión objetivo: v0.4.0 (minor, aditiva). Los sitios `r2-json` siguen fijados en su versión y no se
actualizan como parte de esta ola.

### Paso 0 (orquestador, ~1 h): congelar tipos
Commit solo con `types.ts` (3.1), los tipos de config (3.2) y las firmas de `D1ItemMapper`/`D1DataMapper`. A, B
y C arrancan desde ahí.

### A. Contrato + router + config (librería) — ~1 día
- `adminDataItems`, `adminSaveItems`, campos legacy de deploy con d1, `onWrite`, `triggerDeploy` con `status`,
  validación de config, reenvío en `lazyStorage`.
- Prueba contra un `saveItems/loadItems` **falso** (no espera a B).
- Tests nuevos (`contract/admin-d1.test.ts`, `unit/config-d1.test.ts`):
  1. GET data d1: forma exacta (`success, data, dataRev, products.products[]._rev, source:'d1'`), no-store, sin CORS.
  2. save ok: forma exacta del 200 (todas las claves de 1.4) con `deploy` y `deletedImages:[]`.
  3. 409: `code:'conflict'`, `conflicts[]`, `dataConflict`; sin `onWrite` ni hook.
  4. 400 `validation_error` con `details`; 400 `knownProducts` no objeto; 400 payload vacío; 400 JSON inválido.
  5. 413 por `content-length` mayor al tope.
  6. hook: no se dispara con `deployNeeded:false`; se dispara con true; hook caído → 200 `redeployTriggered:false`
     y `redeployStatus`; sin hook → `hasDeployHook:false`.
  7. `onWrite`: una vez con `written:true`; nunca con `written:false`; si lanza, igual 200.
  8. deploy d1: GET con `lastDeployAt/lastDeployStatus`; POST `trigger:true` los actualiza; `deployHookUrl` → 403.
  9. auth/CSRF iguales a r2 (401 sin sesión, 403 Origin, 415 Content-Type) en data/save d1.
  10. config: d1 sin mappers con data/save activas → error; con `adminRoutes {data,save,deploy:false}` → válida
      (la config actual del sitio D1); `allowPanelHook` + d1 → error; nombre de tabla inválido → error.
  11. `adminRoutes.save=false` con d1 sigue delegando en `routes` (compatibilidad con el montaje actual).
- Puerta: los 799 tests existentes pasan **sin modificar ningún archivo de test existente**; `tsc` limpio.

### B. Adaptador d1 (librería) — ~1,5-2 días
- `storage/d1.ts`, `stableHash`, `planItemSync`/`planDataSync`, settings en tabla, fixture de esquema + mapper de
  referencia + migraciones de test.
- Tests nuevos (`unit/d1-plan.test.ts`, `unit/d1-storage.test.ts`):
  1. `stableHash`: vectores dorados idénticos al sitio (objetos con claves desordenadas, unicode, números, null, arrays).
  2. `planItemSync`, una prueba por regla: aplicar, sin cambios, `keepServer`, `trashedElsewhere`, conflicto
     `edited`, conflicto `deleted`, `forceWrite`, base `''` (desconocida), modo clásico.
  3. `planDataSync`: apply / skip / conflict.
  4. save modo clásico: faltantes a papelera, `stats` correctos.
  5. save con base: `preserved` (ítem creado después del borrador no se toca).
  6. `force`: salta el conflicto pero respeta `keepServer` y `skip`.
  7. `revs` solo de enviados activos; `dataRev` coincide con un `loadItems` posterior.
  8. Atomicidad: una sentencia que falla a mitad del batch → nada persistido (documento ni ítems).
  9. Documento + ítems en un solo batch; guardado sin cambios → `written:false`, cero escrituras.
  10. Settings: lectura/escritura de `deploy_status` con la forma existente; fila ausente → `{}`; la clave vieja
      `deploy` se ignora.
  11. `referencedImageKeys` incluye ítems en papelera.
  12. Conteo de sentencias de un guardado típico (tope de consultas).
  13. (Fase 2) guard: cambio entre plan y batch → conflicto y nada escrito.
- Puerta: tests verdes en miniflare; `tsc`.

### C. Caracterización del sitio D1 (repo del sitio) — ~1 día, en paralelo con A y B
- Script que levanta `wrangler dev --local` con `--persist-to` sobre una **copia** del estado local, usa el bypass
  de dev en localhost y corre una secuencia fija: GET data; save sin cambios; editar 1; conflicto edited; force;
  conflicto deleted; keepServer; borrar → papelera; dataSkipped; dataConflict; cambio de `lifecycle` (sin
  deploy); cambio de texto (con deploy contra un hook falso local); GET/POST deploy; validación inválida.
- Normaliza campos variables (`savedAt`, fechas, `lastDeployAt`) y guarda las respuestas como "golden".
- Se graba **antes** de cualquier cambio del sitio. Puerta: el script corre dos veces seguidas con el mismo
  resultado.

### D. Migración del sitio a rutas internas — ~1 día (depende de A, B y C)
- Mapper del sitio (envolviendo las funciones existentes; `syncSiteData` partido en plan + flags), config
  `storage: { kind:'d1', items, data, settingsTable:'site_settings', deployStatusKey:'deploy_status' }`,
  `onWrite` = la función de bump del sitio, `deploy.userAgent` si se quiere conservar el actual.
- Quitar `adminRoutes { data, save, deploy: false }` y las rutas `/data`, `/save`, `/deploy` del sub-app admin del
  sitio. Quedan `products/*`, `lifecycle`, `extend`, `maintenance` vía `routes`.
- Puerta: el golden de C da igual (salvo diferencias aceptadas y listadas: `code` en 409/400, `deploy`,
  `deletedImages`, `hasDeployHook` real); `astro check`/typecheck; prueba manual del panel en local
  (cargar, editar, conflicto entre dos pestañas, papelera, deploy con hook falso).
- Sin migraciones de base. Deploy a producción: decisión y acción del usuario.

Orden: Paso 0 → (A ‖ B ‖ C) → integración A+B en la librería (tests de A contra el adaptador real con el
mapper de referencia) → D.

Tests existentes que protegen `r2-json` (no se tocan): `contract/admin-data`, `admin-save` (19),
`admin-deploy` (12), `public-data`, `router-extras`, `handler-mount`, `errors`, `unit/r2-json` (26),
`unit/deploy`, `security/req05-public-data`, `req06-deploy`, `req13-site-admin-routes`. Regla de revisión: el
diff de la ola no modifica ningún archivo de test existente.

---

## 8. Riesgos y plan de prueba de datos

| Riesgo | Mitigación |
|---|---|
| Hash distinto al del sitio → todas las bases de borradores en `localStorage` dejan de coincidir → conflictos o "conservados" espurios | `stableHash` copiado tal cual + vectores dorados generados con la implementación del sitio + golden de C con revs reales |
| FNV de 32 bits: una edición podría colisionar con la base y tratarse como "no tocada" (se descartaría) | Probabilidad ~2⁻³² por edición; se acepta por compatibilidad. Si se cambia en el futuro, rev con prefijo de versión (`v2:`) y aviso de una sola resincronización |
| Cambiar cuándo se deploya | `deployNeeded` lo decide el mapper (solo parte estática), test 6 de A y golden de C |
| Romper r2-json | Elección por `storage.kind`, handlers r2 intactos, tests existentes sin tocar |
| Fallo de KV tras escribir devolvía 500 con datos ya guardados | `onWrite` en try/catch: 200 y log (mejora) |
| Límite de consultas por invocación | Mapper conserva el patrón `json_each`; test de conteo |
| Memo de caché del sitio | `onWrite` llama la función del propio sitio, que actualiza su memo |
| Docs públicos | Este documento no nombra el sitio. Ojo: `docs/inventario/` y `docs/decisiones-contrato.md` ya lo nombran (revisar antes de publicar) |

**Datos de prueba**: D1 local del sitio (17 productos, 34 imágenes, 90 categorías). Siempre sobre una copia
(`--persist-to` a una carpeta temporal), nunca sobre el estado local original. Le faltan casos (papelera vacía,
pocos productos, ningún lote cerca de 1,5 MB): C los crea con la propia API sobre la copia.
Un export de producción solo haría falta para validar volumen real o datos raros que no se reproduzcan a mano;
`d1 export` no exporta tablas FTS (habría que regenerarlas) y el export sale de producción. **Queda como decisión
del usuario**; el plan no lo necesita.

**Rollback**: la migración del sitio es solo de código. Mismo esquema, misma fila `deploy_status`, mismos revs →
volver a la versión anterior del Worker restaura el comportamiento sin tocar datos, y los borradores abiertos en
el panel siguen siendo válidos en ambas direcciones. No hay migraciones destructivas ni nuevas.

**Compatibilidad de datos**: nada se reescribe al desplegar; la primera escritura usa las mismas sentencias que
hoy. La clave vieja `deploy` queda sin leer (se puede borrar a mano más adelante, decisión del usuario).

---

## 9. Preguntas abiertas

1. **Mapper en el sitio**: ¿de acuerdo con que la librería sea dueña del protocolo y el sitio aporte el mapeo de
   su esquema (sin tabla genérica ni migraciones de la librería)?
2. **Lifecycle y catalog-api**: ¿confirmás dejarlos en el sitio en esta ola (y arreglar ahí la carrera de la purga)?
3. **Guard atómico (fase 2)**: ¿lo incluimos en esta ola o se mantiene la ventana TOCTOU actual?
4. **Pequeñas diferencias visibles**: ¿se aceptan `code` en 409/400, `hasDeployHook` real, y que la librería ignore
   (en vez de responder 403) los nombres alternativos del hook (`hookUrl`, `url`, `deploy_hook_url`)? ¿O agregamos
   esos nombres al rechazo de `handleDeploy` para todos los storages?
5. **Export de producción**: ¿alcanza con la copia del D1 local, o querés validar contra un export de producción?

---

## 10. Contrato congelado (paso 0)

Estado: implementado en la rama `feat/d1-storage` (sin commitear). Tipos en `src/storage/types.ts`
(sección "Protocolo por ítem") y `src/config.ts` (`CmsD1StorageConfig`, `D1_STORAGE_DEFAULTS`,
`CmsWriteInfo`, `onWrite`). En el paso 0: los 799 tests previos a la ola + 24 de `unit/config-d1.test.ts`.
Tras las tareas A y B: 962 tests en 39 archivos (los 799 previos sin modificar); `tsc` limpio.

### 10.1 Diferencias con las secciones 3-4 (decisiones ya tomadas)

- **Guard atómico obligatorio** (decisión 3): `D1ItemMapper.versionColumn` deja de ser opcional y
  `D1DataMapper` suma `versionQuery: { sql, params? }` (una fila, columna `v`) porque el documento incluye
  tablas sin columna de versión (categorías). El rev (FNV en JS) no se puede recalcular en SQL: el guard compara
  tokens de versión, no `_rev`. La librería lee las versiones **antes** de `load` (una escritura en medio solo
  puede dar un conflicto de más) y las re-verifica dentro del mismo `db.batch`; si el guard aborta, replanifica
  una vez y, si vuelve a fallar, devuelve `{ ok:false, conflict:true, concurrent:true, conflicts, dataConflict }`.
  Probado en D1 local: una sentencia `SELECT CASE WHEN <cond> THEN 1 ELSE json('x') END` dentro del batch
  aborta y revierte todo el batch (B decide la técnica final y la cubre con su test 13).
- `ItemSaveResult` conflicto: campo opcional `concurrent`. `D1DataMapper.plan` devuelve además
  `settingsChanged?` (cambios no estáticos, p. ej. lifecycle).
- `CmsValidationError(message, details)` en `src/storage/errors.ts` (exportado desde `index.ts`).
- Validación de `{ kind:'d1' }` **sin ninguna opción**: sigue válida con data/save activas (compatibilidad
  v0.3.0; dos tests existentes la usan y esperan 500 en `/api/admin/data`). Las reglas: `items` y `data` van
  juntos; cualquier otra opción d1 sin mappers y con data o save activas => error; `settingsTable`,
  `deployStatusKey` y `versionColumn.*` con `^[A-Za-z_][A-Za-z0-9_]{0,63}$`; `revField` simple; `maxBodyBytes`
  entero > 0; opciones desconocidas => error; forma de los mappers (funciones obligatorias, `collection` simple
  y distinta de `data/settings/source/success/dataRev`); `allowPanelHook` (distinto de `false`) con d1 => error,
  también sin mappers; `serveDataFiles` con d1 => error; `onWrite` función (cualquier storage).
- POST `/api/admin/deploy` con d1: `deployHookUrl`, `hookUrl`, `url` o `deploy_hook_url` => 403
  `panel_hook_disabled` (solo con d1; r2-json sin cambio). `code` en 409/400 y `hasDeployHook` real: aceptados.
- `lazyStorage` ya reenvía `loadItems`/`saveItems` (siempre presentes; lanzan si el storage real no los
  tiene) y `createStorage` ya pasa mappers y defaults a `createD1Storage`.
- Fixtures en `test/fixtures/d1-reference/` (no `test/fixtures/d1/`).

### 10.2 Reparto de archivos

**Agente A (router/config/contrato HTTP):**
- `src/core/admin-d1.ts` (stubs `adminDataItems`, `adminSaveItems`).
- `src/core/router.ts` (despacho por `storage.kind`, marcado `TODO(A)`; `adminData`/`adminSave` r2 intactos).
- `src/core/deploy.ts` (`triggerDeploy` con `status`, campos legacy y 403 de nombres alternativos solo con d1).
- `src/index.ts` (exports nuevos, p. ej. `stableHash`/`planItemSync` al integrar).
- `src/config.ts`: solo la función `validateD1Storage` si hace falta un ajuste (los TIPOS están congelados).
- Tests nuevos: `test/contract/admin-d1.test.ts`; puede agregar casos al final de `test/unit/config-d1.test.ts`.

**Agente B (adaptador d1):**
- `src/storage/d1.ts` (`createD1Storage`; `D1StorageOptions` congelado).
- `src/storage/d1-plan.ts` (`stableHash`, `planItemSync`, `planDataSync`; firmas internas libres).
- `vitest.config.ts` (migraciones de test con `readD1Migrations('test/fixtures/d1-reference/migrations')`) y
  `env.d.ts` (tipo del binding de migraciones).
- Tests nuevos: `test/unit/d1-plan.test.ts`, `test/unit/d1-storage.test.ts` (y un setup propio si lo necesita).

**Nadie sin coordinar (A y B dependen de ellos):**
- `src/storage/types.ts`, `src/storage/errors.ts`, los tipos de `src/config.ts` (`CmsD1StorageConfig`,
  `D1_STORAGE_DEFAULTS`, `CmsWriteInfo`, `onWrite`).
- `test/fixtures/d1-reference/*` (esquema, mapper de referencia, datos de ejemplo). Si B necesita más columnas
  o casos, agrega una migración `0002_*.sql` o un archivo nuevo y avisa.
- `src/storage/r2-json.ts`, `src/core/images.ts`, `src/core/auth.ts`, `src/core/csrf.ts`, `src/core/headers.ts`.
- Ningún archivo de test existente (regla de la ola).

### 10.3 Notas de implementación (tareas A y B)

- Con `kind: 'd1'`, `save()` clásico de `CmsStorage` no está soportado (lanza): `SaveInput` no trae el contexto para normalizar URLs. `load()` sí, con rev global `stableHash({dataRev, revs})`. Las rutas usan `loadItems`/`saveItems`.
- `siteChanged` = cambió la parte estática (= `deployNeeded`); `settingsChanged` = cambió algo del documento. El panel usa `siteChanged` para el aviso de deploy.
- `onWrite` se llama solo si el batch escribió algo (`written`); el sitio de referencia hoy invalida la caché en todo save.
- Todo el save va en un `db.batch`: `upsertStatements` se arma antes de aplicar el documento. Si un mapper calcula algo de los ítems a partir del documento (p. ej. vencimientos según `lifecycle`), debe usar el documento entrante del mismo save, no el guardado.
- El guard cubre cualquier escritura concurrente en la tabla de ítems (incluido un cron): en el peor caso, `409` con `concurrent: true`.
- **`force` autoriza en bloque** (L4): con `force: true` se saltan todos los conflictos del plan a la vez (se
  respetan `keepServer`, `skip` y el guard). No hay confirmación por ítem; queda como mejora futura un
  `forceIds` que autorice solo los conflictos que el usuario confirmó.
- **`/api/public/data` con d1** (L5): sin `publicView`, publica los ítems activos cuyo `toPanel(s).hidden` no es
  `true` (el router además descarta los que traen `deletedAt`), y el documento del sitio **completo**. El mapper
  debe respetar esa convención (`hidden: true` en `toPanel` para lo que no se publica) o definir `publicView`.
  No poner datos privados en el documento del sitio: todo lo que devuelve `data.load` es público.
- **FNV-1a de 32 bits** (I3): una colisión accidental (~2^-32 por edición) haría que una edición se trate como
  "sin cambios" y se descarte. No es explotable: solo el administrador autenticado elige lo que envía y el
  resultado es perder su propia edición. Se acepta por compatibilidad con las bases guardadas del panel.
- **Modo clásico** (I4): sin `knownProducts`, la lista es la verdad completa y los ítems activos que faltan van a
  la papelera. El panel debe mandar **siempre** `knownProducts` (aunque sea `{}`) para que un borrador viejo
  no mande a la papelera ítems creados después.
- **Sentencias por batch**: los mappers deben generar una cantidad acotada de sentencias por guardado (lotes
  con `json_each`, número constante por lote), para no acercarse al tope de consultas por invocación. La
  librería además limita el body de `/save` a `maxBodyBytes`, el anidamiento del JSON a 64 niveles y la lista
  a 5000 ítems (400 `bad_request`; constantes `D1_SAVE_LIMITS`, no configurables en esta ola), y el body de
  POST `/deploy` con d1 a 16 KiB (413).
- **`revField`** no puede ser un campo del ítem o del panel (`id`, `name`, `hidden`, `price`, ...), una clave del
  body o la respuesta de `/save`, ni un nombre del prototipo (`__proto__`, `constructor`, ...).
