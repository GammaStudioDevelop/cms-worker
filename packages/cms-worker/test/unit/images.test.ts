// Unit: src/core/images.ts llamado directamente (sin router).
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import {
  deleteUnreferencedImages,
  detectImageFormat,
  handleUpload,
  imageUrlToKey,
  listImages,
  resolveImageKeys,
  sanitizeBaseName,
  serveImage,
} from '../../src/core/images';
import type { ImageCodecs } from '../../src/core/optimize';
import type { CmsConfig } from '../../src/config';
import { clearBucket, listKeys, makeConfig, makeEnv, pngBytes } from '../helpers/security';
import { IMG, MIME } from '../helpers/contract';

const SECRET = 'TOP-SECRET-MARKER';
const ORIGIN = 'http://localhost';

type Json = Record<string, unknown>;

function uploadReq(
  file: { bytes: Uint8Array | string; type?: string; name?: string } | null,
  fields: Record<string, string> = {},
): Request {
  const form = new FormData();
  if (file) form.set('file', new File([file.bytes as unknown as string], file.name ?? 'upload.bin', { type: file.type ?? '' }));
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request(`${ORIGIN}/api/admin/upload`, { method: 'POST', body: form });
}

async function upload(
  file: Parameters<typeof uploadReq>[0],
  fields: Record<string, string> = { optimize: '0' },
  config: CmsConfig = makeConfig(),
  deps?: Parameters<typeof handleUpload>[3],
  e = makeEnv(),
): Promise<{ status: number; body: Json }> {
  const res = await handleUpload(uploadReq(file, fields), e, config, deps);
  expect(res.headers.get('content-type')).toContain('application/json');
  return { status: res.status, body: (await res.json()) as Json };
}

/** serveImage sin binding ASSETS: nunca devuelve null. */
async function get(path: string, config = makeConfig(), method = 'GET'): Promise<Response> {
  const res = await serveImage(new Request(`${ORIGIN}${path}`, { method }), makeEnv(), config);
  if (!res) throw new Error(`serveImage devolvió null para ${path}`);
  return res;
}

async function bytesOf(key: string): Promise<Uint8Array> {
  return new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer());
}

/** Codecs falsos: "codifican" devolviendo cabeceras válidas de webp/avif. */
function fakeCodecs(overrides: Partial<ImageCodecs> = {}): ImageCodecs {
  return {
    async decode() {
      return { data: new Uint8ClampedArray(4 * 4), width: 2, height: 2 };
    },
    async resize(img, width, height) {
      return { data: img.data, width, height };
    },
    async encodeWebp() {
      return IMG.webp.slice().buffer;
    },
    async encodeAvif() {
      return IMG.avif.slice().buffer;
    },
    ...overrides,
  };
}

beforeEach(() => clearBucket(env.BUCKET));

/* ------------------------------------------------------------------ detección */

