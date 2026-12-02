import type { authenticate } from './core/auth';
import type { checkCsrf } from './core/csrf';
import type { jsonError, jsonOk, withAdminHeaders } from './core/headers';
import type { CmsStorage, D1DataMapper, D1ItemMapper } from './storage/types';

/** Formatos de imagen que reconoce la subida (por magic bytes). */
export type CmsImageFormat = 'jpeg' | 'png' | 'webp' | 'avif';

/**
 * Identidad ya validada por la librería (Cloudflare Access o bypass local). Solo personas: los
 * Service Tokens se rechazan siempre antes de llegar acá.
 */
export interface CmsIdentity {
  /** Email del JWT de Access (ausente con el bypass local). */
  email?: string;
  /** true si entró por ACCESS_DEV_BYPASS en localhost. */
  devBypass?: boolean;
}

/** Rutas admin internas que se pueden desactivar para que las atienda el sitio vía `routes`. */
export type CmsAdminRouteName = 'data' | 'save' | 'deploy' | 'images' | 'upload';

/** Utilidades de la libreria que recibe el handler `routes` del sitio. */
export interface CmsRouteHelpers {
  config: CmsConfig;
  storage: CmsStorage;
  authenticate: typeof authenticate;
  checkCsrf: typeof checkCsrf;
  jsonOk: typeof jsonOk;
  jsonError: typeof jsonError;
  withAdminHeaders: typeof withAdminHeaders;
  /**
   * Bajo /api/admin/*: la identidad que la librería ya validó (no hace falta revalidar).
   * En cualquier otra ruta: undefined.
   */
  identity?: CmsIdentity;
}

/** Handler de rutas propias del sitio. Devuelve null si no atiende la ruta. */
export type CmsRoutesHandler = (
  request: Request,
  env: CmsEnv,
  ctx: ExecutionContext,
  helpers: CmsRouteHelpers,
) => Promise<Response | null>;

/** Bindings y variables del Worker (siguen en wrangler.jsonc de cada sitio). */
export interface CmsEnv {
  BUCKET: R2Bucket;
  DB: D1Database;
  CACHE: KVNamespace;
  ACCESS_TEAM_DOMAIN?: string;
  /** Uno o varios AUD separados por coma. */
  ACCESS_AUD?: string;
  /** Solo 'true' exacto y en localhost. */
  ACCESS_DEV_BYPASS?: string;
  DEPLOY_HOOK_URL?: string;
  INDEXNOW_KEY?: string;
  [key: string]: unknown;
}

/**
 * Storage D1 (paso 0, contrato congelado). Sin opciones (`{ kind: 'd1' }`) se comporta como en v0.3.0:
 * las rutas que no tocan datos funcionan y data/save responden 500 (para sitios que desactivan
 * data/save/deploy con `adminRoutes` y los atienden en `routes`).
 */
export interface CmsD1StorageConfig {
  kind: 'd1';
  /** Mapeo de los ítems del sitio. Va junto con `data`. Obligatorio si se usa cualquier otra opción d1 y data/save están activas. */
  items?: D1ItemMapper<any, any>;
  /** Mapeo del documento del sitio. Va junto con `items`. */
  data?: D1DataMapper;
  /** Tabla clave-valor JSON del sitio (default 'site_settings'): columnas key, value, updated_at. Identificador SQL simple. */
  settingsTable?: string;
  /** Clave del estado del último deploy en `settingsTable` (default 'deploy_status'). */
  deployStatusKey?: string;
  /** Campo de versión que se agrega a cada ítem en /data (default '_rev'). */
  revField?: string;
  /** Tope del body de /save en bytes (default 5 MB) => 413 `payload_too_large`. */
  maxBodyBytes?: number;
}

/** Defaults de `CmsD1StorageConfig`. */
export const D1_STORAGE_DEFAULTS = {
  settingsTable: 'site_settings',
  deployStatusKey: 'deploy_status',
  revField: '_rev',
  maxBodyBytes: 5 * 1024 * 1024,
} as const;

/** Lo que recibe `onWrite`. */
export interface CmsWriteInfo {
  kind: 'save';
  /** Cambió el documento del sitio. */
  siteChanged: boolean;
}

