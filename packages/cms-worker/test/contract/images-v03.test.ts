// Contrato v0.3.0: opciones opt-in de imágenes (overwrite, uploadFormats, variants) y bindings.
// Sin las opciones, todo queda como en v0.2.x (lo cubren el resto de los tests de contrato).
import { env as baseEnv } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCmsHandler, createCmsWorker } from '../../src/index';
import type { CmsConfig, CmsEnv } from '../../src/index';
import { validateConfig } from '../../src/config';
import { IMG, MIME, VARIANTS, clearBucket, createSite, expectJsonError, listKeys, seedImage } from '../helpers/contract';
import type { Json } from '../helpers/contract';

const siteWith = (images: NonNullable<CmsConfig['images']>, base = VARIANTS.a) =>
  createSite(base, { config: (c) => ({ ...c, images: { ...c.images, ...images } }) });

async function bytesOf(key: string): Promise<Uint8Array> {
  return new Uint8Array(await (await baseEnv.BUCKET.get(key))!.arrayBuffer());
}

beforeEach(() => clearBucket());

/* ------------------------------------------------------------------ overwrite */

describe('images.overwrite', () => {
  it('default (sin opción): la segunda subida no pisa y la respuesta no trae `replaced`', async () => {
    const site = createSite(VARIANTS.a);
    const r1 = (await (await site.upload({ bytes: IMG.webp, filename: 'foo.webp' })).json()) as Json;
    const r2 = (await (await site.upload({ bytes: IMG.webp, filename: 'foo.webp' })).json()) as Json;
    expect(r1.name).toBe('foo.webp');
    expect(r2.name).not.toBe('foo.webp');
    expect('replaced' in r1).toBe(false);
  });

  it('dos subidas de foo.webp => misma key, la segunda con replaced:true y el contenido nuevo', async () => {
    const site = siteWith({ overwrite: true });
    const res1 = await site.upload({ bytes: IMG.webp, filename: 'foo.webp' });
    expect(res1.status).toBe(200);
    const r1 = (await res1.json()) as Json;
    expect(r1).toMatchObject({ success: true, key: 'images/foo.webp', name: 'foo.webp', replaced: false });

    const other = IMG.webp.slice();
    other[other.length - 1] = other[other.length - 1]! ^ 0xff; // mismos magic bytes, contenido distinto
    const r2 = (await (await site.upload({ bytes: other, filename: 'foo.webp' })).json()) as Json;
    expect(r2).toMatchObject({ success: true, key: 'images/foo.webp', name: 'foo.webp', replaced: true, contentType: MIME.webp });
    expect(r2.url).toBe('http://localhost/images/foo.webp');
    expect(await listKeys('images/')).toEqual(['images/foo.webp']);
    expect(await bytesOf('images/foo.webp')).toEqual(other);
  });

  it('nombre sin extensión también reemplaza (la extensión la pone el formato real)', async () => {
    const site = siteWith({ overwrite: true });
    await seedImage('images/foo.webp', IMG.webp, MIME.webp);
    const r = (await (await site.upload({ bytes: IMG.webp, filename: 'foo' })).json()) as Json;
    expect(r).toMatchObject({ name: 'foo.webp', replaced: true });
  });

  it('jpg y jpeg valen para JPEG; se reemplaza la key con la extensión pedida', async () => {
    const site = siteWith({ overwrite: true });
    await seedImage('images/foto.jpg', IMG.jpeg, MIME.jpeg);
    const r = (await (await site.upload({ bytes: IMG.jpeg, filename: 'foto.jpg' })).json()) as Json;
    expect(r).toMatchObject({ name: 'foto.jpg', replaced: true });
    const r2 = (await (await site.upload({ bytes: IMG.jpeg, filename: 'foto.jpeg' })).json()) as Json;
    expect(r2).toMatchObject({ name: 'foto.jpeg', replaced: false });
  });

  it('extensión pedida distinta del formato real => no reemplaza nada (sufijo, replaced:false)', async () => {
    const site = siteWith({ overwrite: true });
    await seedImage('images/foo.png', IMG.png, MIME.png);
    await seedImage('images/foo.webp', IMG.webp, MIME.webp);
    // Pide foo.png pero manda WebP: ni foo.png (otro formato) ni foo.webp (no lo nombró) se tocan.
    const r = (await (await site.upload({ bytes: IMG.webp, filename: 'foo.png' })).json()) as Json;
    expect(r.replaced).toBe(false);
    expect(r.name).toMatch(/^foo-[a-z0-9]+\.webp$/);
    expect(await bytesOf('images/foo.png')).toEqual(IMG.png);
    expect(await bytesOf('images/foo.webp')).toEqual(IMG.webp);
  });

  it('nombre que el saneo altera (espacios, acentos, puntos) => no reemplaza', async () => {
    const site = siteWith({ overwrite: true });
    await seedImage('images/mi-foto.webp', IMG.webp, MIME.webp);
    for (const filename of ['mi foto.webp', 'mí-foto.webp', 'mi.foto.webp']) {
      const r = (await (await site.upload({ bytes: IMG.webp, filename })).json()) as Json;
      expect(r.replaced).toBe(false);
      expect(r.name).not.toBe('mi-foto.webp');
    }
    expect(await bytesOf('images/mi-foto.webp')).toEqual(IMG.webp);
  });

  it('variante del panel (foo-w600.webp) se sube y se reemplaza con su nombre exacto', async () => {
    const site = siteWith({ overwrite: true });
    const r1 = (await (await site.upload({ bytes: IMG.webp, filename: 'foo-w600.webp' })).json()) as Json;
    const r2 = (await (await site.upload({ bytes: IMG.webp, filename: 'foo-w600.webp' })).json()) as Json;
    expect(r1).toMatchObject({ key: 'images/foo-w600.webp', replaced: false });
    expect(r2).toMatchObject({ key: 'images/foo-w600.webp', replaced: true });
  });

  it('con prefijo /media/ la key queda bajo media/', async () => {
    const site = siteWith({ overwrite: true }, VARIANTS.c);
    await seedImage('media/foo.webp', IMG.webp, MIME.webp);
    const r = (await (await site.upload({ bytes: IMG.webp, filename: 'foo.webp' })).json()) as Json;
    expect(r).toMatchObject({ key: 'media/foo.webp', url: '/media/foo.webp', replaced: true });
  });

  it('nombre sin caracteres útiles: nombre generado, sin reemplazo', async () => {
    const site = siteWith({ overwrite: true });
    const r = (await (await site.upload({ bytes: IMG.webp, filename: '---' })).json()) as Json;
    expect(r.success).toBe(true);
    expect(r.replaced).toBe(false);
    expect(r.name).toMatch(/^foto-[a-z0-9]+\.webp$/);
  });

  it('removeBg cambia el formato a WebP: foo.png con overwrite no reemplaza foo.webp', async () => {
    const calls: string[] = [];
    const IMAGES = {
      input: () => ({
        transform: () => ({
          async output(o: { format: string }) {
            calls.push(o.format);
            return { image: () => new Blob([IMG.webp]).stream() };
          },
        }),
      }),
    };
    const site = createSite(VARIANTS.b, { config: (c) => ({ ...c, images: { ...c.images, overwrite: true } }), env: { IMAGES } });
    await seedImage('images/foo.webp', IMG.webp, MIME.webp);
    const form = new FormData();
    form.set('file', new Blob([IMG.png]));
    form.set('filename', 'foo.png');
    form.set('removeBg', '1');
    const r = (await (await site.postForm('/api/admin/upload', form)).json()) as Json;
    expect(calls).toEqual(['image/webp']);
    expect(r).toMatchObject({ backgroundRemoved: true, replaced: false });
    expect(r.name).toMatch(/^foo-[a-z0-9]+\.webp$/);
  });
});

