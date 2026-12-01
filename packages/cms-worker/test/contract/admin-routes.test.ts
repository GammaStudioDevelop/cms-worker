// v0.3.0: adminRoutes (rutas admin internas desactivables) + identity en `routes`.
import { beforeEach, describe, expect, it } from 'vitest';
import { validateConfig } from '../../src/config';
import type { CmsConfig, CmsRouteHelpers, CmsRoutesHandler } from '../../src/index';
import { VARIANTS, clearBucket, createSite, expectJsonError, seedSite, type Json } from '../helpers/contract';

const siteA = VARIANTS.a;

interface Seen {
  path: string;
  method: string;
  identity: CmsRouteHelpers['identity'];
  hasIdentityKey: boolean;
}

/** routes que atiende todo lo que le llega y registra lo que vio. */
function recorder(seen: Seen[], opts: { nullFor?: string[] } = {}): CmsRoutesHandler {
  return async (request, _env, _ctx, h) => {
    const { pathname } = new URL(request.url);
    seen.push({ path: pathname, method: request.method, identity: h.identity, hasIdentityKey: 'identity' in h });
    if (opts.nullFor?.includes(pathname)) return null;
    if (request.method === 'POST' && request.body) await request.text();
    // Un header CORS que la librería tiene que quitar en admin.
    return h.jsonOk({ site: true, path: pathname }, { headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=60' } });
  };
}

const withRoutes = (seen: Seen[], extra: Partial<CmsConfig> = {}, opts?: { nullFor?: string[] }) =>
  createSite(siteA, { config: (c) => ({ ...c, routes: recorder(seen, opts), ...extra }) });

beforeEach(clearBucket);

describe('adminRoutes: default sin cambios', () => {
  it('sin la opción, data/save siguen siendo internas y routes no se llama', async () => {
    await seedSite(siteA);
    const seen: Seen[] = [];
    const site = withRoutes(seen);
    const data = await site.adminData();
    expect(data.success).toBe(true);
    expect(data.source).toBeDefined();
    expect(seen).toEqual([]);
  });

  it('adminRoutes con todas en true = default', async () => {
    await seedSite(siteA);
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: { data: true, save: true, deploy: true, images: true, upload: true } });
    expect((await site.adminData()).source).toBeDefined();
    expect(seen).toEqual([]);
  });
});

describe('adminRoutes: rutas desactivadas van a routes', () => {
  const all = { data: false, save: false, deploy: false, images: false, upload: false } as const;

  it.each([
    ['GET', '/api/admin/data'],
    ['POST', '/api/admin/save'],
    ['GET', '/api/admin/deploy'],
    ['POST', '/api/admin/deploy'],
    ['GET', '/api/admin/images'],
    ['POST', '/api/admin/upload'],
  ])('%s %s => routes del sitio, con headers admin', async (method, path) => {
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: all });
    const res =
      method === 'GET' ? await site.get(path) : await site.call(path, { method, headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).site).toBe(true);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ path, method });
  });

  it('solo se desactiva la indicada: data off, save sigue interna', async () => {
    await seedSite(siteA);
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: { data: false } });
    expect(((await site.adminData()) as Json).site).toBe(true);
    const save = await site.save({ data: { a: 1 } });
    expect(save.status).toBe(200);
    expect(((await save.json()) as Json).rev).toBeDefined();
    expect(seen.map((s) => s.path)).toEqual(['/api/admin/data']);
  });

  it('desactivada y routes devuelve null => 404 JSON con headers admin', async () => {
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: { data: false } }, { nullFor: ['/api/admin/data'] });
    const res = await site.get('/api/admin/data');
    await expectJsonError(res, 404, 'not_found');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('desactivada sin routes => 404 JSON', async () => {
    const site = createSite(siteA, { config: (c) => ({ ...c, adminRoutes: { deploy: false } }) });
    await expectJsonError(await site.get('/api/admin/deploy'), 404, 'not_found');
  });

  it('el método lo decide el sitio (sin 405 de la librería): DELETE /api/admin/data llega a routes', async () => {
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: { data: false } });
    const res = await site.call('/api/admin/data', { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(seen[0]).toMatchObject({ method: 'DELETE' });
  });

  it('OPTIONS sigue siendo 405 JSON sin ACAO y no llega a routes', async () => {
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: all });
    const res = await site.call('/api/admin/save', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    await expectJsonError(res, 405, 'method_not_allowed');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(seen).toEqual([]);
  });

  it('una ruta interna activa conserva su 405 propio', async () => {
    const seen: Seen[] = [];
    const site = withRoutes(seen, { adminRoutes: { data: false } });
    const res = await site.get('/api/admin/save');
    await expectJsonError(res, 405, 'method_not_allowed');
    expect(seen).toEqual([]);
  });
});

describe('identity en routes', () => {
  it('bajo /api/admin/* con bypass => { devBypass: true } (sin email)', async () => {
    const seen: Seen[] = [];
    await withRoutes(seen).get('/api/admin/propia');
    expect(seen[0]!.identity).toEqual({ devBypass: true });
  });

  it('fuera de admin => sin identity (la clave no existe)', async () => {
    const seen: Seen[] = [];
    await withRoutes(seen).get('/api/propia', { auth: false });
    expect(seen[0]!.identity).toBeUndefined();
    expect(seen[0]!.hasIdentityKey).toBe(false);
  });

  it('en /api/public/* tampoco hay identity', async () => {
    const seen: Seen[] = [];
    await withRoutes(seen).get('/api/public/propia', { auth: false });
    expect(seen[0]!.hasIdentityKey).toBe(false);
  });
});

describe('validateConfig: adminRoutes y siteAdminCsrf', () => {
  const base = siteA.config;
  it.each([
    [{ adminRoutes: { foo: false } }, /adminRoutes\.foo no es una ruta conocida/],
    [{ adminRoutes: { data: 'no' } }, /adminRoutes\.data debe ser boolean/],
    [{ adminRoutes: [] }, /adminRoutes debe ser un objeto/],
    [{ siteAdminCsrf: 'loose' }, /siteAdminCsrf debe ser 'origin' o 'strict'/],
  ])('rechaza %j', (extra, msg) => {
    expect(() => validateConfig({ ...base, ...(extra as object) } as CmsConfig)).toThrow(msg);
  });

  it('acepta valores válidos', () => {
    expect(() => validateConfig({ ...base, adminRoutes: { data: false, upload: true }, siteAdminCsrf: 'strict' })).not.toThrow();
    expect(() => validateConfig({ ...base, siteAdminCsrf: 'origin' })).not.toThrow();
  });
});
