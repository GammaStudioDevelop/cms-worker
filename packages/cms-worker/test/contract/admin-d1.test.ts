// Agente A (paso 3): contrato HTTP de /api/admin/data, /save y /deploy con storage d1, contra un
// storage FALSO que implementa loadItems/saveItems según types.ts (no depende de createD1Storage).
import { env as baseEnv } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CmsConfig, CmsEnv } from '../../src/config';
import { validateConfig } from '../../src/config';
import { route } from '../../src/core/router';
import type {
  CmsStorage,
  ItemLoadResult,
  ItemSaveInput,
  ItemSaveResult,
  ProductsDoc,
  Settings,
  SiteData,
} from '../../src/storage/types';
import { createReferenceMappers } from '../fixtures/d1-reference/mapper';
import { HOOK_SECRET_PART, HOOK_URL, VARIANTS, clearBucket, createSite, mockHook, seedSite, type Json } from '../helpers/contract';

afterEach(() => vi.restoreAllMocks());

// ---------------------------------------------------------------- storage falso

const STATS = { created: 1, updated: 2, deleted: 0, unchanged: 3, preserved: 0, keptServer: 1, trashedElsewhere: 0 };

const OK: Extract<ItemSaveResult, { ok: true }> = {
  ok: true,
  written: true,
  deployNeeded: false,
  siteChanged: false,
  settingsChanged: false,
  dataSkipped: false,
  stats: STATS,
  revs: { p1: 'r1new' },
  dataRev: 'drev2',
};

interface Fake extends CmsStorage {
  inputs: ItemSaveInput[];
  settings: Settings;
  settingsPatches: Partial<Settings>[];
  next: ItemSaveResult;
  loadItemsResult: ItemLoadResult;
  publicResult: Awaited<ReturnType<CmsStorage['publicData']>>;
}

function fakeStorage(): Fake {
  const fake: Fake = {
    inputs: [],
    settings: {},
    settingsPatches: [],
    next: OK,
    loadItemsResult: {
      data: { site: { name: 'Demo' } } as SiteData,
      dataRev: 'drev1',
      items: [
        { id: 'p1', name: 'Uno', price: 100, _rev: 'r1' },
        { id: 'p2', name: 'Dos', price: 200, _rev: 'r2' },
      ],
    },
    publicResult: { data: { site: { name: 'Demo' } }, products: { products: [] }, extra: {}, source: 'd1' },
    load: async () => {
      throw new Error('load no se usa con d1');
    },
    save: async () => {
      throw new Error('save no se usa con d1');
    },
    publicData: async () => fake.publicResult,
    getSettings: async () => ({ ...fake.settings }),
    saveSettings: async (patch) => {
      fake.settingsPatches.push(patch);
      Object.assign(fake.settings, patch);
    },
    referencedImageKeys: async () => new Set<string>(),
    loadItems: async () => fake.loadItemsResult,
    saveItems: async (input) => {
      fake.inputs.push(input);
      return fake.next;
    },
  };
  return fake;
}

// ---------------------------------------------------------------- requests

function envWith(extra: Record<string, unknown>): CmsEnv {
  return new Proxy(baseEnv as unknown as Record<string | symbol, unknown>, {
    get: (t, k) => (typeof k === 'string' && k in extra ? extra[k] : t[k]),
    has: (t, k) => (typeof k === 'string' && k in extra) || k in t,
  }) as unknown as CmsEnv;
}

const LOCAL = 'http://localhost';
const PUBLIC_HOST = 'https://site.example.test';

function d1Config(over: Partial<CmsConfig> = {}, storage: Record<string, unknown> = {}): CmsConfig {
  return validateConfig({
    site: { url: 'https://d1.example.test' },
    storage: { kind: 'd1', ...createReferenceMappers(), ...storage },
    access: { serviceTokens: 'reject' },
    ...over,
  } as CmsConfig);
}

interface CallOpts {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
  auth?: boolean;
  env?: Record<string, unknown>;
}

