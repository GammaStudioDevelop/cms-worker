import type { CmsConfig, CmsEnv, ResolvedConfig } from './config';
import { bindingNames, D1_STORAGE_DEFAULTS, validateConfig } from './config';
import { route } from './core/router';
import { jsonError, withAdminHeaders } from './core/headers';
import { runIndexNow } from './modules/indexnow';
import { runLifecycle } from './modules/lifecycle';
import { createD1Storage } from './storage/d1';
import { createR2JsonStorage } from './storage/r2-json';
import type { CmsStorage } from './storage/types';
import { imagePrefix } from './core/images';

export type {
  CmsAdminRouteName,
  CmsConfig,
  CmsD1StorageConfig,
  CmsWriteInfo,
  CmsEnv,
  CmsIdentity,
  CmsImageFormat,
  CmsRouteHelpers,
  CmsRoutesHandler,
  ResolvedConfig,
} from './config';
export { D1_STORAGE_DEFAULTS, validateConfig } from './config';
export { CmsValidationError } from './storage/errors';
export { planDataSync, planItemSync, stableHash } from './storage/d1-plan';
export type { DataSyncAction, ItemSyncPlan } from './storage/d1-plan';
export { authenticate } from './core/auth';
export type { AuthResult } from './core/auth';
export { checkCsrf } from './core/csrf';
export { jsonError, jsonOk, withAdminHeaders } from './core/headers';
export type {
  CmsStorage,
  D1DataMapper,
  D1ItemMapper,
  D1VersionColumn,
  D1VersionQuery,
  ItemConflict,
  ItemLoadResult,
  ItemSaveContext,
  ItemSaveInput,
  ItemSaveResult,
  ItemSyncStats,
  LoadResult,
  ProductsDoc,
  SaveInput,
  SaveResult,
  Settings,
  SiteData,
} from './storage/types';

export interface CmsWorker {
  fetch(request: Request, env: CmsEnv, ctx: ExecutionContext): Promise<Response>;
  scheduled(controller: ScheduledController, env: CmsEnv, ctx: ExecutionContext): Promise<void>;
}

/** Hostnames propios: site.url, canonicalHost y el host de la request (para reconocer URLs absolutas de imagen). */
function ownHosts(config: ResolvedConfig, request: Request): string[] {
  const hosts = new Set<string>();
  hosts.add(new URL(config.site.url).host);
  if (config.site.canonicalHost) hosts.add(config.site.canonicalHost);
  hosts.add(new URL(request.url).host);
  return [...hosts];
}

function createStorage(config: ResolvedConfig, env: CmsEnv, request: Request): CmsStorage {
  const prefix = imagePrefix(config).path;
  if (config.storage.kind === 'd1') {
    const st = config.storage;
    return createD1Storage({
      db: env.DB,
      bucket: env.BUCKET,
      imagePrefix: prefix,
      items: st.items,
      data: st.data,
      settingsTable: st.settingsTable ?? D1_STORAGE_DEFAULTS.settingsTable,
      deployStatusKey: st.deployStatusKey ?? D1_STORAGE_DEFAULTS.deployStatusKey,
      revField: st.revField ?? D1_STORAGE_DEFAULTS.revField,
    });
  }
  const st = config.storage;
  return createR2JsonStorage({
    bucket: env.BUCKET,
    collections: st.collections ?? ['products'],
    internalFields: st.internalFields ?? [],
    imagePrefix: prefix,
    stampDates: st.stampDates ?? false,
    duplicateIds: st.duplicateIds ?? 'collapse-identical',
    ownHosts: ownHosts(config, request),
  });
}

/**
 * Storage perezoso: se crea en el primer uso. Así las rutas que no lo tocan (imágenes, upload) funcionan
 * aunque el storage configurado todavía no esté implementado (p. ej. d1) o falte su binding.
 * Una instancia por request (igual que antes de v0.3.0, cuando se creaba siempre).
 */
export function lazyStorage(factory: () => CmsStorage): CmsStorage {
  let inst: CmsStorage | undefined;
  const get = () => (inst ??= factory());
  return {
    load: async () => get().load(),
    save: async (input) => get().save(input),
    publicData: async () => get().publicData(),
    getSettings: async () => get().getSettings(),
    saveSettings: async (patch) => get().saveSettings(patch),
    referencedImageKeys: async () => get().referencedImageKeys(),
    // Siempre presentes: el router elige el protocolo por `config.storage.kind`, no por estos métodos.
    loadItems: async () => {
      const s = get();
      if (!s.loadItems) throw new Error('cms-worker: el storage no soporta el protocolo por ítem');
      return s.loadItems();
    },
    saveItems: async (input) => {
      const s = get();
      if (!s.saveItems) throw new Error('cms-worker: el storage no soporta el protocolo por ítem');
      return s.saveItems(input);
    },
  };
}

/**
 * Vista del env que ve la librería: aplica `config.bindings` (BUCKET/DB/CACHE apuntan a los bindings
 * del sitio) y, si `hideAssets`, oculta ASSETS. Proxy de solo lectura sobre un objeto vacío que
 * reenvía al env (así no aplica ningún invariante del env real, aunque esté congelado o tenga
 * propiedades no configurables). `ownKeys`/`getOwnPropertyDescriptor`/`has` son coherentes con `get`:
 * los alias se ven, ASSETS oculto no. Sin nada que mapear ni ocultar devuelve el env original
 * (comportamiento de v0.2.x).
 */
