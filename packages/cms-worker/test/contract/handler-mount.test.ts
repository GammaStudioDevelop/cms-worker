import { env as baseEnv } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCmsHandler, createCmsWorker } from '../../src/index';
import type { CmsConfig, CmsEnv } from '../../src/index';
import { IMG, MIME, VARIANTS, clearBucket, seedImage, seedSite } from '../helpers/contract';

const assetsHits: string[] = [];
const ASSETS = {
  fetch: async (req: Request) => {
    assetsHits.push(new URL(req.url).pathname);
    return new Response('asset', { status: 200 });
  },
};

function envWith(extra: Record<string, unknown>): CmsEnv {
  return new Proxy(baseEnv as unknown as Record<string | symbol, unknown>, {
    get: (t, k) => (typeof k === 'string' && k in extra ? extra[k] : t[k]),
    has: (t, k) => (typeof k === 'string' && k in extra) || k in t,
  }) as unknown as CmsEnv;
}

const d1Config: CmsConfig = {
  site: { url: 'https://d1.example.test' },
  storage: { kind: 'd1' },
  access: { serviceTokens: 'reject' },
};

const call = (path: string, init: RequestInit = {}, host = 'http://localhost') =>
  new Request(`${host}${path}`, init);

beforeEach(async () => {
  assetsHits.length = 0;
  await clearBucket();
});

describe('createCmsHandler (montaje en el router del sitio)', () => {
  it('valida la config al crearlo', () => {
    expect(() => createCmsHandler({} as CmsConfig)).toThrow(/CmsConfig invalida/);
  });

  it('devuelve null fuera de las rutas del CMS y nunca llama a ASSETS', async () => {
    const h = createCmsHandler(VARIANTS.a.config);
    const res = await h.handle(call('/producto/x'), envWith({ ASSETS }), createExecutionContext());
    expect(res).toBeNull();
    expect(assetsHits).toEqual([]);
  });

  it('imagen ausente => 404 JSON, sin fallthrough a ASSETS', async () => {
    const h = createCmsHandler(VARIANTS.a.config);
    const res = await h.handle(call('/images/nope.webp'), envWith({ ASSETS }), createExecutionContext());
    expect(res?.status).toBe(404);
    expect(assetsHits).toEqual([]);
  });

  it('protectAdminPages con sesión: devuelve null (el sitio sirve la página)', async () => {
    const h = createCmsHandler({ ...VARIANTS.a.config, protectAdminPages: true });
    const ok = await h.handle(call('/admin'), envWith({ ASSETS, ACCESS_DEV_BYPASS: 'true' }), createExecutionContext());
    expect(ok).toBeNull();
    const denied = await h.handle(call('/admin', {}, 'https://site.example.test'), envWith({ ASSETS }), createExecutionContext());
    expect(denied?.status).toBe(403);
    expect(assetsHits).toEqual([]);
  });

  it('admin: 200 con bypass, no-store y sin ACAO', async () => {
    await seedSite(VARIANTS.a);
    const h = createCmsHandler(VARIANTS.a.config);
    const res = await h.handle(call('/api/admin/data'), envWith({ ACCESS_DEV_BYPASS: 'true' }), createExecutionContext());
    expect(res?.status).toBe(200);
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(res?.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('admin sin sesión => 401 JSON no-store', async () => {
    const h = createCmsHandler(VARIANTS.a.config);
    const res = await h.handle(call('/api/admin/data', {}, 'https://site.example.test'), envWith({}), createExecutionContext());
    expect(res?.status).toBe(401);
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(((await res!.json()) as { success: boolean }).success).toBe(false);
  });

  it('/api/* desconocida => 404 JSON (nunca null)', async () => {
    const h = createCmsHandler(VARIANTS.a.config);
    const res = await h.handle(call('/api/otra'), envWith({}), createExecutionContext());
    expect(res?.status).toBe(404);
  });
});

describe('storage perezoso', () => {
  it('con storage d1 (aún sin implementar) las rutas de imágenes funcionan', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const h = createCmsHandler(d1Config);
    const env = envWith({ ACCESS_DEV_BYPASS: 'true' });
    const res = await h.handle(call('/api/admin/images'), env, createExecutionContext());
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as { images: { name: string }[] };
    expect(body.images.map((i) => i.name)).toEqual(['a.webp']);
  });

  it('con storage d1 sin implementar, /api/admin/data => 500 JSON no-store sin filtrar el error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = createCmsHandler(d1Config);
    const res = await h.handle(call('/api/admin/data'), envWith({ ACCESS_DEV_BYPASS: 'true' }), createExecutionContext());
    expect(res?.status).toBe(500);
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(await res!.text()).not.toContain('not implemented');
  });

  it('createCmsWorker también crea el storage al primer uso', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const w = createCmsWorker(d1Config);
    const res = await w.fetch(call('/api/admin/images'), envWith({ ACCESS_DEV_BYPASS: 'true' }), createExecutionContext());
    expect(res.status).toBe(200);
  });
});

describe('rechazos tempranos descartan el body', () => {
  const body = () => new Blob(['x'.repeat(1024)]);

  it.each([
    ['401 sin sesión', 'https://site.example.test', {}, 401],
    ['403 sin Origin', 'http://localhost', { ACCESS_DEV_BYPASS: 'true' }, 403],
  ] as const)('%s', async (_n, host, extra, status) => {
    const h = createCmsHandler(VARIANTS.a.config);
    const req = new Request(`${host}/api/admin/save`, { method: 'POST', body: body(), headers: { 'content-type': 'application/json' } });
    const res = await h.handle(req, envWith(extra), createExecutionContext());
    expect(res?.status).toBe(status);
    expect(req.bodyUsed).toBe(true);
  });
});

describe('respuestas de la librería que no leen el body también lo descartan', () => {
  const body = () => new Blob(['x'.repeat(1024)]);
  const authed = { ACCESS_DEV_BYPASS: 'true' };

  it.each([
    ['404 ruta admin desconocida', '/api/admin/nope', 'application/json', 404],
    ['405 método no permitido', '/api/admin/images', 'application/json', 405],
    ['415 upload no multipart', '/api/admin/upload', 'application/json', 415],
  ] as const)('%s', async (_n, path, ct, status) => {
    const h = createCmsHandler(VARIANTS.a.config);
    const req = new Request(`http://localhost${path}`, { method: 'POST', body: body(), headers: { 'content-type': ct, origin: 'http://localhost' } });
    const res = await h.handle(req, envWith(authed), createExecutionContext());
    expect(res?.status).toBe(status);
    expect(req.bodyUsed).toBe(true);
  });
});
