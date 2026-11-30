import type { CmsConfig, CmsEnv } from '../config';
import { handleCatalogApi } from '../modules/catalog-api';
import { serveIndexNowKey } from '../modules/indexnow';
import { applyInternalFields } from '../public/visibility';
import type { CmsStorage, ProductsDoc, SaveInput, SiteData } from '../storage/types';
import { authenticate } from './auth';
import { checkCsrf } from './csrf';
import { handleDeploy, triggerDeploy } from './deploy';
import { adminOptionsResponse, jsonError, jsonOk, withAdminHeaders, withPublicCors } from './headers';
import { deleteUnreferencedImages, handleUpload, imagePrefix, listImages, serveImage } from './images';
import { resolveRedirect } from './redirects';

export interface RouterContext {
  config: CmsConfig;
  storage: CmsStorage;
}

type Csrf = 'json' | 'multipart' | 'none';
type Handler = (request: Request, env: CmsEnv, ctx: ExecutionContext, router: RouterContext) => Promise<Response>;

interface AdminRoute {
  methods: readonly string[];
  csrf: Csrf;
  handler: Handler;
}

const GET_ONLY = ['GET', 'HEAD'] as const;

const ADMIN_ROUTES: Record<string, AdminRoute> = {
  '/api/admin/data': { methods: GET_ONLY, csrf: 'none', handler: (_r, _e, _c, rc) => adminData(rc) },
  '/api/admin/save': { methods: ['POST'], csrf: 'json', handler: adminSave },
  '/api/admin/deploy': {
    methods: ['GET', 'HEAD', 'POST'],
    csrf: 'json',
    handler: (r, e, _c, rc) => handleDeploy(r, e, rc.config, rc.storage),
  },
  '/api/admin/images': { methods: GET_ONLY, csrf: 'none', handler: (r, e, _c, rc) => listImages(r, e, rc.config) },
  '/api/admin/upload': { methods: ['POST'], csrf: 'multipart', handler: (r, e, _c, rc) => handleUpload(r, e, rc.config) },
};

function methodNotAllowed(allowed: readonly string[]): Response {
  const res = jsonError(405, 'Método no permitido', 'method_not_allowed');
  res.headers.set('allow', allowed.join(', '));
  return res;
}

function internalError(err: unknown): Response {
  // Nunca se filtra err.message al cliente.
  console.error('cms-worker: error no controlado', err);
  return jsonError(500, 'Error interno del servidor', 'internal_error');
}

/**
 * Despacho minimo propio (sin Hono): redirects, /api/admin/* (auth + CSRF + no-store), /api/public/*
 * (GET/HEAD), imagenes, /data/*.json opcional. Metodo no soportado => 405 JSON; 500 nunca filtra
 * err.message. Devuelve null si la ruta no es del CMS (el sitio decide, p. ej. assets).
 */