/* ------------------------------------------------------------------ uploadFormats */

describe('images.uploadFormats', () => {
  it.each([
    ['png', IMG.png],
    ['jpeg', IMG.jpeg],
  ] as const)('%s fuera de la allowlist => 415 format_not_allowed y nada en R2', async (_f, bytes) => {
    const site = siteWith({ uploadFormats: ['webp', 'avif'] });
    const body = await expectJsonError(await site.upload({ bytes, filename: 'x' }), 415, 'format_not_allowed');
    expect(body.error).toContain('WEBP');
    expect(await listKeys()).toEqual([]);
  });

  it.each([
    ['webp', IMG.webp, 'x.webp'],
    ['avif', IMG.avif, 'x.avif'],
  ] as const)('%s dentro de la allowlist => 200', async (_f, bytes, name) => {
    const site = siteWith({ uploadFormats: ['webp', 'avif'] });
    const r = (await (await site.upload({ bytes, filename: 'x' })).json()) as Json;
    expect(r).toMatchObject({ success: true, name });
  });

  it('el formato sale de los magic bytes, no del nombre ni del type declarado', async () => {
    const site = siteWith({ uploadFormats: ['webp'] });
    await expectJsonError(await site.upload({ bytes: IMG.png, filename: 'x.webp', fileName: 'x.webp', type: MIME.webp }), 415, 'format_not_allowed');
  });

  it('no imagen sigue siendo 415 unsupported_media_type (antes que la allowlist)', async () => {
    const site = siteWith({ uploadFormats: ['webp'] });
    await expectJsonError(await site.upload({ bytes: new TextEncoder().encode('<svg/>'), filename: 'x' }), 415, 'unsupported_media_type');
  });

  it('sin la opción se aceptan los 4 formatos (como hoy)', async () => {
    const site = createSite(VARIANTS.a);
    for (const bytes of [IMG.png, IMG.jpeg, IMG.webp, IMG.avif]) {
      expect((await site.upload({ bytes, filename: 'x' })).status).toBe(200);
    }
  });
});