describe('detectImageFormat', () => {
  it('reconoce los 4 formatos por magic bytes', () => {
    expect(detectImageFormat(IMG.png)).toBe('png');
    expect(detectImageFormat(IMG.jpeg)).toBe('jpeg');
    expect(detectImageFormat(IMG.webp)).toBe('webp');
    expect(detectImageFormat(IMG.avif)).toBe('avif');
    const avis = IMG.avif.slice();
    avis.set([0x61, 0x76, 0x69, 0x73], 8);
    expect(detectImageFormat(avis)).toBe('avif');
  });

  it('rechaza html, svg, gif, heic, vacios y truncados', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(detectImageFormat(enc('<html><script>alert(1)</script>'))).toBeNull();
    expect(detectImageFormat(enc('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImageFormat(enc('GIF89a\u0001\u0000\u0001\u0000'))).toBeNull();
    const heic = IMG.avif.slice();
    heic.set([0x68, 0x65, 0x69, 0x63], 8);
    expect(detectImageFormat(heic)).toBeNull();
    expect(detectImageFormat(new Uint8Array())).toBeNull();
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(detectImageFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(detectImageFormat(enc('RIFF\u0000\u0000\u0000\u0000WAVE'))).toBeNull();
  });
});

describe('sanitizeBaseName', () => {
  it.each([
    ['foto-prueba', 'foto-prueba'],
    ['hero.avif', 'hero'],
    ['hero.webp', 'hero'],
    ['../../data/data.json', 'data'],
    ['..\\..\\private\\settings.json', 'settings'],
    ['foto con ñandú.JPG', 'foto-con-nandu'],
    ['<script>alert(1)</script>.png', 'script'],
    ['a.b.c', 'a-b-c'],
    ['a.b.jpg', 'a-b'],
    ['..', ''],
    ['', ''],
    ['%2e%2e%2f', '2e-2e-2f'],
  ])('%j -> %j', (raw, expected) => {
    const out = sanitizeBaseName(raw);
    expect(out).toBe(expected);
    expect(out).toMatch(/^[a-zA-Z0-9_-]*$/);
  });

  it('corta a 80 caracteres', () => {
    expect(sanitizeBaseName('a'.repeat(200)).length).toBe(80);
  });
});

/* ------------------------------------------------------------------ servido */

describe('serveImage (req. 1 y 4)', () => {
  beforeEach(async () => {
    const png = { httpMetadata: { contentType: 'image/png' } };
    await env.BUCKET.put('data/settings.json', SECRET);
    await env.BUCKET.put('data/data.json', SECRET);
    await env.BUCKET.put('private/settings.json', SECRET);
    await env.BUCKET.put('indexnow/key.txt', SECRET);
    await env.BUCKET.put('data/leak.png', pngBytes(), png);
    await env.BUCKET.put('config.json', SECRET);
    await env.BUCKET.put('images/ok.png', pngBytes(), png);
    await env.BUCKET.put('images/foto con ñandú.webp', IMG.webp, { httpMetadata: { contentType: MIME.webp } });
    await env.BUCKET.put('media/ok.png', pngBytes(), png);
    await env.BUCKET.put('logo.png', pngBytes(), png);
    await env.BUCKET.put('images/notes.txt', SECRET);
  });

  it.each([
    '/images/data/settings.json',
    '/images/private/settings.json',
    '/images/indexnow/key.txt',
    '/images/data/leak.png',
    '/images/../data/data.json',
    '/images/%2e%2e/data/data.json',
    '/images/%2e%2e%2fdata%2fdata.json',
    '/images/..%2fprivate%2fsettings.json',
    '/images/%252e%252e/data/data.json',
    '/images/%5c..%5cdata%5cleak.png',
    '/images/config.json',
    '/images/notes.txt',
    '/data/data.json',
    '/images/',
    '/images/a//b.png',
  ])('GET %s bloqueado (con y sin rootFallback)', async (path) => {
    for (const cfg of [makeConfig(), makeConfig({ images: { rootFallback: true } })]) {
      const res = await get(path, cfg);
      expect([400, 404], `${path} -> ${res.status}`).toContain(res.status);
      expect(await res.text()).not.toContain(SECRET);
    }
  });

  it('sirve imagen legitima con headers de req. 4', async () => {
    const res = await get('/images/ok.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('etag')).toBeTruthy();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngBytes());
  });

  it('decodifica keys con espacios y acentos', async () => {
    const res = await get(`/images/${encodeURIComponent('foto con ñandú.webp')}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(MIME.webp);
  });

  it('percent-encoding malformado -> 400 JSON', async () => {
    const res = await get('/images/%E0%A4%A.webp');
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).success).toBe(false);
  });

  it('el Content-Type sale de la extension, nunca de la metadata guardada', async () => {
    await env.BUCKET.put('images/y.png', '<script>alert(1)</script>', { httpMetadata: { contentType: 'text/html' } });
    const res = await get('/images/y.png');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('HEAD devuelve headers sin body', async () => {
    const res = await get('/images/ok.png', makeConfig(), 'HEAD');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(await res.text()).toBe('');
  });

  it('otros metodos -> 405', async () => {
    const res = await get('/images/ok.png', makeConfig(), 'POST');
    expect(res.status).toBe(405);
  });

  it('inexistente -> 404 JSON', async () => {
    const res = await get('/images/no-existe.webp');
    expect(res.status).toBe(404);
    expect(((await res.json()) as Json).success).toBe(false);
  });

  it('rootFallback: solo nombres planos con extension de imagen', async () => {
    expect((await get('/images/logo.png')).status).toBe(404);
    const cfg = makeConfig({ images: { rootFallback: true } });
    expect((await get('/images/logo.png', cfg)).status).toBe(200);
    expect((await get('/images/config.json', cfg)).status).toBe(404);
  });

  it('prefijo /media/: sirve media/ y no images/', async () => {
    const cfg = makeConfig({ images: { prefix: '/media/' } });
    expect((await get('/media/ok.png', cfg)).status).toBe(200);
    expect((await get('/images/ok.png', cfg)).status).toBe(404);
    expect((await get('/media/%2e%2e%2fdata%2fdata.json', cfg)).status).toBe(404);
  });

  describe('C2: fallthrough a ASSETS', () => {
    const assets = { fetch: async () => new Response('asset') };
    const serve = (path: string, config = makeConfig()) =>
      serveImage(new Request(`${ORIGIN}${path}`), makeEnv({ ASSETS: assets }), config);

    it('objeto inexistente con ASSETS -> null', async () => {
      expect(await serve('/images/ig/foto.webp')).toBeNull();
    });

    it('objeto existente se sirve desde R2', async () => {
      expect((await serve('/images/ok.png'))?.status).toBe(200);
    });

    it.each([
      '/images/%2e%2e%2fdata%2fdata.json',
      '/images/..%2fprivate%2fsettings.json',
      '/images/%E0%A4%A.webp',
      '/images/config.json',
      '/images/notes.txt',
      '/images/a//b.png',
    ])('%s nunca devuelve null', async (path) => {
      const res = await serve(path, makeConfig({ images: { rootFallback: true } }));
      expect(res).not.toBeNull();
      expect([400, 404]).toContain(res!.status);
    });

    it('assetsFallback=false -> 404', async () => {
      const cfg = makeConfig({ images: { assetsFallback: false } });
      expect((await serve('/images/ig/foto.webp', cfg))?.status).toBe(404);
    });
  });

  it('resolveImageKeys', () => {
    expect(resolveImageKeys('/images/a.webp', makeConfig())).toEqual({ keys: ['images/a.webp'], contentType: 'image/webp' });
    expect(resolveImageKeys('/images/a.webp', makeConfig({ images: { rootFallback: true } }))).toEqual({
      keys: ['images/a.webp', 'a.webp'],
      contentType: 'image/webp',
    });
    expect(resolveImageKeys('/images/sub/a.webp', makeConfig({ images: { rootFallback: true } }))).toEqual({
      keys: ['images/sub/a.webp'],
      contentType: 'image/webp',
    });
    expect(resolveImageKeys('/images/%zz.png', makeConfig())).toEqual({ status: 400 });
  });
});

/* ------------------------------------------------------------------ subida */

describe('handleUpload (req. 3)', () => {
  it('exige multipart -> 415', async () => {
    const res = await handleUpload(
      new Request(`${ORIGIN}/api/admin/upload`, { method: 'POST', body: '{"file":"x"}', headers: { 'content-type': 'application/json' } }),
      makeEnv(),
      makeConfig(),
    );
    expect(res.status).toBe(415);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('sin file -> 400', async () => {
    const r = await upload(null, { filename: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.success).toBe(false);
  });

  it('html -> 415 y no guarda nada', async () => {
    const r = await upload({ bytes: '<html><script>1</script></html>', type: 'text/html', name: 'x.html' });
    expect(r.status).toBe(415);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('bytes no imagen con .png e image/png -> 415 tambien sin optimize=0', async () => {
    for (const fields of [{ optimize: '0' }, {}] as Record<string, string>[]) {
      const r = await upload({ bytes: 'not an image', type: 'image/png', name: 'a.png' }, fields, makeConfig(), {
        codecs: fakeCodecs(),
      });
      expect(r.status).toBe(415);
    }
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('413 por encima de maxUploadBytes', async () => {
    const r = await upload({ bytes: pngBytes(5000), type: 'image/png' }, { optimize: '0' }, makeConfig({ images: { maxUploadBytes: 1024 } }));
    expect(r.status).toBe(413);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('PNG con filename .html: extension y Content-Type los elige el servidor', async () => {
    const r = await upload({ bytes: pngBytes(), type: 'text/html', name: 'evil.html' }, { optimize: '0', filename: 'evil.html' });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('evil.png');
    expect(r.body.url).toBe(`${ORIGIN}/images/evil.png`);
    expect(r.body.key).toBe('images/evil.png');
    expect((await env.BUCKET.head('images/evil.png'))?.httpMetadata?.contentType).toBe('image/png');
    expect((await env.BUCKET.head('images/evil.png'))?.httpMetadata?.cacheControl).toContain('immutable');
  });

  it.each(['png', 'jpeg', 'webp', 'avif'] as const)('optimize=0 guarda %s tal cual', async (kind) => {
    const r = await upload({ bytes: IMG[kind], type: 'application/octet-stream' }, { optimize: '0', filename: 'foto-prueba' });
    expect(r.status).toBe(200);
    const ext = kind === 'jpeg' ? 'jpg' : kind;
    expect(r.body.name).toBe(`foto-prueba.${ext}`);
    expect(r.body.optimized).toBe(false);
    expect(await bytesOf(`images/foto-prueba.${ext}`)).toEqual(IMG[kind]);
  });

  it('.avif explicito con optimize=0 conserva el nombre; webp y avif conviven', async () => {
    const w = await upload({ bytes: IMG.webp }, { optimize: '0', filename: 'hero.webp' });
    const a = await upload({ bytes: IMG.avif }, { optimize: '0', filename: 'hero.avif' });
    expect(w.body.name).toBe('hero.webp');
    expect(a.body.name).toBe('hero.avif');
    expect(a.body.url).toBe(`${ORIGIN}/images/hero.avif`);
  });

  it('nunca pisa una key: sufijo y el original intacto', async () => {
    const r1 = await upload({ bytes: pngBytes(32, 1) }, { optimize: '0', filename: 'same.png' });
    const r2 = await upload({ bytes: pngBytes(32, 2) }, { optimize: '0', filename: 'same.png' }, makeConfig(), { now: () => 1234567 });
    const r3 = await upload({ bytes: pngBytes(32, 3) }, { optimize: '0', filename: 'same.png' }, makeConfig(), { now: () => 1234567 });
    expect(r1.body.name).toBe('same.png');
    expect(r2.body.name).toBe(`same-${(1234567).toString(36)}.png`);
    expect(r3.body.name).toMatch(new RegExp(`^same-${(1234567).toString(36)}-[a-z0-9]+\\.png$`));
    expect((await bytesOf('images/same.png')).at(-1)).toBe(1);
    expect((await bytesOf(`images/${r2.body.name}`)).at(-1)).toBe(2);
    expect((await bytesOf(`images/${r3.body.name}`)).at(-1)).toBe(3);
  });

  it('el put condicional de R2 no pisa (cubre carreras entre head y put)', async () => {
    await env.BUCKET.put('images/race.png', pngBytes(8, 9));
    const res = await env.BUCKET.put('images/race.png', pngBytes(8, 7), { onlyIf: { etagDoesNotMatch: '*' } });
    expect(res).toBeNull();
    expect((await bytesOf('images/race.png')).at(-1)).toBe(9);
  });

  it('sanea filename: sin traversal y siempre bajo el prefijo', async () => {
    await env.BUCKET.put('data/data.json', '{"sentinel":true}');
    const r = await upload({ bytes: IMG.webp }, { optimize: '0', filename: '../../data/data.json' });
    expect(r.status).toBe(200);
    expect(String(r.body.name)).not.toMatch(/[\\/]|\.\./);
    expect(String(r.body.key).startsWith('images/')).toBe(true);
    expect(await (await env.BUCKET.get('data/data.json'))!.text()).toBe('{"sentinel":true}');
  });

  it('sin filename usa file.name saneado; sin nada usa foto-<t>', async () => {
    const a = await upload({ bytes: IMG.png, name: 'Mi Foto.PNG' }, { optimize: '0' });
    expect(a.body.name).toBe('Mi-Foto.png');
    const b = await upload({ bytes: IMG.png, name: '...' }, { optimize: '0' }, makeConfig(), { now: () => 42 });
    expect(b.body.name).toBe(`foto-${(42).toString(36)}.png`);
  });

  it('prefijo /media/', async () => {
    const r = await upload({ bytes: IMG.webp }, { optimize: '0', filename: 'foto' }, makeConfig({ images: { prefix: '/media/' } }));
    expect(r.body.key).toBe('media/foto.webp');
    expect(r.body.url).toBe(`${ORIGIN}/media/foto.webp`);
    expect(await listKeys(env.BUCKET)).toEqual(['media/foto.webp']);
  });

  it('optimiza con codecs inyectados: guarda .webp con image/webp', async () => {
    const r = await upload({ bytes: IMG.png }, { filename: 'opt.png' }, makeConfig(), { codecs: fakeCodecs() });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'opt.webp', url: `${ORIGIN}/images/opt.webp`, optimized: true, avifKey: null });
    expect(await listKeys(env.BUCKET)).toEqual(['images/opt.webp']);
    expect((await env.BUCKET.head('images/opt.webp'))?.httpMetadata?.contentType).toBe('image/webp');
  });

  it('avif=1 genera .webp + .avif con el mismo nombre base y no pisa ninguno', async () => {
    await env.BUCKET.put('images/hero.avif', IMG.avif);
    const r = await upload({ bytes: IMG.jpeg }, { filename: 'hero', avif: '1' }, makeConfig(), { codecs: fakeCodecs(), now: () => 99 });
    const base = `hero-${(99).toString(36)}`;
    expect(r.body).toMatchObject({ name: `${base}.webp`, avifKey: `images/${base}.avif`, avifUrl: `${ORIGIN}/images/${base}.avif` });
    expect((await listKeys(env.BUCKET)).sort()).toEqual(['images/hero.avif', `images/${base}.avif`, `images/${base}.webp`].sort());
  });

  it('avif=1 se ignora si avifForHero=false', async () => {
    const r = await upload({ bytes: IMG.jpeg }, { filename: 'h', avif: '1' }, makeConfig({ images: { avifForHero: false } }), {
      codecs: fakeCodecs(),
    });
    expect(r.body.avifKey).toBeNull();
  });

  it('L2: si jSquash no puede decodificar -> 415 y no guarda nada', async () => {
    const codecs = fakeCodecs({
      async decode() {
        throw new Error('boom');
      },
    });
    const r = await upload({ bytes: IMG.png, type: 'text/html' }, { filename: 'falla' }, makeConfig(), { codecs });
    expect(r.status).toBe(415);
    expect(r.body.success).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('boom');
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('L2: decodifica bien y falla el encode -> guarda el original validado', async () => {
    const codecs = fakeCodecs({
      async encodeWebp() {
        throw new Error('boom');
      },
    });
    const r = await upload({ bytes: IMG.png, type: 'text/html' }, { filename: 'enc', avif: '1' }, makeConfig(), { codecs });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'enc.png', optimized: false, avifKey: null });
    expect(typeof r.body.optimizeError).toBe('string');
    expect(String(r.body.optimizeError)).not.toContain('boom');
    expect(await listKeys(env.BUCKET)).toEqual(['images/enc.png']);
    expect((await env.BUCKET.head('images/enc.png'))?.httpMetadata?.contentType).toBe('image/png');
  });

  it('L2: políglota magic-JPEG + HTML con jSquash real -> 415 y no guarda nada', async () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    // sin SOF: cabecera ilegible
    const bare = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...html]);
    // con un SOF válido (cabecera de IMG.jpeg hasta antes de SOS) y HTML en lugar de los datos
    const sos = IMG.jpeg.findIndex((b, i) => b === 0xff && IMG.jpeg[i + 1] === 0xda);
    const withSof = new Uint8Array([...IMG.jpeg.subarray(0, sos), ...html]);
    for (const [i, bytes] of [bare, withSof].entries()) {
      const r = await upload({ bytes, type: 'image/jpeg' }, { filename: `poly${i}` });
      expect(r.status, `caso ${i}`).toBe(415);
    }
    expect(await listKeys(env.BUCKET)).toEqual([]);
  }, 30_000);

  describe('L3: límite de píxeles antes del decode', () => {
    /** PNG con IHDR que declara w x h (sin datos: nunca debería llegar al decoder). */
    const pngDeclaring = (w: number, h: number) => {
      const b = new Uint8Array(33);
      b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
      new DataView(b.buffer).setUint32(16, w);
      new DataView(b.buffer).setUint32(20, h);
      return b;
    };
    const neverDecode = () =>
      fakeCodecs({
        async decode() {
          throw new Error('no debería decodificar');
        },
      });

    it('20000x20000 -> 413 sin llamar al decoder y sin guardar', async () => {
      const r = await upload({ bytes: pngDeclaring(20000, 20000) }, { filename: 'bomba' }, makeConfig(), { codecs: neverDecode() });
      expect(r.status).toBe(413);
      expect(await listKeys(env.BUCKET)).toEqual([]);
    });

    it('respeta images.maxPixels', async () => {
      const cfg = makeConfig({ images: { maxPixels: 100 } });
      const big = await upload({ bytes: pngDeclaring(11, 10) }, { filename: 'x' }, cfg, { codecs: neverDecode() });
      expect(big.status).toBe(413);
      const ok = await upload({ bytes: pngDeclaring(10, 10) }, { filename: 'y' }, cfg, { codecs: fakeCodecs() });
      expect(ok.status).toBe(200);
    });

    it('cabecera ilegible -> 415 (avif sin ispe)', async () => {
      const r = await upload({ bytes: IMG.avif }, { filename: 'a' }, makeConfig(), { codecs: neverDecode() });
      expect(r.status).toBe(415);
      expect(await listKeys(env.BUCKET)).toEqual([]);
    });

    it('con optimize=0 no hay decode: no se exige cabecera legible', async () => {
      const r = await upload({ bytes: IMG.avif }, { filename: 'a', optimize: '0' });
      expect(r.status).toBe(200);
    });
  });

  it('C9: el .avif hermano lleva el mismo nombre base que el .webp final tras una colisión', async () => {
    await env.BUCKET.put('images/portada.webp', IMG.webp);
    const r = await upload({ bytes: IMG.jpeg }, { filename: 'portada', avif: '1' }, makeConfig(), { codecs: fakeCodecs(), now: () => 7 });
    const base = `portada-${(7).toString(36)}`;
    expect(r.body).toMatchObject({ name: `${base}.webp`, avifKey: `images/${base}.avif` });
    expect((await listKeys(env.BUCKET)).sort()).toEqual(['images/portada.webp', `images/${base}.avif`, `images/${base}.webp`].sort());
    expect(await bytesOf('images/portada.webp')).toEqual(IMG.webp);
  });

  it('C6: absoluteUrls=false devuelve url relativa codificada', async () => {
    const cfg = makeConfig({ images: { absoluteUrls: false } });
    const r = await upload({ bytes: IMG.webp }, { optimize: '0', filename: 'rel' }, cfg);
    expect(r.body.url).toBe('/images/rel.webp');
    const res = await listImages(new Request(`${ORIGIN}/api/admin/images`), makeEnv(), cfg);
    const images = ((await res.json()) as Json).images as Json[];
    expect(images[0]!.url).toBe('/images/rel.webp');
  });

  it('si el encoder devuelve algo que no es webp, no lo guarda como webp', async () => {
    const codecs = fakeCodecs({
      async encodeWebp() {
        return new TextEncoder().encode('<html>').buffer as ArrayBuffer;
      },
    });
    const r = await upload({ bytes: IMG.png }, { filename: 'mal' }, makeConfig(), { codecs });
    expect(r.body).toMatchObject({ name: 'mal.png', optimized: false });
    expect(await listKeys(env.BUCKET)).toEqual(['images/mal.png']);
  });

  it('optimiza con jSquash real (PNG 1x1 -> WebP)', async () => {
    const r = await upload({ bytes: IMG.png }, { filename: 'real' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'real.webp', optimized: true, width: 1, height: 1 });
    expect(detectImageFormat(await bytesOf('images/real.webp'))).toBe('webp');
  }, 30_000); // arranque en frío del WASM con la suite en paralelo

  describe('removeBg', () => {
    const fakeImages = (out: Uint8Array, calls: string[] = []) => ({
      input() {
        return {
          transform(t: Record<string, unknown>) {
            calls.push(String(t.segment));
            return {
              async output(o: { format: string }) {
                calls.push(o.format);
                return { image: () => new Blob([out as unknown as string]).stream() };
              },
            };
          },
        };
      },
    });
    const cfg = makeConfig({ images: { removeBackground: true } });

    it('con optimize=0 pide webp y guarda la salida de Cloudflare Images', async () => {
      const calls: string[] = [];
      const r = await upload({ bytes: IMG.jpeg }, { optimize: '0', filename: 'logo', removeBg: '1' }, cfg, undefined, makeEnv({ IMAGES: fakeImages(IMG.webp, calls) }));
      expect(calls).toEqual(['foreground', 'image/webp']);
      expect(r.body).toMatchObject({ name: 'logo.webp', backgroundRemoved: true, removeBgError: null });
      expect(await bytesOf('images/logo.webp')).toEqual(IMG.webp);
    });

    it('salida invalida o sin binding: sigue con el original y reporta el error', async () => {
      const bad = await upload({ bytes: IMG.jpeg }, { optimize: '0', filename: 'a', removeBg: '1' }, cfg, undefined, makeEnv({ IMAGES: fakeImages(new TextEncoder().encode('<svg/>')) }));
      expect(bad.body).toMatchObject({ name: 'a.jpg', backgroundRemoved: false });
      expect(typeof bad.body.removeBgError).toBe('string');
      const missing = await upload({ bytes: IMG.jpeg }, { optimize: '0', filename: 'b', removeBg: '1' }, cfg);
      expect(missing.body).toMatchObject({ name: 'b.jpg', backgroundRemoved: false, removeBgError: 'Binding IMAGES no configurado' });
    });

    it('se ignora si la config no lo activa', async () => {
      const calls: string[] = [];
      const r = await upload({ bytes: IMG.jpeg }, { optimize: '0', filename: 'c', removeBg: '1' }, makeConfig(), undefined, makeEnv({ IMAGES: fakeImages(IMG.webp, calls) }));
      expect(calls).toEqual([]);
      expect(r.body.name).toBe('c.jpg');
    });
  });
});

/* ------------------------------------------------------------------ listado */

describe('listImages', () => {
  async function seed() {
    await env.BUCKET.put('images/a.webp', IMG.webp);
    await env.BUCKET.put('images/hero.webp', IMG.webp);
    await env.BUCKET.put('images/hero.avif', IMG.avif);
    await env.BUCKET.put('images/solo.avif', IMG.avif);
    await env.BUCKET.put('images/foto con espacio.webp', IMG.webp);
    await env.BUCKET.put('images/notas.txt', 'x');
    await env.BUCKET.put('data/data.json', '{}');
    await env.BUCKET.put('private/settings.json', '{}');
    await env.BUCKET.put('indexnow/clave.txt', 'k');
    await env.BUCKET.put('data/x.png', IMG.png);
    await env.BUCKET.put('imagesX/otra.webp', IMG.webp);
    await env.BUCKET.put('raiz.webp', IMG.webp);
    await env.BUCKET.put('media/m.png', IMG.png);
  }
  const list = async (config: CmsConfig) => {
    const res = await listImages(new Request(`${ORIGIN}/api/admin/images`), makeEnv(), config);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    return body.images as Json[];
  };

  it('vacio -> []', async () => {
    expect(await list(makeConfig())).toEqual([]);
  });

  it('solo bajo el prefijo, url codificada, oculta avif con webp hermano', async () => {
    await seed();
    const images = await list(makeConfig());
    expect(images.map((i) => i.key).sort()).toEqual(
      ['images/a.webp', 'images/foto con espacio.webp', 'images/hero.webp', 'images/solo.avif'].sort(),
    );
    const spaced = images.find((i) => i.name === 'foto con espacio.webp')!;
    expect(spaced.url).toBe(`${ORIGIN}/images/foto%20con%20espacio.webp`);
    expect(typeof spaced.size).toBe('number');
    expect(typeof spaced.uploaded).toBe('string');
  });

  it('rootFallback suma la raiz plana, nunca data/, private/, indexnow/', async () => {
    await seed();
    const keys = (await list(makeConfig({ images: { rootFallback: true } }))).map((i) => i.key as string);
    expect(keys).toContain('raiz.webp');
    expect(keys.some((k) => /^(data|private|indexnow|imagesX|media)\//.test(k))).toBe(false);
  });

  it('prefijo /media/', async () => {
    await seed();
    const images = await list(makeConfig({ images: { prefix: '/media/' } }));
    expect(images).toEqual([expect.objectContaining({ key: 'media/m.png', name: 'm.png', url: `${ORIGIN}/media/m.png` })]);
  });
});

/* ------------------------------------------------------------------ limpieza */

describe('deleteUnreferencedImages / imageUrlToKey', () => {
  it('borra por comparacion exacta, incluye la variante avif y nunca fuera del prefijo', async () => {
    for (const k of ['images/a.webp', 'images/a.avif', 'images/a.webp2', 'images/b.webp', 'data/data.json', 'logo.png']) {
      await env.BUCKET.put(k, 'x');
    }
    const deleted = await deleteUnreferencedImages(
      makeEnv(),
      makeConfig(),
      ['images/a.webp', 'images/b.webp', 'data/data.json', 'logo.png', 'images/../data/data.json', 'images/missing.webp'],
      new Set(['images/b.webp', 'images/a.webp2']),
    );
    expect(deleted.sort()).toEqual(['images/a.avif', 'images/a.webp']);
    expect((await listKeys(env.BUCKET)).sort()).toEqual(['data/data.json', 'images/a.webp2', 'images/b.webp', 'logo.png']);
  });

  it('no borra la variante avif si sigue referenciada', async () => {
    await env.BUCKET.put('images/h.webp', 'x');
    await env.BUCKET.put('images/h.avif', 'x');
    const deleted = await deleteUnreferencedImages(makeEnv(), makeConfig(), ['images/h.webp'], new Set(['images/h.avif']));
    expect(deleted).toEqual(['images/h.webp']);
  });

  it('imageUrlToKey', () => {
    const cfg = makeConfig({ site: { url: 'https://ejemplo.com', canonicalHost: 'www.ejemplo.com' } });
    expect(imageUrlToKey('/images/a.webp', cfg)).toBe('images/a.webp');
    expect(imageUrlToKey('https://www.ejemplo.com/images/foto%20x.webp', cfg)).toBe('images/foto x.webp');
    expect(imageUrlToKey('https://otro.com/images/a.webp', cfg)).toBeNull();
    expect(imageUrlToKey('/images/%2e%2e%2fdata%2fdata.json', cfg)).toBeNull();
    expect(imageUrlToKey('/data/data.json', cfg)).toBeNull();
  });
});
