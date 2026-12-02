/**
 * Handlers de /api/admin/data y /api/admin/save con el protocolo por ítem (`storage.kind === 'd1'` con
 * mappers). Contrato de respuesta: docs/diseno-d1.md §1.4 y §3.3. Usan solo `storage.loadItems()` /
 * `storage.saveItems()` (types.ts). Los handlers r2-json (`adminData`/`adminSave` en router.ts) no se tocan.
 */
import type { CmsConfig, CmsD1StorageConfig, CmsEnv } from '../config';
import { D1_STORAGE_DEFAULTS } from '../config';
import type { ItemSaveInput, SiteData } from '../storage/types';
import { hasDeployHook, readBodyLimited, runDeploy } from './deploy';
import { jsonError, jsonOk } from './headers';
import type { RouterContext } from './router';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function d1Storage(config: CmsConfig): CmsD1StorageConfig {
  if (config.storage.kind !== 'd1') throw new Error('cms-worker: handler d1 con un storage que no es d1');
  return config.storage;
}

/** Nombre de la colección del panel (p. ej. 'products'). */
export function d1Collection(config: CmsConfig): string {
  const st = d1Storage(config);
  if (!st.items) throw new Error('cms-worker: storage d1 sin mapper');
  return st.items.collection;
}

/** Clave de las revs conocidas en el body de /save: `products` => `knownProducts`. */
function knownKey(collection: string): string {
  return `known${collection.charAt(0).toUpperCase()}${collection.slice(1)}`;
}

function errorWith(status: number, error: string, code: string, extra: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ success: false, error, code, ...extra }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** GET /api/admin/data con d1 → `{ success:true, data, dataRev, [collection]: { [collection]: items }, source:'d1' }`. */
export async function adminDataItems({ config, storage }: RouterContext): Promise<Response> {
  const collection = d1Collection(config);
  if (!storage.loadItems) throw new Error('cms-worker: el storage no soporta el protocolo por ítem');
  const loaded = await storage.loadItems();
  return jsonOk({
    data: loaded.data,
    dataRev: loaded.dataRev,
    [collection]: { [collection]: loaded.items },
    source: 'd1',
  });
}

const PAYLOAD_TOO_LARGE = 'El contenido supera el tamaño máximo permitido.';

/** Topes de forma del body de /save (antes de normalizar o hashear: evita recursión profunda y CPU). */
export const D1_SAVE_LIMITS = { maxDepth: 64, maxItems: 5000 } as const;

/** true si el valor JSON anida más de `max` niveles (recorrido iterativo: no usa la pila). */
function tooDeep(value: unknown, max: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 1]];
  while (stack.length) {
    const [v, depth] = stack.pop()!;
    if (typeof v !== 'object' || v === null) continue;
    if (depth > max) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v)) {
      if (typeof child === 'object' && child !== null) stack.push([child, depth + 1]);
    }
  }
  return false;
}

function ownHosts(config: CmsConfig, request: Request): string[] {
  const hosts = new Set<string>();
  try {
    hosts.add(new URL(config.site.url).host);
  } catch {
    // validateConfig ya exige una URL válida
  }
  if (config.site.canonicalHost) hosts.add(config.site.canonicalHost);
  hosts.add(new URL(request.url).host);
  return [...hosts];
}