/* ------------------------------------------------------------------ variants */

describe('images.variants (listado)', () => {
  const variants = { suffixes: ['-w600', '-w1200'] };

  async function list(images: NonNullable<CmsConfig['images']>, base = VARIANTS.a): Promise<Json[]> {
    const res = await siteWith(images, base).get('/api/admin/images');
    expect(res.status).toBe(200);
    return ((await res.json()) as { images: Json[] }).images;
  }

  beforeEach(async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    await seedImage('images/a-w600.webp', IMG.webp, MIME.webp);
    await seedImage('images/a-w1200.webp', IMG.webp, MIME.webp);
    await seedImage('images/b.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/b-w600.webp', IMG.webp, MIME.webp);
    await seedImage('images/c.png', IMG.png, MIME.png);
    await seedImage('images/hero.avif', IMG.avif, MIME.avif);
  });

  it('oculta las variantes y marca missingVariants por imagen', async () => {
    const images = await list({ variants });
    const byName = Object.fromEntries(images.map((i) => [i.name, i]));
    expect(Object.keys(byName).sort()).toEqual(['a.webp', 'b.jpg', 'c.png', 'hero.avif']);
    expect(byName['a.webp']!.missingVariants).toBe(false);
    expect(byName['b.jpg']!.missingVariants).toBe(true);
    expect(byName['c.png']!.missingVariants).toBe(true);
    // AVIF no es extensión de origen: no lleva el campo (como el panel de referencia).
    expect('missingVariants' in byName['hero.avif']!).toBe(false);
    for (const i of images) expect(Object.keys(i).sort()).toEqual(expect.arrayContaining(['key', 'name', 'url', 'size', 'uploaded']));
  });

  it('sin la opción el listado queda igual que hoy (variantes visibles, sin missingVariants)', async () => {
    const images = await list({});
    expect(images.map((i) => i.name).sort()).toEqual(['a-w1200.webp', 'a-w600.webp', 'a.webp', 'b-w600.webp', 'b.jpg', 'c.png', 'hero.avif']);
    for (const i of images) expect('missingVariants' in i).toBe(false);
  });

  it('original legado en la raíz (rootFallback): sus variantes se buscan bajo el prefijo', async () => {
    await seedImage('root.jpg', IMG.jpeg, MIME.jpeg);
    await seedImage('images/root-w600.webp', IMG.webp, MIME.webp);
    await seedImage('images/root-w1200.webp', IMG.webp, MIME.webp);
    await seedImage('old-w600.webp', IMG.webp, MIME.webp); // variante en la raíz: se oculta igual
    const images = await list({ variants, rootFallback: true });
    const root = images.find((i) => i.name === 'root.jpg');
    expect(root).toMatchObject({ key: 'root.jpg', missingVariants: false });
    expect(images.some((i) => /-w(600|1200)\.webp$/.test(String(i.name)))).toBe(false);
  });

  it('extension y sourceExtensions configurables', async () => {
    const images = await list({ variants: { suffixes: ['-w600'], extension: 'webp', sourceExtensions: ['jpg'] } });
    const byName = Object.fromEntries(images.map((i) => [i.name, i]));
    expect(byName['b.jpg']!.missingVariants).toBe(false);
    expect('missingVariants' in byName['a.webp']!).toBe(false);
    // -w1200 ya no es sufijo de variante: a-w1200.webp se lista (y no es origen)
    expect(byName['a-w1200.webp']).toBeDefined();
  });

  it('un nombre que es solo el sufijo no cuenta como variante', async () => {
    await seedImage('images/-w600.webp', IMG.webp, MIME.webp);
    const images = await list({ variants });
    expect(images.some((i) => i.name === '-w600.webp')).toBe(true);
  });
});

