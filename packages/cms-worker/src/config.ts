import type { authenticate } from './core/auth';
import type { checkCsrf } from './core/csrf';
import type { jsonError, jsonOk, withAdminHeaders } from './core/headers';
import type { CmsStorage } from './storage/types';

/** Utilidades de la libreria que recibe el handler `routes` del sitio. */
export interface CmsRouteHelpers {
  config: CmsConfig;
  storage: CmsStorage;
  authenticate: typeof authenticate;
  checkCsrf: typeof checkCsrf;
  jsonOk: typeof jsonOk;
  jsonError: typeof jsonError;
  withAdminHeaders: typeof withAdminHeaders;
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
    | { kind: 'd1' };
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
  /** Las rutas no-API bajo /admin pasan por auth (403 si falla). Default false. */
  protectAdminPages?: boolean;
  /** CORS en /api/public/* solo si el sitio lo necesita. Nunca en admin. */
  publicCors?: { allowOrigins: string[] };
}

export interface ResolvedConfig extends CmsConfig {}

const COLLECTION_NAME = /^[a-z][a-z0-9_-]{0,31}$/i;
const HOST = /^[a-z0-9.-]+(:\d+)?$/i;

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

  if (!isObj(config.storage) || (config.storage.kind !== 'r2-json' && config.storage.kind !== 'd1')) {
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
  }

  if (!isObj(config.access) || config.access.serviceTokens !== 'reject') bad("access.serviceTokens debe ser 'reject'");

  if (config.routes !== undefined && typeof config.routes !== 'function') bad('routes debe ser una funcion');
  if (config.protectAdminPages !== undefined && typeof config.protectAdminPages !== 'boolean') bad('protectAdminPages debe ser boolean');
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

  if ((config.modules?.catalogApi || config.modules?.lifecycle) && config.storage?.kind !== 'd1') {
    bad("modules.catalogApi y modules.lifecycle requieren storage.kind 'd1'");
  }

  if (errors.length) throw new Error(`CmsConfig invalida:\n- ${errors.join('\n- ')}`);
  return config;
}

/** Valida el entorno por request: sin ACCESS_AUD/ACCESS_TEAM_DOMAIN => error 500 de configuracion. */
export function validateEnv(env: CmsEnv, config: CmsConfig): { ok: true } | { ok: false; error: string } {
  if (!env.BUCKET && config.storage.kind === 'r2-json') return { ok: false, error: 'Falta el binding BUCKET.' };
  if (!env.DB && config.storage.kind === 'd1') return { ok: false, error: 'Falta el binding DB.' };
  return { ok: true };
}