/** POST /api/admin/save con d1 (413/400/409/200 según §3.3; `onWrite` y deploy según el resultado). */
export async function adminSaveItems(
  request: Request,
  env: CmsEnv,
  _ctx: ExecutionContext,
  router: RouterContext,
): Promise<Response> {
  const { config, storage } = router;
  const st = d1Storage(config);
  const collection = d1Collection(config);
  const maxBytes = st.maxBodyBytes ?? D1_STORAGE_DEFAULTS.maxBodyBytes;

  // 1. Tope del body: por content-length antes de leer y, si no viene, leyendo con tope.
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) return jsonError(413, PAYLOAD_TOO_LARGE, 'payload_too_large');
  const text = await readBodyLimited(request, maxBytes);
  if (text === null) return jsonError(413, PAYLOAD_TOO_LARGE, 'payload_too_large');

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonError(400, 'JSON inválido', 'bad_request');
  }
  if (!isObj(body)) return jsonError(400, 'Payload vacío o inválido', 'bad_request');
  if (tooDeep(body, D1_SAVE_LIMITS.maxDepth)) {
    return jsonError(400, `El contenido anida más de ${D1_SAVE_LIMITS.maxDepth} niveles`, 'bad_request');
  }

  // 2. Forma.
  const input: ItemSaveInput = {
    context: { imageOrigin: new URL(request.url).origin, ownHosts: ownHosts(config, request) },
  };
  if (body.data !== undefined && body.data !== null) {
    if (!isObj(body.data)) return jsonError(400, '`data` debe ser un objeto', 'bad_request');
    input.data = body.data as SiteData;
  }
  const rawItems = body[collection];
  if (rawItems !== undefined && rawItems !== null) {
    if (Array.isArray(rawItems)) input.items = rawItems;
    else if (isObj(rawItems) && Array.isArray(rawItems[collection])) input.items = rawItems[collection] as unknown[];
    else return jsonError(400, `\`${collection}\` debe ser una lista o un objeto con la lista \`${collection}\``, 'bad_request');
  }
  if (input.items && input.items.length > D1_SAVE_LIMITS.maxItems) {
    return jsonError(400, `Demasiados ítems en \`${collection}\` (máximo ${D1_SAVE_LIMITS.maxItems})`, 'bad_request');
  }
  const kKey = knownKey(collection);
  const known = body[kKey];
  if (known !== undefined && known !== null) {
    if (!isObj(known)) return jsonError(400, `\`${kKey}\` debe ser un objeto`, 'bad_request');
    if (Object.keys(known).length > D1_SAVE_LIMITS.maxItems) {
      return jsonError(400, `Demasiadas entradas en \`${kKey}\` (máximo ${D1_SAVE_LIMITS.maxItems})`, 'bad_request');
    }
    input.knownItems = new Map(Object.entries(known).map(([id, rev]) => [id, typeof rev === 'string' ? rev : '']));
  }
  if (typeof body.dataRev === 'string') input.knownDataRev = body.dataRev;
  if (body.force === true) input.force = true;
  if (!input.data && !input.items) return jsonError(400, 'Payload vacío o inválido', 'bad_request');

  // 3. Guardado.
  if (!storage.saveItems) throw new Error('cms-worker: el storage no soporta el protocolo por ítem');
  const result = await storage.saveItems(input);

  if (!result.ok) {
    if ('invalid' in result) {
      return errorWith(400, result.error, 'validation_error', result.details ? { details: result.details } : {});
    }
    return errorWith(
      409,
      'Hay cambios en conflicto con lo guardado en el servidor. Revisalos o forzá el guardado.',
      'conflict',
      {
        conflicts: result.conflicts,
        dataConflict: result.dataConflict,
        ...(result.concurrent ? { concurrent: true } : {}),
      },
    );
  }

  // 4. Invalidación de caché del sitio (nunca convierte el save en error).
  if (result.written && config.onWrite) {
    try {
      await config.onWrite(env, { kind: 'save', siteChanged: result.siteChanged });
    } catch (err) {
      console.error('cms-worker: falló onWrite', err instanceof Error ? err.name : 'error');
    }
  }

  // 5. Deploy solo si cambió la parte estática del documento.
  const hasHook = await hasDeployHook(env, config, storage);
  let deploy: { triggered: boolean; error?: string } = { triggered: false };
  let redeployStatus: number | 'network_error' | null = null;
  if (result.deployNeeded && hasHook) {
    const r = await runDeploy(env, config, storage);
    deploy = r.error ? { triggered: r.triggered, error: r.error } : { triggered: r.triggered };
    redeployStatus = r.status ?? 'network_error';
  } else if (result.deployNeeded && !hasHook) {
    // Solo se informa la falta de hook si este save necesitaba deploy.
    deploy = { triggered: false, error: 'No hay deploy hook configurado.' };
  }

  return jsonOk({
    savedAt: new Date().toISOString(),
    siteChanged: result.siteChanged,
    settingsChanged: result.settingsChanged,
    dataSkipped: result.dataSkipped,
    stats: result.stats,
    revs: result.revs,
    dataRev: result.dataRev,
    hasDeployHook: hasHook,
    redeployTriggered: deploy.triggered,
    redeployStatus,
    deploy,
    deletedImages: [],
  });
}
