// Seguridad v0.3.0: `images.overwrite` nunca escribe fuera del prefijo de imágenes, no sanea nombres
// peligrosos hacia otra key, no pisa archivos de otro formato y no deja el objeto borrado si la
// validación falla. `uploadFormats` se decide por magic bytes.
import { env as baseEnv } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { overwriteDecision } from '../../src/core/images';
import { IMG, MIME, R2_KEYS, VARIANTS, clearBucket, createSite, expectJsonError, listKeys, putJson, seedImage } from '../helpers/contract';
import type { Json } from '../helpers/contract';

const site = () =>
  createSite(VARIANTS.a, {
    config: (c) => ({ ...c, images: { ...c.images, overwrite: true, uploadFormats: ['webp', 'avif'], maxUploadBytes: 4096 } }),
  });

async function bytesOf(key: string): Promise<Uint8Array | null> {
  const obj = await baseEnv.BUCKET.get(key);
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

beforeEach(async () => {
  await clearBucket();
  await putJson(R2_KEYS.data, { secreto: 1 });
  await putJson(R2_KEYS.settings, { deployHook: 'x' });
  await seedImage('indexnow/state.webp', IMG.webp, MIME.webp);
  await seedImage('images/foo.webp', IMG.webp, MIME.webp);
});

describe('overwrite: nombres peligrosos => 400 invalid_filename, sin escribir nada', () => {
  it.each([
    '../data/data.json',
    '../data/data.webp',
    'data/data.webp',
    '../private/settings.webp',
    'private/settings.webp',
    'indexnow/state.webp',
    '../indexnow/state.webp',
    '..',
    '..webp',
    'foo..webp',
    'images/foo.webp',
    '/foo.webp',
    'sub\\foo.webp',
    '..\\..\\foo.webp',
    'foo\u0000.webp',
    'foo\n.webp',
  ])('%j', async (filename) => {
    const before = (await listKeys()).sort();
    await expectJsonError(await site().upload({ bytes: IMG.webp, filename }), 400, 'invalid_filename');
    expect((await listKeys()).sort()).toEqual(before);
    expect(await bytesOf('images/foo.webp')).toEqual(IMG.webp);
  });

  it('el nombre del File también se valida cuando no hay campo filename', async () => {
    const form = new FormData();
    form.set('file', new File([IMG.webp], 'x.webp'));
    form.set('name', '../data/x.webp');
    await expectJsonError(await site().postForm('/api/admin/upload', form), 400, 'invalid_filename');
  });

  it('sin overwrite, el mismo nombre se sanea como hoy (sin 400)', async () => {
    const plain = createSite(VARIANTS.a);
    const res = await plain.upload({ bytes: IMG.webp, filename: '../data/data.webp' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(String(body.key).startsWith('images/')).toBe(true);
    expect(body.replaced).toBeUndefined();
  });
});

describe('overwrite: la key siempre bajo el prefijo y con la extensión real', () => {
  it('nunca toca data/, private/ ni indexnow/ aunque el nombre coincida con el basename', async () => {
    const r = (await (await site().upload({ bytes: IMG.webp, filename: 'state.webp' })).json()) as Json;
    expect(r.key).toBe('images/state.webp');
    expect(await bytesOf('indexnow/state.webp')).toEqual(IMG.webp);
    expect(await listKeys('data/')).toEqual([R2_KEYS.data]);
    expect(await listKeys('private/')).toEqual([R2_KEYS.settings]);
  });

  it('extensión distinta del formato real: no pisa el archivo del formato pedido ni el del real', async () => {
    await seedImage('images/bar.avif', IMG.avif, MIME.avif);
    await seedImage('images/bar.webp', IMG.webp, MIME.webp);
    const r = (await (await site().upload({ bytes: IMG.webp, filename: 'bar.avif' })).json()) as Json;
    expect(r.replaced).toBe(false);
    expect(r.key).not.toBe('images/bar.webp');
    expect(r.key).not.toBe('images/bar.avif');
    expect(await bytesOf('images/bar.avif')).toEqual(IMG.avif);
    expect(await bytesOf('images/bar.webp')).toEqual(IMG.webp);
  });

  it('extensión no-imagen (foo.html con bytes WebP) => no reemplaza, se guarda como .webp', async () => {
    const r = (await (await site().upload({ bytes: IMG.webp, filename: 'foo.html' })).json()) as Json;
    expect(r.replaced).toBe(false);
    expect(String(r.name)).toMatch(/^foo-[a-z0-9]+\.webp$/);
  });

  it('Content-Type guardado y servido sale del formato real', async () => {
    const s = site();
    await s.upload({ bytes: IMG.avif, filename: 'pic.avif' });
    const obj = await baseEnv.BUCKET.head('images/pic.avif');
    expect(obj?.httpMetadata?.contentType).toBe(MIME.avif);
    const served = await s.get('/images/pic.avif');
    expect(served.headers.get('content-type')).toBe(MIME.avif);
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('overwrite: si la validación falla, el objeto existente queda intacto', () => {
  it.each([
    ['formato fuera de la allowlist', IMG.png, 415, 'format_not_allowed'],
    ['no es imagen', new TextEncoder().encode('<html>'), 415, 'unsupported_media_type'],
    ['demasiado grande', (() => { const b = new Uint8Array(5000); b.set(IMG.webp); return b; })(), 413, 'too_large'],
  ] as const)('%s', async (_n, bytes, status, code) => {
    await expectJsonError(await site().upload({ bytes, filename: 'foo.webp' }), status, code);
    expect(await bytesOf('images/foo.webp')).toEqual(IMG.webp);
  });

  it('sin sesión => 401 y nada cambia', async () => {
    const res = await site().call('/api/admin/upload', { method: 'POST', body: (() => { const f = new FormData(); f.set('file', new Blob([IMG.avif])); f.set('filename', 'foo.webp'); return f; })(), auth: false });
    expect(res.status).toBe(401);
    expect(await bytesOf('images/foo.webp')).toEqual(IMG.webp);
  });
});

describe('overwriteDecision (regla)', () => {
  it.each([
    ['foo.webp', 'webp', 'replace'],
    ['foo', 'webp', 'replace'],
    ['Foo_Bar-1.WEBP', 'webp', 'replace'],
    ['foo.jpg', 'jpeg', 'replace'],
    ['foo.jpeg', 'jpeg', 'replace'],
    ['foo.png', 'webp', 'keep'],
    ['foo.jpg', 'png', 'keep'],
    ['foo.txt', 'webp', 'keep'],
    ['mi foto.webp', 'webp', 'keep'],
    ['a.b.webp', 'webp', 'keep'],
    ['', 'webp', 'keep'],
    ['.webp', 'webp', 'keep'],
    ['-foo.webp', 'webp', 'keep'],
    ['x'.repeat(81) + '.webp', 'webp', 'keep'],
    ['a/b.webp', 'webp', 'invalid'],
    ['a\\b.webp', 'webp', 'invalid'],
    ['..', 'webp', 'invalid'],
    ['a\u007f.webp', 'webp', 'invalid'],
  ] as const)('%j (%s) => %s', (name, format, expected) => {
    expect(overwriteDecision(name, format)).toBe(expected);
  });
});