export async function route(
  request: Request,
  env: CmsEnv,
  ctx: ExecutionContext,
  router: RouterContext,
): Promise<Response | null> {
  const { config } = router;
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const isApi = path.startsWith('/api/');

  try {
    // 1. Redirects (antes que todo, incluido admin).
    const redirect = resolveRedirect(request, config, { sitemapRedirect: config.redirects?.sitemap });
    if (redirect) return redirect;

    // 2. Admin.
    if (path === '/api/admin' || path.startsWith('/api/admin/')) {
      return withAdminHeaders(await routeAdmin(request, env, ctx, router, path, method));
    }

    // Paginas de admin (no API): auth antes de llegar a ASSETS.
    if (config.protectAdminPages && (path === '/admin' || path.startsWith('/admin/') || path.startsWith('/admin.'))) {
      const auth = await authenticate(request, env, config);
      if (!auth.ok) {
        return new Response('<!doctype html><meta charset="utf-8"><title>Acceso denegado</title><h1>403 Acceso denegado</h1>', {
          status: 403,
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      const res = await fallthroughToAssets(request, env);
      return res ? withAdminHeaders(res) : null;
    }

    // 3. Public.
    if (path.startsWith('/api/public/')) {
      const res = await routePublic(request, env, ctx, router, path, method);
      return withPublicCors(request, res, config.publicCors);
    }

    // 4. Imagenes.
    if (path.startsWith(imagePrefix(config).path)) {
      const res = (await serveImage(request, env, config)) as Response | null;
      const missing = res === null || res.status === 404;
      if (missing && canFallbackToAssets(path, env, config)) return null;
      return res ?? jsonError(404, 'Imagen no encontrada', 'not_found');
    }

    // 5. /data/*.json (opcional).
    if (config.serveDataFiles && (path === '/data/data.json' || path === '/data/products.json')) {
      const res = await serveDataFile(request, router, path);
      if (res) return res;
    }

    // IndexNow key.
    if (config.modules?.indexnow && /^\/[A-Za-z0-9-]+\.txt$/.test(path) && (method === 'GET' || method === 'HEAD')) {
      const res = await serveIndexNowKey(request, env, config);
      if (res) return res;
    }

    // Rutas propias del sitio.
    const custom = await runSiteRoutes(request, env, ctx, router);
    if (custom) return custom;

    // Cualquier otra /api/* es JSON.
    if (isApi) return jsonError(404, 'Ruta no encontrada', 'not_found');
    return null;
  } catch (err) {
    const res = internalError(err);
    if (path.startsWith('/api/admin')) return withAdminHeaders(res);
    return res;
  }
}

const PRIVATE_PREFIXES = ['data', 'private', 'indexnow'];

/** C2: fallthrough a ASSETS para imagenes ausentes; nunca para keys bajo data/, private/, indexnow/. */
function canFallbackToAssets(path: string, env: CmsEnv, config: CmsConfig): boolean {
  if (config.images?.assetsFallback === false) return false;
  const assets = env.ASSETS as { fetch?: unknown } | undefined;
  if (!assets || typeof assets.fetch !== 'function') return false;
  let name: string;
  try {
    name = decodeURIComponent(path.slice(imagePrefix(config).path.length));
  } catch {
    return false;
  }
  const segments = name.split(/[/\\]/).map((x) => x.toLowerCase());
  if (segments.some((x) => x === '..' || x === '.')) return false;
  return !PRIVATE_PREFIXES.includes(segments[0] ?? '');
}

async function fallthroughToAssets(request: Request, env: CmsEnv): Promise<Response | null> {
  const assets = env.ASSETS as { fetch(request: Request): Promise<Response> } | undefined;
  return assets && typeof assets.fetch === 'function' ? assets.fetch(request) : null;
}

/** C7: inyecta solo las claves de dataDefaults que faltan en `data`. */
function withDataDefaults(config: CmsConfig, data: SiteData | null): SiteData | null {
  const defaults = config.storage.kind === 'r2-json' ? config.storage.dataDefaults : undefined;
  if (!defaults || !isObj(data)) return data;
  const out: SiteData = { ...data };
  for (const [k, v] of Object.entries(defaults)) if (!(k in out)) out[k] = v;
  return out;
}

async function routeAdmin(
  request: Request,
  env: CmsEnv,
  ctx: ExecutionContext,
  router: RouterContext,
  path: string,
  method: string,
): Promise<Response> {
  if (method === 'OPTIONS') return adminOptionsResponse();

  const auth = await authenticate(request, env, router.config);
  if (!auth.ok) return jsonError(auth.status, auth.error, auth.code);

  const entry = Object.prototype.hasOwnProperty.call(ADMIN_ROUTES, path) ? ADMIN_ROUTES[path] : undefined;
  if (!entry) {
    // Ruta propia del sitio: ya autenticada; Origin verificado en metodos no seguros.
    if (router.config.routes) {
      const csrf = checkCsrf(request, { expect: 'none' });
      if (csrf) return csrf;
      const custom = await runSiteRoutes(request, env, ctx, router);
      if (custom) return custom;
    }
    return jsonError(404, 'Ruta no encontrada', 'not_found');
  }
  if (!entry.methods.includes(method)) return methodNotAllowed(entry.methods);

  // /api/admin/deploy: GET no exige CSRF (checkCsrf ya ignora metodos seguros).
  const csrf = checkCsrf(request, { expect: entry.csrf });
  if (csrf) return csrf;

  return entry.handler(request, env, ctx, router);
}

async function runSiteRoutes(
  request: Request,
  env: CmsEnv,
  ctx: ExecutionContext,
  { config, storage }: RouterContext,
): Promise<Response | null> {
  if (!config.routes) return null;
  return config.routes(request, env, ctx, { config, storage, authenticate, checkCsrf, jsonOk, jsonError, withAdminHeaders });
}

async function routePublic(
  request: Request,
  env: CmsEnv,
  ctx: ExecutionContext,
  router: RouterContext,
  path: string,
  method: string,
): Promise<Response> {
  if (path === '/api/public/data') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(GET_ONLY);
    const view = await publicView(router);
    const body = JSON.stringify({ success: true, ...view });
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' };
    return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
  }
  if (router.config.modules?.catalogApi) {
    const res = await handleCatalogApi(request, env);
    if (res) return res;
  }
  const custom = await runSiteRoutes(request, env, ctx, router);
  if (custom) return custom;
  return jsonError(404, 'Ruta no encontrada', 'not_found');
}

// ---------------------------------------------------------------- data

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function extraNames(config: CmsConfig): string[] {
  return config.storage.kind === 'r2-json' ? (config.storage.collections ?? ['products']).filter((c) => c !== 'products') : [];
}

/**
 * Variante B: si la coleccion `accessories` esta configurada pero no existe y `products.products` trae
 * accesorios legacy, se separan en la respuesta (migrated:true; el panel avisa y guarda).
 */
function migrateLegacyAccessories(
  products: ProductsDoc | null,
  extra: Record<string, ProductsDoc | null>,
  names: string[],
): { products: ProductsDoc | null; extra: Record<string, ProductsDoc | null>; migrated: boolean } {
  if (!names.includes('accessories') || extra.accessories || !products || !Array.isArray(products.products)) {
    return { products, extra, migrated: false };
  }
  const isLegacy = (p: unknown): boolean => {
    if (!isObj(p)) return false;
    if (typeof p.type === 'string') return p.type === 'Accesorio';
    return typeof p.category === 'string' && p.category.includes('Accesorios & Repuestos');
  };
  const legacy = products.products.filter(isLegacy);
  if (legacy.length === 0) return { products, extra, migrated: false };
  const toAccessory = (p: Record<string, unknown>) => ({
    id: p.id,
    name: p.name,
    brand: p.brand,
    category: 'Accesorios',
    price: Number(p.price) > 0 ? Number(p.price) : 0,
    stock: p.stock !== false,
    hidden: Boolean(p.hidden),
    fitment: 'Consultar',
    compatibleModels: [],
    installation: false,
    description: p.description,
    images: Array.isArray(p.images) ? p.images.filter((i) => typeof i === 'string') : [],
  });
  return {
    products: { ...products, products: products.products.filter((p) => !isLegacy(p)) },
    extra: { ...extra, accessories: { accessories: legacy.map((p) => toAccessory(p as Record<string, unknown>)) } },
    migrated: true,
  };
}

async function adminData({ config, storage }: RouterContext): Promise<Response> {
  const loaded = await storage.load();
  const names = extraNames(config);
  const m = migrateLegacyAccessories(loaded.products, loaded.extra, names);
  return jsonOk({
    data: withDataDefaults(config, loaded.data),
    products: m.products,
    ...m.extra,
    ...(names.includes('accessories') ? { migrated: m.migrated } : {}),
    source: loaded.source,
    rev: loaded.rev,
  });
}

async function publicView({ config, storage }: RouterContext) {
  const pub = await storage.publicData();
  const names = extraNames(config);
  const m = migrateLegacyAccessories(pub.products, pub.extra, names);
  const extra = m.extra as Record<string, ProductsDoc>;
  return {
    // C1: documento inexistente => null (no {}).
    data: withDataDefaults(config, (pub.data ?? null) as SiteData | null),
    products: m.products,
    ...extra,
    ...(names.includes('accessories') ? { migrated: m.migrated } : {}),
    source: pub.source,
  };
}

async function serveDataFile(request: Request, { storage }: RouterContext, path: string): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const pub = await storage.publicData();
  if (pub.source !== 'r2') return null;
  const doc: SiteData | ProductsDoc | null = path === '/data/data.json' ? pub.data : pub.products;
  if (!doc) return null;
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(doc), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache, no-store, must-revalidate' },
  });
}