export interface CmsConfig {
  site: {
    url: string;
    /** Host canónico; si se define, otros hosts se redirigen (301 GET/HEAD, 308 resto). */
    canonicalHost?: string;
    /** Redirigir *.workers.dev al host canónico (default true si hay canonicalHost). */
    workersDevRedirect?: boolean;
    /**
     * Que hosts se redirigen al canonico: 'www-and-workers-dev' (default, como los Workers actuales)
     * o 'all' (cualquier host distinto). Nunca localhost/127.0.0.1/[::1].
     */
    redirectHosts?: 'www-and-workers-dev' | 'all';
  };
  storage:
    | {
        kind: 'r2-json';
        /** Default ['products']; variante B: ['products','accessories']. */
        collections?: string[];
        /** Campos a quitar de /api/public/data (default []). */
        internalFields?: string[];
        /**
         * Sella createdAt/updatedAt por ítem de `products` al guardar (replica un stampProductDates de un sitio existente).
         * Default false; true en las variantes que lo usaban (IndexNow depende de ello).
         */
        stampDates?: boolean;
        /**
         * IDs repetidos dentro de una colección al guardar. Default 'collapse-identical':
         * copias idénticas se colapsan (queda la primera); con contenido distinto => error duplicate_id.
         * 'reject': cualquier repetido es error. 'allow': no se verifica.
         */
        duplicateIds?: 'allow' | 'collapse-identical' | 'reject';
        /** Claves que se inyectan en `data` (admin y public) solo si faltan (p. ej. accessoryFilters). */
        dataDefaults?: Record<string, unknown>;
      }
    | CmsD1StorageConfig;
  access: {
    /** Decisión del usuario: los Service Tokens siempre se rechazan en admin. */
    serviceTokens: 'reject';
  };
  images?: {
    /** Prefijo público y en R2: '/images/' (default) o '/media/'. */
    prefix?: '/images/' | '/media/';
    /** Servir también desde la raíz del bucket (solo extensiones de imagen, nunca data/). */
    rootFallback?: boolean;
    /** Si la imagen no esta en R2, hace fallthrough a env.ASSETS (default true). Nunca para data/, private/, indexnow/. */
    assetsFallback?: boolean;
    /** `url` absoluta (https://host/images/x.webp) en listado y upload (default true). */
    absoluteUrls?: boolean;
    /**
     * @deprecated Desde v0.2.0 sin efecto: el servidor ya no decodifica imágenes (se optimizan en el
     * panel). Se acepta para no romper configs existentes y la validación lo ignora.
     */
    maxPixels?: number;
    /**
     * @deprecated Desde v0.2.0 sin efecto: el AVIF del Hero lo genera el panel en el navegador.
     * Se acepta para no romper configs existentes y la validación lo ignora.
     */
    avifForHero?: boolean;
    /** Quitar el fondo con Cloudflare Images (binding `IMAGES`) cuando el panel manda `removeBg=1`. Salida WebP. */
    removeBackground?: boolean;
    /** Tamaño máximo de subida en bytes. */
    maxUploadBytes?: number;
    /**
     * Permite que una subida reemplace el objeto existente con el mismo nombre (default false: nunca se
     * pisa, se agrega un sufijo). Solo reemplaza si el nombre pedido ya es canónico (`[a-zA-Z0-9_-]`
     * más una extensión opcional) y su extensión coincide con el formato real; si no, se comporta como
     * sin overwrite. Nombres con `/`, `\`, `..` o caracteres de control => 400 `invalid_filename`.
     * La key queda siempre bajo el prefijo de imágenes. Ojo: las imágenes se sirven con caché
     * `immutable`; quien reemplaza debe tolerar copias viejas en caché (o versionar las URLs).
     */
    overwrite?: boolean;
    /**
     * Formatos aceptados en la subida (detectados por magic bytes). Default: los 4. Fuera de la lista
     * => 415 `format_not_allowed`. Si `removeBackground` está activo, su salida (WebP) también se valida.
     */
    uploadFormats?: CmsImageFormat[];
    /**
     * Variantes generadas por el panel junto a cada imagen (p. ej. `foo-w600.webp`). En
     * GET /api/admin/images se ocultan y cada original con extensión de origen recibe
     * `missingVariants: boolean`. Sin la opción, el listado no cambia.
     */
    variants?: {
      /** Sufijos antes de la extensión, p. ej. ['-w600', '-w1200']. Solo `[a-zA-Z0-9_-]`. */
      suffixes: string[];
      /** Extensión de las variantes (default 'webp'). */
      extension?: 'webp' | 'avif' | 'jpg' | 'png';
      /** Extensiones de los originales que deben tener variantes (default ['webp','jpg','jpeg','png']). */
      sourceExtensions?: string[];
      /**
       * La limpieza tras guardar borra también las variantes de un original borrado (default false).
       * Nunca si otro original con el mismo nombre base sigue referenciado o en R2. Ojo: un original
       * real cuyo nombre termina en un sufijo de variante (p. ej. `banner-w600.webp`) se trata como
       * variante de `banner.jpg`; activalo solo si el panel controla los nombres.
       */
      deleteWithOriginal?: boolean;
    };
  };
  /**
   * Nombres de los bindings del Worker cuando el sitio no usa los de la librería
   * (default `BUCKET`, `DB`, `CACHE`). Útil al montar la librería en un Worker existente.
   */
  bindings?: {
    /** R2 del CMS (default 'BUCKET'). */
    bucket?: string;
    /** D1 (default 'DB'). */
    db?: string;
    /** KV (default 'CACHE'). */
    kv?: string;
  };
  deploy?: {
    /** Permite guardar el hook desde el panel (private/settings.json). Default false. */
    allowPanelHook?: boolean;
    /** Hosts permitidos para el hook guardado desde el panel. Default ['api.cloudflare.com']. */
    allowedHosts?: string[];
    /** Default 'GammaStudio-CMS'. */
    userAgent?: string;
    /** Timeout del hook en ms (default 10000). */
    timeoutMs?: number;
  };
  redirects?: {
    legacy?: Record<string, string>;
    /** Redirige /sitemap.xml a /sitemap-index.xml. */
    sitemap?: boolean;
  };
  modules?: {
    indexnow?: boolean | { sitemapPath?: string };
    catalogApi?: boolean;
    lifecycle?: boolean;
  };
  /**
   * Sirve `/data/data.json` y `/data/products.json` desde R2 (familia A: el sitio los lee como estaticos).
   * Default false. Aplica internalFields; si no hay datos guardados cae a ASSETS.
   */
  serveDataFiles?: boolean;
  /**
   * Rutas propias del sitio (p. ej. /api/admin/invitados, /api/invitados/*). Se ejecuta tras redirects y
   * despues de las rutas de la libreria, antes del fallback a ASSETS. Bajo /api/admin/* la libreria ya
   * aplico auth y el chequeo de Origin (no el de Content-Type: lo valida el handler); la respuesta lleva
   * no-store y sin CORS. Si devuelve null, la ruta responde 404 JSON (en /api/*) o sigue a ASSETS.
   */
  routes?: CmsRoutesHandler;
  /**
   * Rutas admin internas activas (default: todas true). Una ruta en false deja de atenderla la
   * librería y pasa a `routes` como cualquier ruta propia bajo /api/admin/*: ya autenticada (401/403
   * igual que siempre), Origin verificado en métodos no seguros, no-store y sin CORS; si `routes`
   * devuelve null => 404 JSON. Útil al montar la librería en un sitio con su propia lógica de datos.
   */
  adminRoutes?: Partial<Record<CmsAdminRouteName, boolean>>;
  /**
   * CSRF de las rutas propias bajo /api/admin/* (incluidas las desactivadas con `adminRoutes`).
   * 'origin' (default, comportamiento de v0.2.x): solo Origin === origen del sitio en métodos no
   * seguros; el Content-Type lo valida el handler (p. ej. `h.checkCsrf(request, { expect: 'json' })`).
   * 'strict': además, un método no seguro con body exige `application/json` o `multipart/form-data`
   * (si no => 415 `unsupported_media_type`); sin body (DELETE, POST vacío) no se exige.
   */
  siteAdminCsrf?: 'origin' | 'strict';
  /** Las rutas no-API bajo /admin pasan por auth (403 si falla). Default false. */
  protectAdminPages?: boolean;
  /** CORS en /api/public/* solo si el sitio lo necesita. Nunca en admin. */
  publicCors?: { allowOrigins: string[] };
  /**
   * Se llama una vez tras cada escritura exitosa de /api/admin/save (hoy solo con storage d1).
   * Gancho de invalidación de caché del sitio. Si lanza: se loguea y la respuesta sigue siendo 200.
   */
  onWrite?: (env: CmsEnv, info: CmsWriteInfo) => Promise<void>;
}

