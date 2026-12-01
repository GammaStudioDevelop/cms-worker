// Seguridad v0.3.0 (hallazgos de la revisión): limpieza de variantes (M1), originales de distinto
// formato con el mismo base (M2), caché con overwrite (M3), env congelado (L1), bindings efectivos
// (L2), overwrite de .jpeg legado (L3), páginas /admin con mayúsculas/encoding (L4), cron del handler.
import { env as baseEnv } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCmsHandler, createCmsWorker } from '../../src/index';
import type { CmsConfig, CmsEnv } from '../../src/index';
import { validateConfig } from '../../src/config';
import { deleteUnreferencedImages } from '../../src/core/images';
import { IMG, MIME, VARIANTS, clearBucket, createSite, listKeys, seedImage } from '../helpers/contract';
import type { Json } from '../helpers/contract';

const env = baseEnv as unknown as CmsEnv;
const suffixes = ['-w600', '-w1200'];
const cfgWith = (images: NonNullable<CmsConfig['images']>): CmsConfig => ({ ...VARIANTS.a.config, images: { prefix: '/images/', ...images } });

beforeEach(() => clearBucket());

/* ------------------------------------------------------------------ M1 */

describe('M1: la limpieza no borra variantes de un original que sigue en uso', () => {
  const del = cfgWith({ variants: { suffixes, deleteWithOriginal: true } });

  it('sin deleteWithOriginal (default) nunca borra variantes', async () => {
    await seedImage('images/banner.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/banner-w600.webp', IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, cfgWith({ variants: { suffixes } }), ['images/banner.jpg'], new Set());
    expect(out).toEqual(['images/banner.jpg']);
    expect(await listKeys('images/')).toEqual(['images/banner-w600.webp']);
  });

  it('(1) foo.png sigue referenciado: borrar foo.jpg no borra foo-w600/1200', async () => {
    for (const k of ['images/foo.jpg', 'images/foo.png']) await seedImage(k, IMG.jpeg, MIME.jpeg);
    for (const k of ['images/foo-w600.webp', 'images/foo-w1200.webp']) await seedImage(k, IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, del, ['images/foo.jpg'], new Set(['images/foo.png']));
    expect(out).toEqual(['images/foo.jpg']);
  });

  it('(1b) foo.png existe en R2 aunque no esté referenciado: tampoco se borran', async () => {
    await seedImage('images/foo.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/foo.png', IMG.png, MIME.png);
    await seedImage('images/foo-w600.webp', IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, del, ['images/foo.jpg'], new Set());
    expect(out).toEqual(['images/foo.jpg']);
  });

  it('(1c) si los dos originales se borran en la misma limpieza, las variantes sí se borran', async () => {
    await seedImage('images/foo.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/foo.png', IMG.png, MIME.png);
    await seedImage('images/foo-w600.webp', IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, del, ['images/foo.jpg', 'images/foo.png'], new Set());
    expect(out.sort()).toEqual(['images/foo-w600.webp', 'images/foo.jpg', 'images/foo.png']);
  });

  it('(2) rootFallback: borrar foo.jpg de la raíz no borra variantes de images/foo.webp referenciado', async () => {
    const cfg = cfgWith({ rootFallback: true, variants: { suffixes, deleteWithOriginal: true } });
    await seedImage('foo.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/foo.webp', IMG.webp, MIME.webp);
    await seedImage('images/foo-w600.webp', IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, cfg, ['foo.jpg'], new Set(['images/foo.webp']));
    expect(out).toEqual(['foo.jpg']);
    expect(await listKeys('images/')).toContain('images/foo-w600.webp');
  });

  it('(2b) y al revés: original en el prefijo borrado, legado en la raíz sigue => no borra', async () => {
    const cfg = cfgWith({ rootFallback: true, variants: { suffixes, deleteWithOriginal: true } });
    await seedImage('foo.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/foo.webp', IMG.webp, MIME.webp);
    await seedImage('images/foo-w600.webp', IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, cfg, ['images/foo.webp'], new Set());
    expect(out).toEqual(['images/foo.webp']);
  });

  it('(3) una variante referenciada en los datos nunca se borra', async () => {
    await seedImage('images/banner.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/banner-w600.webp', IMG.webp, MIME.webp);
    const out = await deleteUnreferencedImages(env, del, ['images/banner.jpg'], new Set(['images/banner-w600.webp']));
    expect(out).toEqual(['images/banner.jpg']);
  });
});

/* ------------------------------------------------------------------ M2 */