async function call(config: CmsConfig, storage: CmsStorage, path: string, o: CallOpts = {}): Promise<Response> {
  const method = o.method ?? (o.body !== undefined ? 'POST' : 'GET');
  const auth = o.auth !== false;
  const base = auth ? LOCAL : PUBLIC_HOST;
  const headers = new Headers(o.headers);
  if (o.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (method !== 'GET' && method !== 'HEAD' && o.origin !== null) headers.set('origin', o.origin ?? base);
  const body = o.body === undefined ? null : typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
  const req = new Request(base + path, { method, headers, body });
  const env = envWith({ ACCESS_DEV_BYPASS: auth ? 'true' : undefined, ...(o.env ?? {}) });
  const ctx = createExecutionContext();
  const res = await route(req, env, ctx, { config, storage });
  await waitOnExecutionContext(ctx);
  if (!res) throw new Error('route devolvió null');
  return res;
}

const json = async (res: Response) => (await res.json()) as Json;
const save = (config: CmsConfig, storage: CmsStorage, body: unknown, o: CallOpts = {}) =>
  call(config, storage, '/api/admin/save', { ...o, method: 'POST', body });

const SAVE_BODY = {
  data: { site: { name: 'Demo 2' } },
  products: { products: [{ id: 'p1', name: 'Uno', price: 150 }] },
  knownProducts: { p1: 'r1', p2: 'r2' },
  dataRev: 'drev1',
};

function expectAdminHeaders(res: Response) {
  expect(res.headers.get('cache-control') ?? '').toContain('no-store');
  expect(res.headers.get('access-control-allow-origin')).toBeNull();
}

// ---------------------------------------------------------------- GET /api/admin/data

describe('d1: GET /api/admin/data', () => {
  it('forma exacta: success, data, dataRev, products.products[]._rev, source:d1', async () => {
    const st = fakeStorage();
    const res = await call(d1Config(), st, '/api/admin/data');
    expect(res.status).toBe(200);
    expectAdminHeaders(res);
    const body = await json(res);
    expect(body).toEqual({
      success: true,
      data: st.loadItemsResult.data,
      dataRev: 'drev1',
      products: { products: st.loadItemsResult.items },
      source: 'd1',
    });
    expect(body.products.products[0]._rev).toBe('r1');
  });

  it('HEAD responde 200 sin error', async () => {
    const res = await call(d1Config(), fakeStorage(), '/api/admin/data', { method: 'HEAD' });
    expect(res.status).toBe(200);
  });

  it('error del storage => 500 genérico sin filtrar el mensaje', async () => {
    const st = fakeStorage();
    st.loadItems = async () => {
      throw new Error('SQLITE secreto interno');
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call(d1Config(), st, '/api/admin/data');
    expect(res.status).toBe(500);
    expectAdminHeaders(res);
    expect(await res.text()).not.toContain('secreto');
  });

  it("{ kind:'d1' } sin mappers conserva el camino v0.3.0 (no llama loadItems)", async () => {
    const st = fakeStorage();
    const loadItems = vi.spyOn(st, 'loadItems');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const config = validateConfig({ site: { url: 'https://d1.example.test' }, storage: { kind: 'd1' }, access: { serviceTokens: 'reject' } });
    const res = await call(config, st, '/api/admin/data');
    expect(res.status).toBe(500);
    expect(loadItems).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- POST /api/admin/save

describe('d1: POST /api/admin/save', () => {
  it('ok: forma exacta del 200 (claves del panel + deploy + deletedImages)', async () => {
    const st = fakeStorage();
    const res = await save(d1Config(), st, SAVE_BODY);
    expect(res.status).toBe(200);
    expectAdminHeaders(res);
    const body = await json(res);
    expect(Object.keys(body).sort()).toEqual(
      [
        'success', 'savedAt', 'siteChanged', 'settingsChanged', 'dataSkipped', 'stats', 'revs', 'dataRev',
        'hasDeployHook', 'redeployTriggered', 'redeployStatus', 'deploy', 'deletedImages',
      ].sort(),
    );
    expect(body).toMatchObject({
      success: true,
      siteChanged: false,
      settingsChanged: false,
      dataSkipped: false,
      stats: STATS,
      revs: { p1: 'r1new' },
      dataRev: 'drev2',
      hasDeployHook: false,
      redeployTriggered: false,
      redeployStatus: null,
      deletedImages: [],
    });
    expect(body.deploy.triggered).toBe(false);
    expect(new Date(body.savedAt).toISOString()).toBe(body.savedAt);
  });

  it('pasa al storage la lista, knownItems (Map), knownDataRev, force y el contexto de imágenes', async () => {
    const st = fakeStorage();
    await save(d1Config(), st, { ...SAVE_BODY, force: true });
    const input = st.inputs[0]!;
    expect(input.data).toEqual(SAVE_BODY.data);
    expect(input.items).toEqual(SAVE_BODY.products.products);
    expect(input.knownItems).toBeInstanceOf(Map);
    expect([...input.knownItems!]).toEqual([['p1', 'r1'], ['p2', 'r2']]);
    expect(input.knownDataRev).toBe('drev1');
    expect(input.force).toBe(true);
    expect(input.context.imageOrigin).toBe(LOCAL);
    expect(input.context.ownHosts).toEqual(expect.arrayContaining(['d1.example.test', 'localhost']));
  });

  it('acepta products como array; sin knownProducts = modo clásico; dataRev no-string se ignora; force solo con true', async () => {
    const st = fakeStorage();
    const res = await save(d1Config(), st, { products: [{ id: 'p1' }], dataRev: 5, force: 'yes' });
    expect(res.status).toBe(200);
    const input = st.inputs[0]!;
    expect(input.items).toEqual([{ id: 'p1' }]);
    expect(input.knownItems).toBeUndefined();
    expect(input.knownDataRev).toBeUndefined();
    expect(input.force).toBeUndefined();
    expect(input.data).toBeUndefined();
  });

  it("revs de knownProducts no-string se pasan como '' (desconocida)", async () => {
    const st = fakeStorage();
    await save(d1Config(), st, { products: [], knownProducts: { a: 1, b: null, c: 'x' } });
    expect([...st.inputs[0]!.knownItems!]).toEqual([['a', ''], ['b', ''], ['c', 'x']]);
  });

  it('sin cambios (written:false): 200, sin onWrite ni deploy', async () => {
    const st = fakeStorage();
    st.next = { ...OK, written: false, stats: { ...STATS, created: 0, updated: 0 } };
    const onWrite = vi.fn<NonNullable<CmsConfig['onWrite']>>(async () => {});
    const hook = mockHook('ok');
    const res = await save(d1Config({ onWrite }), st, SAVE_BODY, { env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(200);
    expect(onWrite).not.toHaveBeenCalled();
    expect(hook.calls).toHaveLength(0);
  });

  it('dataSkipped y stats/revs null se reflejan tal cual', async () => {
    const st = fakeStorage();
    st.next = { ...OK, dataSkipped: true, stats: null, revs: null };
    const body = await json(await save(d1Config(), st, { data: { a: 1 }, dataRev: 'old' }));
    expect(body.dataSkipped).toBe(true);
    expect(body.stats).toBeNull();
    expect(body.revs).toBeNull();
  });

  it('409 edited: code conflict, conflicts[], dataConflict; sin onWrite ni hook', async () => {
    const st = fakeStorage();
    st.next = { ok: false, conflict: true, conflicts: [{ id: 'p1', name: 'Uno', reason: 'edited' }], dataConflict: false };
    const onWrite = vi.fn<NonNullable<CmsConfig['onWrite']>>(async () => {});
    const hook = mockHook('ok');
    const res = await save(d1Config({ onWrite }), st, SAVE_BODY, { env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(409);
    expectAdminHeaders(res);
    const body = await json(res);
    expect(body).toEqual({
      success: false,
      error: expect.any(String),
      code: 'conflict',
      conflicts: [{ id: 'p1', name: 'Uno', reason: 'edited' }],
      dataConflict: false,
    });
    expect(onWrite).not.toHaveBeenCalled();
    expect(hook.calls).toHaveLength(0);
  });

  it('409 deleted', async () => {
    const st = fakeStorage();
    st.next = { ok: false, conflict: true, conflicts: [{ id: 'p2', name: 'Dos', reason: 'deleted' }], dataConflict: false };
    const body = await json(await save(d1Config(), st, SAVE_BODY));
    expect(Array.isArray(body.conflicts)).toBe(true);
    expect(body.conflicts[0].reason).toBe('deleted');
  });

  it('409 dataConflict sin conflictos de ítems', async () => {
    const st = fakeStorage();
    st.next = { ok: false, conflict: true, conflicts: [], dataConflict: true };
    const res = await save(d1Config(), st, SAVE_BODY);
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.conflicts).toEqual([]);
    expect(body.dataConflict).toBe(true);
    expect('concurrent' in body).toBe(false);
  });

  it('409 concurrent: se pasa tal cual (aditivo)', async () => {
    const st = fakeStorage();
    st.next = { ok: false, conflict: true, conflicts: [], dataConflict: false, concurrent: true };
    const res = await save(d1Config(), st, SAVE_BODY);
    expect(res.status).toBe(409);
    expect((await json(res)).concurrent).toBe(true);
  });

  it('400 validation_error con details', async () => {
    const st = fakeStorage();
    st.next = { ok: false, invalid: true, error: 'Datos inválidos', details: ['precio inválido en p1', 'id repetido: p2'] };
    const res = await save(d1Config(), st, SAVE_BODY);
    expect(res.status).toBe(400);
    expectAdminHeaders(res);
    expect(await json(res)).toEqual({
      success: false,
      error: 'Datos inválidos',
      code: 'validation_error',
      details: ['precio inválido en p1', 'id repetido: p2'],
    });
  });

  it('400 validation_error sin details', async () => {
    const st = fakeStorage();
    st.next = { ok: false, invalid: true, error: 'Datos inválidos' };
    const body = await json(await save(d1Config(), st, SAVE_BODY));
    expect(body.code).toBe('validation_error');
    expect('details' in body).toBe(false);
  });

  it.each([
    ['JSON inválido', '{nope'],
    ['payload vacío', {}],
    ['body no objeto', [1, 2]],
    ['knownProducts array', { products: [], knownProducts: ['p1'] }],
    ['knownProducts string', { products: [], knownProducts: 'p1' }],
    ['data no objeto', { data: 'x' }],
    ['products sin lista', { products: { products: 'x' } }],
  ])('400 bad_request: %s (sin llamar al storage)', async (_n, body) => {
    const st = fakeStorage();
    const res = await save(d1Config(), st, body);
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('bad_request');
    expect(st.inputs).toHaveLength(0);
  });

  it('413 por content-length mayor al tope (maxBodyBytes)', async () => {
    const st = fakeStorage();
    const res = await save(d1Config({}, { maxBodyBytes: 64 }), st, { ...SAVE_BODY, pad: 'x'.repeat(200) });
    expect(res.status).toBe(413);
    expectAdminHeaders(res);
    expect((await json(res)).code).toBe('payload_too_large');
    expect(st.inputs).toHaveLength(0);
  });

  it('413 también sin content-length (body en stream)', async () => {
    const st = fakeStorage();
    const bytes = new TextEncoder().encode(JSON.stringify({ ...SAVE_BODY, pad: 'x'.repeat(200) }));
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 100));
        c.enqueue(bytes.slice(100));
        c.close();
      },
    });
    const req = new Request(`${LOCAL}/api/admin/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: LOCAL },
      body: stream,
      // @ts-expect-error: duplex existe en workerd para bodies en stream
      duplex: 'half',
    });
    expect(req.headers.get('content-length')).toBeNull();
    const ctx = createExecutionContext();
    const res = (await route(req, envWith({ ACCESS_DEV_BYPASS: 'true' }), ctx, {
      config: d1Config({}, { maxBodyBytes: 64 }),
      storage: st,
    }))!;
    expect(res.status).toBe(413);
    expect(st.inputs).toHaveLength(0);
  });

  it('400 bad_request si el JSON anida más de 64 niveles (sin llamar al storage)', async () => {
    const st = fakeStorage();
    let deep: unknown = { leaf: true };
    for (let i = 0; i < 70; i++) deep = { n: deep };
    const res = await save(d1Config(), st, { data: deep });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('bad_request');
    expect(st.inputs).toHaveLength(0);
  });

  it('anidamiento extremo (100k niveles) => 400 sin romper la pila', async () => {
    const st = fakeStorage();
    const n = 100_000;
    const res = await save(d1Config(), st, `{"data":{"x":${'['.repeat(n)}${']'.repeat(n)}}}`);
    expect(res.status).toBe(400);
    expect(st.inputs).toHaveLength(0);
  });

  it('64 niveles exactos se aceptan', async () => {
    const st = fakeStorage();
    let deep: unknown = { leaf: 1 };
    for (let i = 0; i < 62; i++) deep = { n: deep }; // body(1) + data(2..64)
    const res = await save(d1Config(), st, { data: deep });
    expect(res.status).toBe(200);
    expect(st.inputs).toHaveLength(1);
  });

  it('400 bad_request con más de 5000 ítems o entradas en knownProducts', async () => {
    const st = fakeStorage();
    const many = Array.from({ length: 5001 }, (_, i) => ({ id: `p${i}` }));
    const r1 = await save(d1Config(), st, { products: many });
    expect(r1.status).toBe(400);
    expect((await json(r1)).code).toBe('bad_request');
    const known = Object.fromEntries(many.map((p) => [p.id, '']));
    const r2 = await save(d1Config(), st, { products: [], knownProducts: known });
    expect(r2.status).toBe(400);
    expect(st.inputs).toHaveLength(0);
    const r3 = await save(d1Config(), st, { products: many.slice(0, 5000) });
    expect(r3.status).toBe(200);
  });

  it('el tope por defecto es 5 MB', async () => {
    const st = fakeStorage();
    const res = await save(d1Config(), st, { ...SAVE_BODY, pad: 'x'.repeat(5 * 1024 * 1024) });
    expect(res.status).toBe(413);
  });
});

// ---------------------------------------------------------------- onWrite

describe('d1: onWrite', () => {
  it('se llama una vez con written:true y siteChanged', async () => {
    const st = fakeStorage();
    st.next = { ...OK, siteChanged: true };
    const onWrite = vi.fn<NonNullable<CmsConfig['onWrite']>>(async () => {});
    await save(d1Config({ onWrite }), st, SAVE_BODY);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(onWrite.mock.calls[0]![1]).toEqual({ kind: 'save', siteChanged: true });
  });

  it('si lanza: igual 200 y se loguea sin el mensaje', async () => {
    const st = fakeStorage();
    const onWrite = vi.fn(async () => {
      throw new Error('kv-token-secreto');
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await save(d1Config({ onWrite }), st, SAVE_BODY);
    expect(res.status).toBe(200);
    expect((await json(res)).success).toBe(true);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain('kv-token-secreto');
  });
});

// ---------------------------------------------------------------- deploy tras save

describe('d1: deploy tras save', () => {
  it('deployNeeded:false con hook => no dispara, hasDeployHook:true', async () => {
    const st = fakeStorage();
    const hook = mockHook('ok');
    const body = await json(await save(d1Config(), st, SAVE_BODY, { env: { DEPLOY_HOOK_URL: HOOK_URL } }));
    expect(hook.calls).toHaveLength(0);
    expect(body.hasDeployHook).toBe(true);
    expect(body.redeployTriggered).toBe(false);
    expect(body.redeployStatus).toBeNull();
    expect(body.deploy).toEqual({ triggered: false });
  });

  it('deployNeeded:true con hook => dispara una vez, redeployStatus 200 y registra lastDeploy', async () => {
    const st = fakeStorage();
    st.next = { ...OK, deployNeeded: true, siteChanged: true };
    const hook = mockHook('ok');
    const res = await save(d1Config(), st, SAVE_BODY, { env: { DEPLOY_HOOK_URL: HOOK_URL } });
    const text = await res.text();
    const body = JSON.parse(text) as Json;
    expect(hook.calls).toHaveLength(1);
    expect(body.redeployTriggered).toBe(true);
    expect(body.redeployStatus).toBe(200);
    expect(body.deploy).toEqual({ triggered: true });
    expect(text).not.toContain(HOOK_SECRET_PART);
    expect(st.settings.lastDeploy).toMatchObject({ ok: true, status: 200 });
  });

  it('hook caído => 200 con redeployTriggered:false y redeployStatus del hook', async () => {
    const st = fakeStorage();
    st.next = { ...OK, deployNeeded: true };
    mockHook('fail');
    const res = await save(d1Config(), st, SAVE_BODY, { env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.redeployTriggered).toBe(false);
    expect(body.redeployStatus).toBe(500);
    expect(body.deploy.triggered).toBe(false);
  });

  it('deployNeeded:false sin hook => deploy sin error (no se necesitaba)', async () => {
    const st = fakeStorage();
    const body = await json(await save(d1Config(), st, SAVE_BODY));
    expect(body.hasDeployHook).toBe(false);
    expect(body.deploy).toEqual({ triggered: false });
  });

  it('deployNeeded:true sin hook => deploy.error informa la falta de hook', async () => {
    const st = fakeStorage();
    st.next = { ...OK, deployNeeded: true };
    const body = await json(await save(d1Config(), st, SAVE_BODY));
    expect(body.deploy.triggered).toBe(false);
    expect(typeof body.deploy.error).toBe('string');
  });

  it('sin hook => hasDeployHook:false y ningún request', async () => {
    const st = fakeStorage();
    st.next = { ...OK, deployNeeded: true };
    const hook = mockHook('ok');
    const body = await json(await save(d1Config(), st, SAVE_BODY));
    expect(hook.calls).toHaveLength(0);
    expect(body.hasDeployHook).toBe(false);
    expect(body.redeployTriggered).toBe(false);
    expect(body.redeployStatus).toBeNull();
  });

  it('un deployHookUrl en settings nunca se usa con d1', async () => {
    const st = fakeStorage();
    st.settings.deployHookUrl = HOOK_URL;
    st.next = { ...OK, deployNeeded: true };
    const hook = mockHook('ok');
    const body = await json(await save(d1Config(), st, SAVE_BODY));
    expect(hook.calls).toHaveLength(0);
    expect(body.hasDeployHook).toBe(false);
  });
});

// ---------------------------------------------------------------- auth y CSRF

describe('d1: auth y CSRF iguales que el resto', () => {
  it.each(['/api/admin/data', '/api/admin/save', '/api/admin/deploy'])('401 sin sesión en %s', async (path) => {
    const st = fakeStorage();
    const method = path === '/api/admin/save' ? 'POST' : 'GET';
    const res = await call(d1Config(), st, path, { method, auth: false, ...(method === 'POST' ? { body: SAVE_BODY } : {}) });
    expect(res.status).toBe(401);
    expectAdminHeaders(res);
    expect(st.inputs).toHaveLength(0);
  });

  it('403 con Origin ajeno o sin Origin en save', async () => {
    const st = fakeStorage();
    expect((await save(d1Config(), st, SAVE_BODY, { origin: 'https://evil.example.test' })).status).toBe(403);
    expect((await save(d1Config(), st, SAVE_BODY, { origin: null })).status).toBe(403);
    expect(st.inputs).toHaveLength(0);
  });

  it('415 sin application/json en save', async () => {
    const st = fakeStorage();
    const res = await save(d1Config(), st, JSON.stringify(SAVE_BODY), { headers: { 'content-type': 'text/plain' } });
    expect(res.status).toBe(415);
    expect(st.inputs).toHaveLength(0);
  });

  it('405 en método no permitido', async () => {
    expect((await call(d1Config(), fakeStorage(), '/api/admin/data', { method: 'DELETE' })).status).toBe(405);
    expect((await call(d1Config(), fakeStorage(), '/api/admin/save', { method: 'GET' })).status).toBe(405);
  });
});

// ---------------------------------------------------------------- adminRoutes

describe('d1: adminRoutes', () => {
  it('save:false sigue delegando en routes (montaje actual del sitio)', async () => {
    const st = fakeStorage();
    const routes = vi.fn(async () => new Response(JSON.stringify({ site: true }), { headers: { 'content-type': 'application/json' } }));
    const config = validateConfig({
      site: { url: 'https://d1.example.test' },
      storage: { kind: 'd1' },
      access: { serviceTokens: 'reject' },
      adminRoutes: { data: false, save: false, deploy: false },
      routes,
    });
    const res = await save(config, st, SAVE_BODY);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ site: true });
    expect(routes).toHaveBeenCalledTimes(1);
    expect(st.inputs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- /api/admin/deploy con d1

describe('d1: /api/admin/deploy', () => {
  it('GET sin hook: configured:false, source null, campos legacy en null', async () => {
    const res = await call(d1Config(), fakeStorage(), '/api/admin/deploy');
    expect(res.status).toBe(200);
    expectAdminHeaders(res);
    expect(await json(res)).toMatchObject({ success: true, configured: false, source: null, lastDeployAt: null, lastDeployStatus: null });
  });

  it('GET con secret: configured:true, source env, nunca la URL; lastDeploy de settings como campos legacy', async () => {
    const st = fakeStorage();
    st.settings.lastDeploy = { at: '2026-01-02T03:04:05.000Z', ok: true, status: 200 };
    const res = await call(d1Config(), st, '/api/admin/deploy', { env: { DEPLOY_HOOK_URL: HOOK_URL } });
    const text = await res.text();
    expect(text).not.toContain(HOOK_SECRET_PART);
    expect(text).not.toContain('hooks.example.test');
    expect(JSON.parse(text)).toMatchObject({
      success: true,
      configured: true,
      source: 'env',
      lastDeployAt: '2026-01-02T03:04:05.000Z',
      lastDeployStatus: 200,
    });
  });

  it("lastDeploy sin status y fallido => lastDeployStatus 'network_error'", async () => {
    const st = fakeStorage();
    st.settings.lastDeploy = { at: '2026-01-02T03:04:05.000Z', ok: false };
    expect((await json(await call(d1Config(), st, '/api/admin/deploy'))).lastDeployStatus).toBe('network_error');
  });

  it('un deployHookUrl en settings nunca cuenta como configurado', async () => {
    const st = fakeStorage();
    st.settings.deployHookUrl = HOOK_URL;
    const text = await (await call(d1Config(), st, '/api/admin/deploy')).text();
    expect(JSON.parse(text).configured).toBe(false);
    expect(text).not.toContain(HOOK_SECRET_PART);
  });

  it.each(['deployHookUrl', 'hookUrl', 'url', 'deploy_hook_url'])('POST con %s => 403 panel_hook_disabled, nada guardado', async (field) => {
    const st = fakeStorage();
    const hook = mockHook('ok');
    const res = await call(d1Config(), st, '/api/admin/deploy', {
      body: { [field]: 'https://hooks.example.test/otro', trigger: true },
      env: { DEPLOY_HOOK_URL: HOOK_URL },
    });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('panel_hook_disabled');
    expect(st.settingsPatches).toHaveLength(0);
    expect(hook.calls).toHaveLength(0);
  });

  it('POST trigger:true sin secret => 400 not_configured', async () => {
    const hook = mockHook('ok');
    const res = await call(d1Config(), fakeStorage(), '/api/admin/deploy', { body: { trigger: true } });
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.code).toBe('not_configured');
    expect(body.configured).toBe(false);
    expect(hook.calls).toHaveLength(0);
  });

  it('POST trigger:true => 200 con redeployStatus, lastDeployAt/lastDeployStatus y estado guardado en settings', async () => {
    const st = fakeStorage();
    const hook = mockHook('ok');
    const res = await call(d1Config(), st, '/api/admin/deploy', { body: { trigger: true }, env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(HOOK_SECRET_PART);
    const body = JSON.parse(text) as Json;
    expect(body).toMatchObject({ success: true, configured: true, redeployTriggered: true, redeployStatus: 200, lastDeployStatus: 200 });
    expect(typeof body.message).toBe('string');
    expect(hook.calls).toHaveLength(1);
    expect(st.settings.lastDeploy).toEqual({ at: body.lastDeployAt, ok: true, status: 200 });
    // GET posterior refleja el estado guardado.
    const after = await json(await call(d1Config(), st, '/api/admin/deploy', { env: { DEPLOY_HOOK_URL: HOOK_URL } }));
    expect(after.lastDeployAt).toBe(body.lastDeployAt);
    expect(after.lastDeployStatus).toBe(200);
  });

  it('POST trigger:true con hook caído => 502 deploy_failed con redeployStatus, sin filtrar la URL', async () => {
    const st = fakeStorage();
    mockHook('fail');
    const res = await call(d1Config(), st, '/api/admin/deploy', { body: { trigger: true }, env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain(HOOK_SECRET_PART);
    expect(JSON.parse(text)).toMatchObject({ success: false, code: 'deploy_failed', redeployStatus: 500, lastDeployStatus: 500 });
    expect(st.settings.lastDeploy).toMatchObject({ ok: false, status: 500 });
  });

  it("POST trigger:true con error de red => redeployStatus 'network_error' sin err.message", async () => {
    const st = fakeStorage();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error(`connect failed ${HOOK_URL}`);
    });
    const res = await call(d1Config(), st, '/api/admin/deploy', { body: { trigger: true }, env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain(HOOK_SECRET_PART);
    expect(JSON.parse(text).redeployStatus).toBe('network_error');
  });

  it('POST con body mayor a 16 KiB => 413 sin disparar', async () => {
    const hook = mockHook('ok');
    const res = await call(d1Config(), fakeStorage(), '/api/admin/deploy', {
      body: { trigger: true, pad: 'x'.repeat(17 * 1024) },
      env: { DEPLOY_HOOK_URL: HOOK_URL },
    });
    expect(res.status).toBe(413);
    expect((await json(res)).code).toBe('payload_too_large');
    expect(hook.calls).toHaveLength(0);
  });

  it('POST en stream sin content-length mayor a 16 KiB => 413', async () => {
    const hook = mockHook('ok');
    const bytes = new TextEncoder().encode(JSON.stringify({ trigger: true, pad: 'x'.repeat(17 * 1024) }));
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 1000));
        c.enqueue(bytes.slice(1000));
        c.close();
      },
    });
    const req = new Request(`${LOCAL}/api/admin/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: LOCAL },
      body: stream,
      // @ts-expect-error: duplex existe en workerd para bodies en stream
      duplex: 'half',
    });
    const ctx = createExecutionContext();
    const res = (await route(req, envWith({ ACCESS_DEV_BYPASS: 'true', DEPLOY_HOOK_URL: HOOK_URL }), ctx, {
      config: d1Config(),
      storage: fakeStorage(),
    }))!;
    expect(res.status).toBe(413);
    expect(hook.calls).toHaveLength(0);
  });

  it('POST sin trigger => estado, sin disparar', async () => {
    const hook = mockHook('ok');
    const res = await call(d1Config(), fakeStorage(), '/api/admin/deploy', { body: { trigger: false }, env: { DEPLOY_HOOK_URL: HOOK_URL } });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ success: true, configured: true, lastDeployAt: null });
    expect(hook.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- /api/public/data con d1

describe('d1: /api/public/data', () => {
  const items = [
    { id: 'a', name: 'Visible', hidden: false },
    { id: 'b', name: 'Oculto', hidden: true },
    { id: 'c', name: 'Papelera', deletedAt: '2026-01-01T00:00:00.000Z' },
  ];

  it('sin publicView: descarta ocultos y en papelera', async () => {
    const st = fakeStorage();
    st.publicResult = { data: { x: 1 }, products: { products: items } as ProductsDoc, extra: {}, source: 'd1' };
    const mappers = createReferenceMappers();
    const config = d1Config({}, { items: { ...mappers.items, publicView: undefined } });
    const res = await call(config, st, '/api/public/data');
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.products.products.map((p: Json) => p.id)).toEqual(['a']);
    expect(body.source).toBe('d1');
    expect(body.data).toEqual({ x: 1 });
  });

  it('con publicView: la vista del storage se respeta tal cual', async () => {
    const st = fakeStorage();
    const view = [{ id: 'a', name: 'Visible' }];
    st.publicResult = { data: { x: 1 }, products: { products: view }, extra: {}, source: 'd1' };
    const body = await json(await call(d1Config(), st, '/api/public/data'));
    expect(body.products.products).toEqual(view);
  });
});

// ---------------------------------------------------------------- r2-json intacto

describe('r2-json: mismas rutas, contrato sin cambios', () => {
  beforeEach(clearBucket);

  it('data devuelve rev (sin dataRev) y save responde el 200 clásico; el body con knownProducts no se interpreta', async () => {
    const v = VARIANTS.a;
    await seedSite(v);
    const site = createSite(v);
    const data = await site.adminData();
    expect(typeof data.rev).toBe('string');
    expect('dataRev' in data).toBe(false);
    expect(data.source).toBe('r2');
    const res = await site.save({ data: v.data, products: v.products, rev: data.rev, knownProducts: { x: 'y' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(Object.keys(body).sort()).toEqual(['success', 'savedAt', 'rev', 'deletedImages', 'deploy', 'hasDeployHook', 'redeployTriggered'].sort());
  });

  it('deploy r2-json: hookUrl/url en el body no dan 403 (sin cambio)', async () => {
    mockHook('ok');
    const site = createSite(VARIANTS.a, { env: { DEPLOY_HOOK_URL: HOOK_URL } });
    const res = await site.postJson('/api/admin/deploy', { hookUrl: 'https://hooks.example.test/x', url: 'x' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect('lastDeployAt' in body).toBe(false);
    expect(body.source).toBe('env');
  });
});