/* ------------------------------------------------------------------ bindings */

describe('bindings', () => {
  /** Env con bindings renombrados: el R2 se llama CMS_BUCKET y no existe BUCKET. */
  function renamedEnv(extra: Record<string, unknown> = {}): CmsEnv {
    const own: Record<string, unknown> = { CMS_BUCKET: baseEnv.BUCKET, CACHE_KV: baseEnv.CACHE, BUCKET: undefined, CACHE: undefined, ...extra };
    return new Proxy(baseEnv as unknown as Record<string | symbol, unknown>, {
      get: (t, k) => (typeof k === 'string' && k in own ? own[k] : t[k]),
      has: (t, k) => (typeof k === 'string' && k in own ? own[k] !== undefined : k in t),
    }) as unknown as CmsEnv;
  }

  const cfg: CmsConfig = {
    site: { url: 'https://sitio-d1.example.test' },
    storage: { kind: 'd1' },
    access: { serviceTokens: 'reject' },
    images: { overwrite: true, uploadFormats: ['webp', 'avif'], variants: { suffixes: ['-w600', '-w1200'] } },
    bindings: { bucket: 'CMS_BUCKET', db: 'DB', kv: 'CACHE_KV' },
  };

  it('createCmsHandler usa CMS_BUCKET para listar, subir y servir', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const h = createCmsHandler(cfg);
    const env = renamedEnv({ ACCESS_DEV_BYPASS: 'true' });
    const list = await h.handle(new Request('http://localhost/api/admin/images'), env, createExecutionContext());
    expect(list?.status).toBe(200);
    expect(((await list!.json()) as { images: Json[] }).images.map((i) => i.name)).toEqual(['a.webp']);

    const form = new FormData();
    form.set('file', new Blob([IMG.webp]));
    form.set('filename', 'a.webp');
    const up = await h.handle(
      new Request('http://localhost/api/admin/upload', { method: 'POST', body: form, headers: { Origin: 'http://localhost' } }),
      env,
      createExecutionContext(),
    );
    expect(up?.status).toBe(200);
    expect(await up!.json()).toMatchObject({ key: 'images/a.webp', replaced: true });

    const img = await h.handle(new Request('http://localhost/images/a.webp'), env, createExecutionContext());
    expect(img?.status).toBe(200);
  });

  it('createCmsWorker también aplica el mapeo', async () => {
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    const w = createCmsWorker(cfg);
    const res = await w.fetch(new Request('http://localhost/images/a.webp'), renamedEnv(), createExecutionContext());
    expect(res.status).toBe(200);
  });

  it('sin la opción usa BUCKET (como hoy): con un env sin BUCKET falla con 500', async () => {
    const { bindings: _b, ...noBindings } = cfg;
    const h = createCmsHandler(noBindings);
    const origError = console.error;
    console.error = () => {};
    try {
      const res = await h.handle(new Request('http://localhost/api/admin/images', {}), renamedEnv({ ACCESS_DEV_BYPASS: 'true' }), createExecutionContext());
      expect(res?.status).toBe(500);
    } finally {
      console.error = origError;
    }
  });

  it('las rutas propias del sitio reciben el env con el alias y con los nombres originales', async () => {
    let seen: { bucket: boolean; own: boolean } | null = null;
    const h = createCmsHandler({
      ...cfg,
      routes: async (_r, env, _c, helpers) => {
        seen = { bucket: env.BUCKET === baseEnv.BUCKET, own: env.CMS_BUCKET === baseEnv.BUCKET };
        return helpers.jsonOk({});
      },
    });
    const res = await h.handle(new Request('http://localhost/api/admin/propia'), renamedEnv({ ACCESS_DEV_BYPASS: 'true' }), createExecutionContext());
    expect(res?.status).toBe(200);
    expect(seen).toEqual({ bucket: true, own: true });
  });
});