describe('M2: con variants, un base con original de otro formato cuenta como ocupado', () => {
  const site = (images: NonNullable<CmsConfig['images']>) =>
    createSite(VARIANTS.a, { config: (c) => ({ ...c, images: { ...c.images, ...images } }) });
  const up = async (s: ReturnType<typeof site>, bytes: Uint8Array, filename: string) =>
    (await (await s.upload({ bytes, filename })).json()) as Json;

  it('sin overwrite: foo.jpg existe => foo.png va con sufijo', async () => {
    await seedImage('images/foo.jpg', IMG.jpeg, MIME.jpeg);
    const r = await up(site({ variants: { suffixes } }), IMG.png, 'foo.png');
    expect(r.name).toMatch(/^foo-[a-z0-9]+\.png$/);
  });

  it('con overwrite: foo.jpg existe => foo.webp no reemplaza, va con sufijo y replaced:false', async () => {
    await seedImage('images/foo.jpg', IMG.jpeg, MIME.jpeg);
    const r = await up(site({ overwrite: true, variants: { suffixes } }), IMG.webp, 'foo.webp');
    expect(r.replaced).toBe(false);
    expect(r.name).toMatch(/^foo-[a-z0-9]+\.webp$/);
    expect(await listKeys('images/')).toContain('images/foo.jpg');
  });

  it('con overwrite y mismo formato: reemplaza', async () => {
    await seedImage('images/foo.webp', IMG.webp, MIME.webp);
    const r = await up(site({ overwrite: true, variants: { suffixes } }), IMG.webp, 'foo.webp');
    expect(r).toMatchObject({ name: 'foo.webp', replaced: true });
  });

  it('rootFallback: un legado foo.jpg en la raíz también ocupa el base', async () => {
    await seedImage('foo.jpg', IMG.jpeg, MIME.jpeg);
    const r = await up(site({ rootFallback: true, overwrite: true, variants: { suffixes } }), IMG.webp, 'foo.webp');
    expect(r.replaced).toBe(false);
    expect(r.name).toMatch(/^foo-[a-z0-9]+\.webp$/);
  });

  it('el AVIF del Hero (no es extensión de origen) sigue usando el mismo base que su WebP', async () => {
    await seedImage('images/hero_1.webp', IMG.webp, MIME.webp);
    const r = await up(site({ overwrite: true, variants: { suffixes } }), IMG.avif, 'hero_1.avif');
    expect(r.name).toBe('hero_1.avif');
  });

  it('sin variants: foo.png convive con foo.jpg como hoy', async () => {
    await seedImage('images/foo.jpg', IMG.jpeg, MIME.jpeg);
    const r = await up(site({}), IMG.png, 'foo.png');
    expect(r.name).toBe('foo.png');
  });
});

/* ------------------------------------------------------------------ M3 */

describe('M3: Cache-Control y 304 con overwrite', () => {
  it('sin overwrite: immutable 1 año, sin 304 (como hoy)', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const s = createSite(VARIANTS.a);
    const res = await s.get('/images/a.webp');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const again = await s.get('/images/a.webp', { headers: { 'If-None-Match': res.headers.get('etag')! } });
    expect(again.status).toBe(200);
  });

  it('con overwrite: max-age=300 must-revalidate, ETag y 304 con If-None-Match', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const s = createSite(VARIANTS.a, { config: (c) => ({ ...c, images: { ...c.images, overwrite: true } }) });
    const res = await s.get('/images/a.webp');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');
    const etag = res.headers.get('etag')!;
    expect(etag).toBeTruthy();

    for (const inm of [etag, `W/${etag}`, `"otro", ${etag}`, '*']) {
      const r = await s.get('/images/a.webp', { headers: { 'If-None-Match': inm } });
      expect(r.status).toBe(304);
      expect(r.headers.get('etag')).toBe(etag);
      expect(r.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');
      expect(await r.text()).toBe('');
    }
    const head = await s.call('/images/a.webp', { method: 'HEAD' });
    expect(head.headers.get('cache-control')).toBe('public, max-age=300, must-revalidate');

    // Tras reemplazar, el ETag viejo ya no da 304.
    const other = IMG.webp.slice();
    other[other.length - 1] = other[other.length - 1]! ^ 0xff;
    await s.upload({ bytes: other, filename: 'a.webp' });
    const after = await s.get('/images/a.webp', { headers: { 'If-None-Match': etag } });
    expect(after.status).toBe(200);
    expect(new Uint8Array(await after.arrayBuffer())).toEqual(other);
  });
});

/* ------------------------------------------------------------------ L1 */

describe('L1: envView con env congelado', () => {
  const frozen = () =>
    Object.freeze({
      CMS_BUCKET: baseEnv.BUCKET,
      BUCKET: baseEnv.BUCKET,
      ACCESS_AUD: 'a',
      ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com',
      ASSETS: { fetch: async () => new Response('asset') },
    }) as unknown as CmsEnv;

  it('handler (oculta ASSETS) no rompe invariantes del Proxy', async () => {
    const h = createCmsHandler(VARIANTS.a.config);
    const res = await h.handle(new Request('http://localhost/images/nope.webp'), frozen(), createExecutionContext());
    expect(res?.status).toBe(404);
  });

  it('bindings + env congelado: ownKeys/has/descriptor coherentes', async () => {
    let seen: Json = {};
    const h = createCmsHandler({
      ...VARIANTS.a.config,
      bindings: { bucket: 'CMS_BUCKET' },
      routes: async (_r, e, _c, helpers) => {
        seen = {
          keys: Object.keys(e).sort(),
          hasAssets: 'ASSETS' in e,
          hasBucket: 'BUCKET' in e,
          desc: Object.getOwnPropertyDescriptor(e, 'BUCKET')?.value === baseEnv.BUCKET,
          spread: Object.keys({ ...e }).includes('ASSETS'),
        };
        return helpers.jsonOk({});
      },
    });
    const req = new Request('https://site.example.test/propia');
    const res = await h.handle(req, frozen(), createExecutionContext());
    expect(res?.status).toBe(200);
    expect(seen).toEqual({
      keys: ['ACCESS_AUD', 'ACCESS_TEAM_DOMAIN', 'BUCKET', 'CMS_BUCKET'],
      hasAssets: false,
      hasBucket: true,
      desc: true,
      spread: false,
    });
  });

  it('createCmsWorker con env congelado y bindings sirve imágenes', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const e = Object.freeze({ CMS_BUCKET: baseEnv.BUCKET }) as unknown as CmsEnv;
    const w = createCmsWorker({ ...VARIANTS.a.config, bindings: { bucket: 'CMS_BUCKET' } });
    expect((await w.fetch(new Request('http://localhost/images/a.webp'), e, createExecutionContext())).status).toBe(200);
  });
});

