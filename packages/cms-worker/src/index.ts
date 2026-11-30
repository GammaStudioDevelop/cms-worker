import type { CmsConfig, CmsEnv, ResolvedConfig } from './config';
import { validateConfig } from './config';
import { route } from './core/router';
import { jsonError } from './core/headers';
import { runIndexNow } from './modules/indexnow';
import { runLifecycle } from './modules/lifecycle';
import { createD1Storage } from './storage/d1';
import { createR2JsonStorage } from './storage/r2-json';
import type { CmsStorage } from './storage/types';
import { imagePrefix } from './core/images';

export type { CmsConfig, CmsEnv, ResolvedConfig } from './config';
export { validateConfig } from './config';
export { authenticate } from './core/auth';
export { checkCsrf } from './core/csrf';
export { jsonError, jsonOk, withAdminHeaders } from './core/headers';
export type {
  CmsStorage,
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
  if (config.storage.kind === 'd1') return createD1Storage({ db: env.DB, bucket: env.BUCKET, imagePrefix: prefix });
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

/** Punto de entrada: valida la config al arrancar y devuelve el handler del Worker. */
export function createCmsWorker(config: CmsConfig): CmsWorker {
  const resolved = validateConfig(config);

  return {
    async fetch(request, env, ctx) {
      let res: Response | null;
      try {
        res = await route(request, env, ctx, { config: resolved, storage: createStorage(resolved, env, request) });
      } catch (err) {
        console.error('cms-worker: error no controlado', err);
        return jsonError(500, 'Error interno del servidor', 'internal_error');
      }
      if (res) return res;
      const assets = env.ASSETS as { fetch(request: Request): Promise<Response> } | undefined;
      if (assets && typeof assets.fetch === 'function') return assets.fetch(request);
      return new Response('Not found', { status: 404 });
    },

    async scheduled(_controller, env, ctx) {
      const tasks: Promise<void>[] = [];
      if (resolved.modules?.indexnow) tasks.push(runIndexNow(env, resolved));
      if (resolved.modules?.lifecycle) tasks.push(runLifecycle(env));
      if (tasks.length === 0) return;
      const results = await Promise.allSettled(tasks);
      for (const r of results) if (r.status === 'rejected') console.error('cms-worker: falló el cron', r.reason);
    },
  };
}