// ---------------------------------------------------------------- save

async function adminSave(request: Request, env: CmsEnv, _ctx: ExecutionContext, router: RouterContext): Promise<Response> {
  const { config, storage } = router;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'JSON inválido', 'bad_request');
  }
  if (!isObj(body)) return jsonError(400, 'Payload vacío o inválido', 'bad_request');

  const input: SaveInput = {};
  if (body.data !== undefined && body.data !== null) {
    if (!isObj(body.data)) return jsonError(400, '`data` debe ser un objeto', 'bad_request');
    input.data = body.data;
  }
  if (body.products !== undefined && body.products !== null) {
    if (!isObj(body.products)) return jsonError(400, '`products` debe ser un objeto', 'bad_request');
    input.products = body.products;
  }
  const extra: Record<string, ProductsDoc> = {};
  for (const name of extraNames(config)) {
    const doc = body[name];
    if (doc === undefined || doc === null) continue;
    if (!isObj(doc)) return jsonError(400, `\`${name}\` debe ser un objeto`, 'bad_request');
    extra[name] = doc;
  }
  if (Object.keys(extra).length) input.extra = extra;
  if (!input.data && !input.products && !input.extra) return jsonError(400, 'Payload vacío o inválido', 'bad_request');

  if (body.rev !== undefined && body.rev !== null) {
    if (typeof body.rev !== 'string') return jsonError(400, '`rev` debe ser un string', 'bad_request');
    input.knownRev = body.rev;
  }
  if (body.force === true) input.force = true;

  const result = await storage.save(input);
  if (!result.ok) {
    if ('conflict' in result) {
      const res = jsonError(409, 'Los datos cambiaron desde que los cargaste. Recargá o forzá el guardado.', 'conflict');
      return withExtra(res, { currentRev: result.currentRev });
    }
    return withExtra(jsonError(400, `IDs repetidos en ${result.collection}: ${result.ids.join(', ')}`, 'duplicate_id'), {
      collection: result.collection,
      ids: result.ids,
    });
  }

  let deletedImages: string[] = [];
  if (result.written && result.removedImageKeys.length) {
    try {
      const referenced = await storage.referencedImageKeys();
      deletedImages = await deleteUnreferencedImages(env, config, result.removedImageKeys, referenced);
    } catch (err) {
      console.error('cms-worker: fallo la limpieza de imágenes', err instanceof Error ? err.name : 'error');
    }
  }

  const hasHook = await hasDeployHook(env, router);
  let deploy: { triggered: boolean; error?: string } = { triggered: false };
  if (result.written && hasHook) {
    deploy = await triggerDeploy(env, config, storage);
  } else if (!hasHook) {
    deploy = { triggered: false, error: 'No hay deploy hook configurado.' };
  }

  return jsonOk({
    savedAt: new Date().toISOString(),
    rev: result.rev,
    deletedImages,
    deploy,
    // Campos legacy que lee el panel.
    hasDeployHook: hasHook,
    redeployTriggered: deploy.triggered,
  });
}

async function withExtra(res: Response, extra: Record<string, unknown>): Promise<Response> {
  const body = (await res.json()) as Record<string, unknown>;
  return new Response(JSON.stringify({ ...body, ...extra }), { status: res.status, headers: res.headers });
}

async function hasDeployHook(env: CmsEnv, { config, storage }: RouterContext): Promise<boolean> {
  try {
    const probe = new Request('https://internal.invalid/api/admin/deploy');
    const res = await handleDeploy(probe, env, config, storage);
    return ((await res.json()) as { configured?: boolean }).configured === true;
  } catch {
    return false;
  }
}