/* ------------------------------------------------------------------ validateConfig */

describe('validateConfig: opciones v0.3.0', () => {
  const base = VARIANTS.a.config;
  const ok = (patch: Partial<CmsConfig>) => expect(() => validateConfig({ ...base, ...patch })).not.toThrow();
  const bad = (patch: unknown, msg: RegExp) => expect(() => validateConfig({ ...base, ...(patch as object) } as CmsConfig)).toThrow(msg);

  it('acepta las opciones válidas', () => {
    ok({ images: { overwrite: true, uploadFormats: ['webp', 'avif'], variants: { suffixes: ['-w600', '-w1200'] } } });
    ok({ images: { variants: { suffixes: ['_thumb'], extension: 'avif', sourceExtensions: ['jpg', 'png'] } } });
    ok({ bindings: { bucket: 'CMS_BUCKET', db: 'DB', kv: 'CACHE_KV' } });
    ok({ bindings: {} });
  });

  it.each([
    [{ images: { overwrite: 'yes' } }, /images\.overwrite/],
    [{ images: { uploadFormats: [] } }, /images\.uploadFormats/],
    [{ images: { uploadFormats: ['gif'] } }, /images\.uploadFormats/],
    [{ images: { uploadFormats: 'webp' } }, /images\.uploadFormats/],
    [{ images: { variants: { suffixes: [] } } }, /images\.variants\.suffixes/],
    [{ images: { variants: { suffixes: ['-w600/../x'] } } }, /images\.variants\.suffixes/],
    [{ images: { variants: { suffixes: ['.w600'] } } }, /images\.variants\.suffixes/],
    [{ images: { variants: { suffixes: ['-a', '-a'] } } }, /repetidos/],
    [{ images: { variants: { suffixes: ['-a'], extension: 'gif' } } }, /images\.variants\.extension/],
    [{ images: { variants: { suffixes: ['-a'], sourceExtensions: ['.jpg'] } } }, /sourceExtensions/],
    [{ bindings: { bucket: 'mi-bucket' } }, /bindings\.bucket/],
    [{ bindings: { bucket: '' } }, /bindings\.bucket/],
    [{ bindings: { db: 'ASSETS' } }, /ASSETS/],
    [{ bindings: { bucket: 'X', kv: 'X' } }, /mismo binding/],
    [{ bindings: { r2: 'X' } }, /bindings\.r2/],
    [{ bindings: 'CMS_BUCKET' }, /bindings debe ser un objeto/],
  ])('rechaza %j', (patch, msg) => bad(patch, msg));
});

/* ------------------------------------------------------------------ limpieza con variantes */

describe('deleteUnreferencedImages con images.variants.deleteWithOriginal', () => {
  it('borra las variantes junto con el original no referenciado; sin la opción, no', async () => {
    const { deleteUnreferencedImages } = await import('../../src/core/images');
    const seed = async () => {
      await seedImage('images/a.jpg', IMG.jpeg, MIME.jpeg);
      await seedImage('images/a-w600.webp', IMG.webp, MIME.webp);
      await seedImage('images/a-w1200.webp', IMG.webp, MIME.webp);
    };
    await seed();
    const withVariants = { ...VARIANTS.a.config, images: { variants: { suffixes: ['-w600', '-w1200'], deleteWithOriginal: true } } };
    const deleted = await deleteUnreferencedImages(baseEnv as unknown as CmsEnv, withVariants, ['images/a.jpg'], new Set());
    expect(deleted.sort()).toEqual(['images/a-w1200.webp', 'images/a-w600.webp', 'images/a.jpg']);

    await clearBucket();
    await seed();
    const plain = await deleteUnreferencedImages(baseEnv as unknown as CmsEnv, VARIANTS.a.config, ['images/a.jpg'], new Set());
    expect(plain).toEqual(['images/a.jpg']);
    expect((await listKeys('images/')).sort()).toEqual(['images/a-w1200.webp', 'images/a-w600.webp']);
  });
});