export interface ResolvedConfig extends CmsConfig {}

export const ADMIN_ROUTE_NAMES: readonly CmsAdminRouteName[] = ['data', 'save', 'deploy', 'images', 'upload'];
const COLLECTION_NAME = /^[a-z][a-z0-9_-]{0,31}$/i;
const BINDING_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const IMAGE_FORMATS: readonly CmsImageFormat[] = ['jpeg', 'png', 'webp', 'avif'];
const VARIANT_SUFFIX = /^[a-zA-Z0-9_-]{1,32}$/;
const SOURCE_EXT = /^[a-z0-9]{2,5}$/;
const HOST = /^[a-z0-9.-]+(:\d+)?$/i;
/** Identificador SQL seguro (se interpola en SQL: nunca comillas, espacios ni puntos). */
export const SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const REV_FIELD = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
/**
 * Nombres que `revField` no puede usar: campos de los ítems del contrato del panel (diseño §1.4),
 * claves del body/respuesta de /save y nombres que tocan el prototipo.
 */
const RESERVED_REV_FIELDS: readonly string[] = [
  'id', 'name', 'price', 'originalPrice', 'discount', 'promoTier', 'category', 'categories', 'description',
  'images', 'stock', 'inStock', 'carousel', 'hidden', 'priority', 'attributes', 'publishedAt', 'expiresAt',
  'deletedAt', 'deletedReason', 'createdAt', 'updatedAt',
  'data', 'dataRev', 'force', 'rev', 'revs', 'success', 'source',
  '__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty',
];
const ITEM_MAPPER_FNS = [
  'id', 'name', 'normalize', 'load', 'isActive', 'editable', 'prepare', 'toPanel',
  'upsertStatements', 'removeStatements', 'referencedImageKeys',
] as const;
const ITEM_MAPPER_OPTIONAL_FNS = ['cleanupStatements', 'publicView'] as const;