/* ------------------------------------------------------------------ L2 */

describe('L2: unicidad de bindings contando los defaults', () => {
  it.each([[{ db: 'BUCKET' }], [{ bucket: 'CACHE' }], [{ kv: 'DB' }], [{ bucket: 'X', db: 'X' }]])('rechaza %j', (bindings) => {
    expect(() => validateConfig({ ...VARIANTS.a.config, bindings })).toThrow(/mismo binding/);
  });
  it('acepta intercambios sin choque', () => {
    expect(() => validateConfig({ ...VARIANTS.a.config, bindings: { bucket: 'DB2', db: 'BUCKET2' } })).not.toThrow();
  });
});

/* ------------------------------------------------------------------ L3 */

describe('L3: overwrite respeta la extensión .jpeg pedida', () => {
  it('foo.jpeg existente se reemplaza en images/foo.jpeg', async () => {
    await seedImage('images/foo.jpeg', IMG.jpeg, MIME.jpeg);
    const s = createSite(VARIANTS.a, { config: (c) => ({ ...c, images: { ...c.images, overwrite: true } }) });
    const r = (await (await s.upload({ bytes: IMG.jpeg, filename: 'foo.jpeg' })).json()) as Json;
    expect(r).toMatchObject({ key: 'images/foo.jpeg', name: 'foo.jpeg', replaced: true, contentType: MIME.jpeg });
    expect(await listKeys('images/')).toEqual(['images/foo.jpeg']);
    const served = await s.get('/images/foo.jpeg');
    expect(served.headers.get('content-type')).toBe(MIME.jpeg);
  });

  it('con variants y foo.jpg existente, pedir foo.jpeg no crea un segundo original (sufijo)', async () => {
    await seedImage('images/foo.jpg', IMG.jpeg, MIME.jpeg);
    const s = createSite(VARIANTS.a, { config: (c) => ({ ...c, images: { ...c.images, overwrite: true, variants: { suffixes } } }) });
    const r = (await (await s.upload({ bytes: IMG.jpeg, filename: 'foo.jpeg' })).json()) as Json;
    expect(r.replaced).toBe(false);
    expect(r.name).toMatch(/^foo-[a-z0-9]+\.jpg$/);
  });
});

/* ------------------------------------------------------------------ L4 */

describe('L4: protectAdminPages con mayúsculas y percent-encoding', () => {
  it.each(['/ADMIN', '/Admin/x', '/%61dmin', '/%41DMIN/', '/admin%2Fx'])('%s sin sesión => 403', async (path) => {
    const h = createCmsHandler({ ...VARIANTS.a.config, protectAdminPages: true });
    const res = await h.handle(new Request(`https://site.example.test${path}`), env, createExecutionContext());
    expect(res?.status).toBe(403);
  });

  it('encoding roto no lanza (se compara crudo)', async () => {
    const h = createCmsHandler({ ...VARIANTS.a.config, protectAdminPages: true });
    const res = await h.handle(new Request('https://site.example.test/ADMIN/%E0'), env, createExecutionContext());
    expect(res?.status).toBe(403);
  });
});

/* ------------------------------------------------------------------ cron del handler */

describe('createCmsHandler().scheduled', () => {
  it('existe y sin módulos no hace nada', async () => {
    const h = createCmsHandler(VARIANTS.a.config);
    await expect(h.scheduled({} as ScheduledController, env, createExecutionContext())).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------------ I3 */

describe('I3: variantes con mayúsculas', () => {
  it('FOO-W600.WEBP cuenta como variante presente de FOO.jpg', async () => {
    await seedImage('images/FOO.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/FOO-W600.WEBP', IMG.webp, MIME.webp);
    const s = createSite(VARIANTS.a, { config: (c) => ({ ...c, images: { ...c.images, variants: { suffixes: ['-w600'] } } }) });
    const images = ((await (await s.get('/api/admin/images')).json()) as { images: Json[] }).images;
    expect(images.map((i) => i.name)).toEqual(['FOO.jpg']);
    expect(images[0]!.missingVariants).toBe(false);
  });
});
