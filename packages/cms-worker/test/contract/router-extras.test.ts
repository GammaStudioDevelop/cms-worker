import { beforeEach, describe, expect, it } from 'vitest';
import * as lib from '../../src/index';
import { validateConfig } from '../../src/config';
import { VARIANTS, clearBucket, createSite, putJson, type Json } from '../helpers/contract';

const siteA = VARIANTS.a;
const assets = {
  fetch: async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`, { status: 200 }),
};

beforeEach(clearBucket);

describe('C1: documento inexistente => null', () => {
  it('public y admin devuelven data/products null con bucket vacio', async () => {
    const site = createSite(siteA);
    const pub = (await (await site.get('/api/public/data', { auth: false })).json()) as Json;
    expect(pub.data).toBeNull();
    expect(pub.products).toBeNull();
    const adm = await site.adminData();
    expect(adm.data).toBeNull();
    expect(adm.products).toBeNull();
  });
});

describe('C2: fallthrough de imagenes a ASSETS', () => {
  it('imagen ausente en R2 cae a ASSETS', async () => {
    const res = await createSite(siteA, { env: { ASSETS: assets } }).get('/images/ig/a.jpg');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('asset:/images/ig/a.jpg');
  });

  it.each(['/images/data/data.json', '/images/private/settings.json', '/images/indexnow/k.txt', '/images/%2e%2e/x.png'])(
    'nunca para %s',
    async (path) => {
      await putJson('data/data.json', { a: 1 });
      const res = await createSite(siteA, { env: { ASSETS: assets } }).get(path, { auth: false });
      expect([400, 404]).toContain(res.status);
      expect(await res.text()).not.toContain('asset:');
    },
  );

  it('assetsFallback:false desactiva el fallthrough', async () => {
    const site = createSite(siteA, {
      env: { ASSETS: assets },
      config: (c) => ({ ...c, images: { ...c.images, assetsFallback: false } }),
    });
    expect((await site.get('/images/ig/a.jpg', { auth: false })).status).toBe(404);
  });
});

describe('C3: exports', () => {
  it('index exporta helpers para handlers del sitio', () => {
    for (const k of ['authenticate', 'checkCsrf', 'jsonOk', 'jsonError', 'withAdminHeaders'] as const) {
      expect(typeof lib[k]).toBe('function');
    }
  });
});

describe('C7: dataDefaults', () => {
  const withDefaults = () =>
    createSite(siteA, {
      config: (c) => ({ ...c, storage: { kind: 'r2-json', collections: ['products'], dataDefaults: { accessoryFilters: ['Cascos'], x: 1 } } }),
    });

  it('inyecta solo las claves que faltan (admin y public)', async () => {
    await putJson('data/data.json', { website: { n: 1 }, x: 5 });
    await putJson('data/products.json', { products: [] });
    const site = withDefaults();
    const adm = await site.adminData();
    expect(adm.data).toEqual({ website: { n: 1 }, x: 5, accessoryFilters: ['Cascos'] });
    const pub = (await (await site.get('/api/public/data', { auth: false })).json()) as Json;
    expect(pub.data).toEqual({ website: { n: 1 }, x: 5, accessoryFilters: ['Cascos'] });
  });
});

describe('protectAdminPages', () => {
  const NOAUTH = { ASSETS: assets, ACCESS_DEV_BYPASS: 'false' };
  const site = (env: Record<string, unknown> = { ASSETS: assets }) =>
    createSite(siteA, { env, config: (c) => ({ ...c, protectAdminPages: true }) });

  it('sin sesion -> 403', async () => {
    const res = await site(NOAUTH).get('/admin/cms');
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('asset:');
  });

  it('con sesion continua a ASSETS', async () => {
    const res = await site().get('/admin/cms');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('asset:/admin/cms');
  });

  it('por defecto (false) no protege', async () => {
    const res = await createSite(siteA, { env: NOAUTH }).get('/admin/cms');
    expect(res.status).toBe(200);
  });
});

describe('validateConfig: campos nuevos', () => {
  const base = siteA.config;
  it('acepta valores validos', () => {
    expect(() =>
      validateConfig({
        ...base,
        site: { ...base.site, redirectHosts: 'all' },
        images: { assetsFallback: false, absoluteUrls: false },
        protectAdminPages: true,
      }),
    ).not.toThrow();
  });
  it.each([
    { site: { url: 'https://a.test', redirectHosts: 'x' } },
    { images: { assetsFallback: 'si' } },
    { protectAdminPages: 1 },
    { storage: { kind: 'r2-json', dataDefaults: [] } },
  ])('rechaza %j', (patch) => {
    expect(() => validateConfig({ ...base, ...(patch as object) } as never)).toThrow();
  });
});

describe('validateConfig: opciones deprecadas en v0.2.0', () => {
  it('images.maxPixels y images.avifForHero se aceptan (sin efecto) aunque tengan valores raros', () => {
    expect(() => validateConfig({ ...siteA.config, images: { maxPixels: 1000, avifForHero: true } })).not.toThrow();
    expect(() => validateConfig({ ...siteA.config, images: { maxPixels: 1.5, avifForHero: false } })).not.toThrow();
  });
});

describe('limpieza de imagenes con URL absoluta (ownHosts)', () => {
  const key = (n: string) => `images/${n}`;
  async function run(imageUrl: string) {
    const { IMG, MIME, seedImage, seedSite, listKeys } = await import('../helpers/contract');
    const products = { products: [{ id: 'a', name: 'A', images: [imageUrl] }, { id: 'b', name: 'B', images: [] }] };
    await seedSite(siteA, { products });
    await seedImage(key('abs.webp'), IMG.webp, MIME.webp);
    const res = await createSite(siteA).save({ products: { products: [products.products[1]] } });
    expect(res.status).toBe(200);
    return listKeys('images/');
  }

  it('URL absoluta del propio sitio: borra la key', async () => {
    expect(await run('https://a.example.test/images/abs.webp')).not.toContain(key('abs.webp'));
  });

  it('URL de otro host: no borra', async () => {
    expect(await run('https://otro.example.org/images/abs.webp')).toContain(key('abs.webp'));
  });
});

describe('config.routes (rutas propias del sitio)', () => {
  const routes = async (req: Request, _env: unknown, _ctx: unknown, h: { jsonOk: (b?: Record<string, unknown>) => Response }) => {
    const p = new URL(req.url).pathname;
    if (p.startsWith('/api/admin/invitados')) return h.jsonOk({ method: req.method, admin: true });
    if (p.startsWith('/api/invitados/')) return h.jsonOk({ guest: true });
    return null;
  };
  const site = (env: Record<string, unknown> = {}) =>
    createSite(siteA, { env, config: (c) => ({ ...c, routes: routes as never }) });
  const NOAUTH = { ACCESS_DEV_BYPASS: 'false' };

  it('admin propia sin sesion -> 401 (no llega al handler)', async () => {
    expect((await site(NOAUTH).get('/api/admin/invitados')).status).toBe(401);
  });

  it('admin propia con sesion: pasa, no-store, sin CORS', async () => {
    const res = await site().get('/api/admin/invitados', { headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(((await res.json()) as Json).admin).toBe(true);
  });

  it('admin propia: POST con Origin ajeno -> 403; con Origin propio pasa', async () => {
    const bad = await site().postJson('/api/admin/invitados', {}, { origin: 'https://evil.example' });
    expect(bad.status).toBe(403);
    const ok = await site().postJson('/api/admin/invitados', {});
    expect(ok.status).toBe(200);
  });

  it('admin propia: ruta que el handler no atiende -> 404 JSON', async () => {
    expect((await site().get('/api/admin/otra')).status).toBe(404);
  });

  it('publica propia: /api/invitados/* la atiende el sitio; el resto sigue en 404 JSON', async () => {
    const res = await site().get('/api/invitados/abc', { auth: false });
    expect(((await res.json()) as Json).guest).toBe(true);
    expect((await site().get('/api/otra', { auth: false })).status).toBe(404);
  });

  it('las rutas de la libreria tienen prioridad', async () => {
    const res = await site().get('/api/admin/data');
    expect(((await res.json()) as Json).success).toBe(true);
  });
});