/** Valida la config al arrancar (falla rapido con mensaje claro). Req. configuracion de arranque. */
export function validateConfig(config: CmsConfig): ResolvedConfig {
  const errors: string[] = [];
  const bad = (msg: string) => errors.push(msg);
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

  if (!isObj(config)) throw new Error('CmsConfig invalida: se esperaba un objeto.');

  if (!isObj(config.site) || typeof config.site.url !== 'string') bad('site.url es obligatorio');
  else {
    try {
      const u = new URL(config.site.url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') bad('site.url debe ser http(s)');
    } catch {
      bad('site.url no es una URL valida');
    }
    const ch = config.site.canonicalHost;
    if (ch !== undefined && (typeof ch !== 'string' || !HOST.test(ch))) {
      bad('site.canonicalHost debe ser un host sin esquema ni path (ej. "example.com")');
    }
  }

  if (!isObj(config.storage as unknown) || (config.storage.kind !== 'r2-json' && config.storage.kind !== 'd1')) {
    bad("storage.kind debe ser 'r2-json' o 'd1'");
  } else if (config.storage.kind === 'r2-json') {
    const st = config.storage;
    if (st.collections !== undefined) {
      if (!Array.isArray(st.collections) || !st.collections.every((c) => typeof c === 'string' && COLLECTION_NAME.test(c))) {
        bad('storage.collections debe ser un array de nombres simples (letras, numeros, - y _)');
      } else {
        if (!st.collections.includes('products')) bad("storage.collections debe incluir 'products'");
        if (new Set(st.collections).size !== st.collections.length) bad('storage.collections tiene nombres repetidos');
        if (st.collections.some((c) => c === 'data' || c === 'settings')) bad("storage.collections no puede usar 'data' ni 'settings'");
      }
    }
    if (st.internalFields !== undefined && (!Array.isArray(st.internalFields) || !st.internalFields.every((f) => typeof f === 'string' && f))) {
      bad('storage.internalFields debe ser un array de strings');
    }
    if (st.dataDefaults !== undefined && !isObj(st.dataDefaults)) bad('storage.dataDefaults debe ser un objeto');
    if (st.duplicateIds !== undefined && !['allow', 'collapse-identical', 'reject'].includes(st.duplicateIds)) {
      bad("storage.duplicateIds debe ser 'allow', 'collapse-identical' o 'reject'");
    }
  } else {
    validateD1Storage(config, config.storage, bad, isObj);
  }

  if (!isObj(config.access) || config.access.serviceTokens !== 'reject') bad("access.serviceTokens debe ser 'reject'");

  if (config.routes !== undefined && typeof config.routes !== 'function') bad('routes debe ser una funcion');
  if (config.protectAdminPages !== undefined && typeof config.protectAdminPages !== 'boolean') bad('protectAdminPages debe ser boolean');
  const ar = config.adminRoutes;
  if (ar !== undefined) {
    if (!isObj(ar)) bad('adminRoutes debe ser un objeto { data?, save?, deploy?, images?, upload? }');
    else
      for (const [k, v] of Object.entries(ar)) {
        if (!(ADMIN_ROUTE_NAMES as readonly string[]).includes(k)) bad(`adminRoutes.${k} no es una ruta conocida (${ADMIN_ROUTE_NAMES.join(', ')})`);
        else if (v !== undefined && typeof v !== 'boolean') bad(`adminRoutes.${k} debe ser boolean`);
      }
  }
  if (config.siteAdminCsrf !== undefined && config.siteAdminCsrf !== 'origin' && config.siteAdminCsrf !== 'strict') {
    bad("siteAdminCsrf debe ser 'origin' o 'strict'");
  }
  if (isObj(config.site) && config.site.redirectHosts !== undefined && !['www-and-workers-dev', 'all'].includes(config.site.redirectHosts)) {
    bad("site.redirectHosts debe ser 'www-and-workers-dev' o 'all'");
  }

  const img = config.images;
  if (img !== undefined) {
    if (img.prefix !== undefined && img.prefix !== '/images/' && img.prefix !== '/media/') bad("images.prefix debe ser '/images/' o '/media/'");
    for (const k of ['assetsFallback', 'absoluteUrls'] as const) {
      if (img[k] !== undefined && typeof img[k] !== 'boolean') bad(`images.${k} debe ser boolean`);
    }
    // images.maxPixels y images.avifForHero: deprecados (v0.2.0), sin efecto; no se validan.
    if (img.maxUploadBytes !== undefined && !(Number.isFinite(img.maxUploadBytes) && img.maxUploadBytes > 0)) {
      bad('images.maxUploadBytes debe ser un numero positivo');
    }
    if (img.overwrite !== undefined && typeof img.overwrite !== 'boolean') bad('images.overwrite debe ser boolean');
    if (img.uploadFormats !== undefined) {
      const f = img.uploadFormats;
      if (!Array.isArray(f) || f.length === 0 || !f.every((x) => IMAGE_FORMATS.includes(x))) {
        bad(`images.uploadFormats debe ser un array no vacío de: ${IMAGE_FORMATS.join(', ')}`);
      }
    }
    const v = img.variants;
    if (v !== undefined) {
      if (!isObj(v) || !Array.isArray(v.suffixes) || v.suffixes.length === 0 || !v.suffixes.every((x) => typeof x === 'string' && VARIANT_SUFFIX.test(x))) {
        bad('images.variants.suffixes debe ser un array no vacío de sufijos simples (letras, numeros, - y _)');
      } else {
        if (new Set(v.suffixes).size !== v.suffixes.length) bad('images.variants.suffixes tiene sufijos repetidos');
        if (v.extension !== undefined && !['webp', 'avif', 'jpg', 'png'].includes(v.extension)) {
          bad("images.variants.extension debe ser 'webp', 'avif', 'jpg' o 'png'");
        }
        if (v.deleteWithOriginal !== undefined && typeof v.deleteWithOriginal !== 'boolean') bad('images.variants.deleteWithOriginal debe ser boolean');
        if (v.sourceExtensions !== undefined && (!Array.isArray(v.sourceExtensions) || v.sourceExtensions.length === 0 || !v.sourceExtensions.every((x) => typeof x === 'string' && SOURCE_EXT.test(x)))) {
          bad('images.variants.sourceExtensions debe ser un array no vacío de extensiones en minúscula (sin punto)');
        }
      }
    }
  }

  const bnd = config.bindings;
  if (bnd !== undefined) {
    if (!isObj(bnd)) bad('bindings debe ser un objeto');
    else {
      for (const k of Object.keys(bnd)) if (!['bucket', 'db', 'kv'].includes(k)) bad(`bindings.${k} no es una opcion conocida (bucket, db, kv)`);
      for (const k of ['bucket', 'db', 'kv'] as const) {
        const name = bnd[k];
        if (name === undefined) continue;
        if (typeof name !== 'string' || !BINDING_NAME.test(name)) bad(`bindings.${k} debe ser un nombre de binding valido`);
        else if (name === 'ASSETS') bad(`bindings.${k} no puede ser 'ASSETS'`);
      }
      // Unicidad sobre los nombres efectivos (incluye defaults: { db: 'BUCKET' } también choca).
      const names = bindingNames(config);
      const used = [names.bucket, names.db, names.kv];
      if (new Set(used).size !== used.length) bad('bindings: dos opciones apuntan al mismo binding (contando los defaults BUCKET, DB, CACHE)');
    }
  }

  const dep = config.deploy;
  if (dep !== undefined) {
    if (dep.timeoutMs !== undefined && !(Number.isFinite(dep.timeoutMs) && dep.timeoutMs > 0)) bad('deploy.timeoutMs debe ser un numero positivo');
    if (dep.allowedHosts !== undefined && (!Array.isArray(dep.allowedHosts) || !dep.allowedHosts.every((h) => typeof h === 'string' && HOST.test(h)))) {
      bad('deploy.allowedHosts debe ser un array de hosts');
    }
    if (dep.userAgent !== undefined && (typeof dep.userAgent !== 'string' || !dep.userAgent)) bad('deploy.userAgent debe ser un string');
  }

  const legacy = config.redirects?.legacy;
  if (legacy !== undefined) {
    if (!isObj(legacy)) bad('redirects.legacy debe ser un objeto { origen: destino }');
    else
      for (const [from, to] of Object.entries(legacy)) {
        if (!from.startsWith('/')) bad(`redirects.legacy: la clave "${from}" debe empezar con "/"`);
        if (typeof to !== 'string' || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/' + String.fromCharCode(92))) {
          bad(`redirects.legacy: el destino de "${from}" debe ser un path relativo al sitio`);
        }
      }
  }

  const cors = config.publicCors;
  if (cors !== undefined) {
    if (!isObj(cors) || !Array.isArray(cors.allowOrigins)) bad('publicCors.allowOrigins debe ser un array');
    else
      for (const o of cors.allowOrigins) {
        let ok = false;
        try {
          ok = typeof o === 'string' && o !== '*' && new URL(o).origin === o;
        } catch {
          ok = false;
        }
        if (!ok) bad(`publicCors.allowOrigins: "${String(o)}" no es un origen valido (sin "*", sin path)`);
      }
  }

  if (config.onWrite !== undefined && typeof config.onWrite !== 'function') bad('onWrite debe ser una funcion');

  if ((config.modules?.catalogApi || config.modules?.lifecycle) && config.storage?.kind !== 'd1') {
    bad("modules.catalogApi y modules.lifecycle requieren storage.kind 'd1'");
  }

  if (errors.length) throw new Error(`CmsConfig invalida:\n- ${errors.join('\n- ')}`);
  return config;
}

/** Reglas de `storage: { kind: 'd1', ... }`. */
function validateD1Storage(
  config: CmsConfig,
  st: CmsD1StorageConfig,
  bad: (msg: string) => void,
  isObj: (v: unknown) => v is Record<string, unknown>,
): void {
  const known = ['kind', 'items', 'data', 'settingsTable', 'deployStatusKey', 'revField', 'maxBodyBytes'];
  for (const k of Object.keys(st)) if (!known.includes(k)) bad(`storage.${k} no es una opcion conocida de storage d1`);

  if (st.settingsTable !== undefined && (typeof st.settingsTable !== 'string' || !SQL_IDENT.test(st.settingsTable))) {
    bad('storage.settingsTable debe ser un identificador SQL simple (letras, numeros y _, sin empezar con numero)');
  }
  if (st.deployStatusKey !== undefined && (typeof st.deployStatusKey !== 'string' || !SQL_IDENT.test(st.deployStatusKey))) {
    bad('storage.deployStatusKey debe ser un nombre simple (letras, numeros y _, sin empezar con numero)');
  }
  if (st.revField !== undefined && (typeof st.revField !== 'string' || !REV_FIELD.test(st.revField))) {
    bad('storage.revField debe ser un nombre de campo simple');
  }
  if (typeof st.revField === 'string' && RESERVED_REV_FIELDS.includes(st.revField)) {
    bad(`storage.revField no puede ser '${st.revField}' (pisaría un campo del ítem o del panel)`);
  }
  if (st.maxBodyBytes !== undefined && !(Number.isInteger(st.maxBodyBytes) && st.maxBodyBytes > 0)) {
    bad('storage.maxBodyBytes debe ser un entero positivo');
  }

  // Mappers: van juntos. Sin ninguna opción d1 (`{ kind: 'd1' }`) se mantiene el modo de v0.3.0.
  const hasItems = st.items !== undefined;
  const hasData = st.data !== undefined;
  const hasOtherOptions = ['settingsTable', 'deployStatusKey', 'revField', 'maxBodyBytes'].some(
    (k) => (st as unknown as Record<string, unknown>)[k] !== undefined,
  );
  const dataOrSaveActive = config.adminRoutes?.data !== false || config.adminRoutes?.save !== false;
  if (hasItems !== hasData) bad('storage.items y storage.data van juntos (el mapper de ítems y el del documento)');
  else if (!hasItems && hasOtherOptions && dataOrSaveActive) {
    bad("storage d1 con /api/admin/data o /api/admin/save activas requiere storage.items y storage.data (o desactivarlas con adminRoutes)");
  }

  if (hasItems) {
    const m = st.items as unknown;
    if (!isObj(m)) bad('storage.items debe ser un objeto (D1ItemMapper)');
    else {
      if (typeof m.collection !== 'string' || !COLLECTION_NAME.test(m.collection)) bad('storage.items.collection debe ser un nombre simple');
      else if (['data', 'settings', 'source', 'success', 'dataRev'].includes(m.collection)) {
        bad(`storage.items.collection no puede ser '${m.collection}'`);
      }
      for (const f of ITEM_MAPPER_FNS) if (typeof m[f] !== 'function') bad(`storage.items.${f} debe ser una funcion`);
      for (const f of ITEM_MAPPER_OPTIONAL_FNS) if (m[f] !== undefined && typeof m[f] !== 'function') bad(`storage.items.${f} debe ser una funcion`);
      const vc = m.versionColumn;
      if (!isObj(vc)) bad('storage.items.versionColumn es obligatorio ({ table, id, column }) para el guard atomico');
      else
        for (const k of ['table', 'id', 'column'] as const) {
          if (typeof vc[k] !== 'string' || !SQL_IDENT.test(vc[k] as string)) bad(`storage.items.versionColumn.${k} debe ser un identificador SQL simple`);
        }
    }
  }
  if (hasData) {
    const d = st.data as unknown;
    if (!isObj(d)) bad('storage.data debe ser un objeto (D1DataMapper)');
    else {
      for (const f of ['load', 'plan'] as const) if (typeof d[f] !== 'function') bad(`storage.data.${f} debe ser una funcion`);
      const vq = d.versionQuery;
      if (!isObj(vq) || typeof vq.sql !== 'string' || !vq.sql.trim()) bad('storage.data.versionQuery.sql es obligatorio para el guard atomico');
      else if (vq.params !== undefined && !Array.isArray(vq.params)) bad('storage.data.versionQuery.params debe ser un array');
    }
  }

  if (config.deploy?.allowPanelHook !== undefined && config.deploy.allowPanelHook !== false) {
    bad('deploy.allowPanelHook no se permite con storage d1 (el hook sale solo del secret DEPLOY_HOOK_URL)');
  }
  if (config.serveDataFiles) bad('serveDataFiles no se permite con storage d1');
}

/** Nombres efectivos de los bindings (opción `bindings` o los defaults de la librería). */
export function bindingNames(config: CmsConfig): { bucket: string; db: string; kv: string } {
  return {
    bucket: config.bindings?.bucket ?? 'BUCKET',
    db: config.bindings?.db ?? 'DB',
    kv: config.bindings?.kv ?? 'CACHE',
  };
}