function envView(env: CmsEnv, config: ResolvedConfig, hideAssets: boolean): CmsEnv {
  const names = bindingNames(config);
  const alias = new Map<string, string>();
  if (names.bucket !== 'BUCKET') alias.set('BUCKET', names.bucket);
  if (names.db !== 'DB') alias.set('DB', names.db);
  if (names.kv !== 'CACHE') alias.set('CACHE', names.kv);
  if (!hideAssets && alias.size === 0) return env;

  const hidden = (k: PropertyKey) => hideAssets && k === 'ASSETS';
  const source = (k: PropertyKey): PropertyKey => (typeof k === 'string' ? (alias.get(k) ?? k) : k);
  const has = (k: PropertyKey) => !hidden(k) && Reflect.has(env, source(k));
  return new Proxy({} as CmsEnv, {
    get: (_t, k) => (hidden(k) ? undefined : Reflect.get(env, source(k))),
    has: (_t, k) => has(k),
    ownKeys: () => {
      const keys = new Set<string | symbol>(Reflect.ownKeys(env).filter((k) => !hidden(k)));
      for (const [k, target] of alias) if (Reflect.has(env, target)) keys.add(k);
      return [...keys];
    },
    getOwnPropertyDescriptor: (_t, k) =>
      has(k) ? { value: Reflect.get(env, source(k)), enumerable: true, configurable: true, writable: false } : undefined,
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  });
}

/** Cron de la librería (IndexNow, lifecycle) sobre un env ya resuelto. */
async function runScheduled(env: CmsEnv, resolved: ResolvedConfig): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (resolved.modules?.indexnow) tasks.push(runIndexNow(env, resolved));
  if (resolved.modules?.lifecycle) tasks.push(runLifecycle(env));
  if (tasks.length === 0) return;
  const results = await Promise.allSettled(tasks);
  for (const r of results) if (r.status === 'rejected') console.error('cms-worker: falló el cron', r.reason);
}

/** Handler montable dentro del router de un Worker existente (ver `createCmsHandler`). */
export interface CmsHandler {
  /**
   * Atiende la request si es del CMS; devuelve null si no lo es (el sitio decide). Nunca cae a
   * `env.ASSETS` (ni para imágenes ausentes ni para páginas /admin): pensado para montarse dentro del
   * router del sitio (p. ej. `app.all('/api/admin/*', c => handler.handle(c.req.raw, c.env, c.executionCtx))`).
   * Bajo /api/* nunca devuelve null (404 JSON). Errores no controlados => 500 JSON (no-store en admin).
   */
  handle(request: Request, env: CmsEnv, ctx: ExecutionContext): Promise<Response | null>;
  /**
   * Cron de la librería (IndexNow, lifecycle según `modules`). `handle()` no lo cubre: si el sitio usa
   * crons y activa esos módulos, tiene que llamarlo desde su propio `scheduled`. Sin módulos no hace nada.
   */
  scheduled(controller: ScheduledController, env: CmsEnv, ctx: ExecutionContext): Promise<void>;
}

/**
 * Crea un handler montable (sin fallback a ASSETS ni cron): para sitios que ya tienen su Worker y
 * delegan algunas rutas en la librería. Valida la config al crearlo (lanza si es inválida).
 * Aplica `config.bindings` igual que `createCmsWorker`.
 */
export function createCmsHandler(config: CmsConfig): CmsHandler {
  const resolved = validateConfig(config);
  return {
    async handle(request, env, ctx) {
      // Sin ASSETS: el router de la librería nunca hace fallthrough; ese paso es del sitio.
      const view = envView(env, resolved, true);
      try {
        const storage = lazyStorage(() => createStorage(resolved, view, request));
        return await route(request, view, ctx, { config: resolved, storage });
      } catch (err) {
        console.error('cms-worker: error no controlado', err);
        const res = jsonError(500, 'Error interno del servidor', 'internal_error');
        return new URL(request.url).pathname.startsWith('/api/admin') ? withAdminHeaders(res) : res;
      }
    },
    async scheduled(_controller, env, _ctx) {
      // Con ASSETS: IndexNow lee el sitemap de los assets (el cron no hace fallthrough de requests).
      await runScheduled(envView(env, resolved, false), resolved);
    },
  };
}

/** Punto de entrada: valida la config al arrancar y devuelve el handler del Worker. */
export function createCmsWorker(config: CmsConfig): CmsWorker {
  const resolved = validateConfig(config);

  return {
    async fetch(request, env, ctx) {
      const view = envView(env, resolved, false);
      let res: Response | null;
      try {
        res = await route(request, view, ctx, { config: resolved, storage: lazyStorage(() => createStorage(resolved, view, request)) });
      } catch (err) {
        console.error('cms-worker: error no controlado', err);
        return jsonError(500, 'Error interno del servidor', 'internal_error');
      }
      if (res) return res;
      const assets = env.ASSETS as { fetch(request: Request): Promise<Response> } | undefined;
      if (assets && typeof assets.fetch === 'function') return assets.fetch(request);
      return new Response('Not found', { status: 404 });
    },

    async scheduled(_controller, env, _ctx) {
      await runScheduled(envView(env, resolved, false), resolved);
    },
  };
}
