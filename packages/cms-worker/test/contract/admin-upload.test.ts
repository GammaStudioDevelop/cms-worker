import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_VARIANTS, expectedImageUrl, urlPath, IMG, MIME, clearBucket, createSite, expectJsonError, listKeys, putJson, readJson, type Json, type Variant } from '../helpers/contract';

type Kind = keyof typeof IMG;
const EXT: Record<Kind, RegExp> = { png: /\.png$/, jpeg: /\.jpe?g$/, webp: /\.webp$/, avif: /\.avif$/ };

async function ok(res: Response): Promise<Json> {
  expect(res.status).toBe(200);
  const body = (await res.json()) as Json;
  expect(body.success).toBe(true);
  expect(typeof body.url).toBe('string');
  expect(typeof body.name).toBe('string');
  return body;
}

function keyOf(v: Variant, body: Json): string {
  return decodeURIComponent(urlPath(body.url as string).slice(1));
}

describe.each(ALL_VARIANTS)('POST /api/admin/upload [$name]', (variant) => {
  beforeEach(clearBucket);

  it.each(['png', 'jpeg', 'webp', 'avif'] as Kind[])('acepta %s con optimize=0 y devuelve url y name finales', async (kind) => {
    const site = createSite(variant);
    const body = await ok(
      await site.upload({ bytes: IMG[kind], type: MIME[kind], fileName: `orig.${kind}`, filename: 'foto-prueba', optimize: '0' }),
    );
    expect(body.name).toMatch(EXT[kind]);
    expect(body.url).toBe(expectedImageUrl(variant, body.name as string));
    expect(keyOf(variant, body).startsWith(variant.keyPrefix)).toBe(true);
    expect(await listKeys(variant.keyPrefix)).toContain(keyOf(variant, body));

    const served = await site.get(urlPath(body.url as string));
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe(MIME[kind]);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(IMG[kind]);
  });

  it('acepta .avif explicito con optimize=0 y conserva el nombre base', async () => {
    const site = createSite(variant);
    const body = await ok(
      await site.upload({ bytes: IMG.avif, type: MIME.avif, fileName: 'hero.avif', filename: 'hero.avif', optimize: '0' }),
    );
    expect(body.name).toBe('hero.avif');
    expect(body.url).toBe(expectedImageUrl(variant, 'hero.avif'));
  });

  it('webp y avif con el mismo nombre base conviven (Hero)', async () => {
    const site = createSite(variant);
    const w = await ok(await site.upload({ bytes: IMG.webp, type: MIME.webp, filename: 'hero.webp', optimize: '0' }));
    const a = await ok(await site.upload({ bytes: IMG.avif, type: MIME.avif, filename: 'hero.avif', optimize: '0' }));
    expect(w.name).toBe('hero.webp');
    expect(a.name).toBe('hero.avif');
  });

  it('acepta el flag avif=1 junto con optimize=0', async () => {
    const body = await ok(
      await createSite(variant).upload({ bytes: IMG.png, type: MIME.png, filename: 'portada', avif: '1', optimize: '0' }),
    );
    expect(body.name).toMatch(EXT.png);
  });

  it('sin optimize=0 no convierte: un JPEG se guarda como .jpg con optimized:false y se sirve igual', async () => {
    const site = createSite(variant);
    const body = await ok(await site.upload({ bytes: IMG.jpeg, type: MIME.jpeg, fileName: 'x.jpg', filename: 'sin-flag' }));
    expect(body).toMatchObject({ optimized: false, optimizeError: null, avifKey: null, avifUrl: null, contentType: MIME.jpeg });
    expect(body.name).toBe('sin-flag.jpg');
    expect(body.url).toBe(expectedImageUrl(variant, 'sin-flag.jpg'));
    expect(await listKeys(variant.keyPrefix)).toEqual([keyOf(variant, body)]);
    const served = await site.get(urlPath(body.url as string));
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe(MIME.jpeg);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(IMG.jpeg);
  });

  it('nunca pisa una key existente: devuelve otro nombre y el original queda intacto', async () => {
    const site = createSite(variant);
    const first = await ok(await site.upload({ bytes: IMG.webp, type: MIME.webp, filename: 'repetida.webp', optimize: '0' }));
    const second = await ok(await site.upload({ bytes: IMG.png, type: MIME.png, filename: 'repetida.webp', optimize: '0' }));
    expect(second.url).not.toBe(first.url);
    const served = await site.get(urlPath(first.url as string));
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(IMG.webp);
  });

  it('el servidor sanea filename: sin path traversal y siempre bajo el prefijo', async () => {
    await putJson('data/data.json', { sentinel: true });
    const body = await ok(
      await createSite(variant).upload({ bytes: IMG.webp, type: MIME.webp, filename: '../../data/data.json', optimize: '0' }),
    );
    expect(body.name as string).not.toMatch(/[\\/]|\.\./);
    expect(keyOf(variant, body).startsWith(variant.keyPrefix)).toBe(true);
    expect(await readJson('data/data.json')).toEqual({ sentinel: true });
  });

  it('un archivo que no es imagen responde 415 JSON y no guarda nada', async () => {
    const html = new TextEncoder().encode('<html><script>alert(1)</script></html>');
    await expectJsonError(
      await createSite(variant).upload({ bytes: html, type: 'text/html', fileName: 'x.html', filename: 'x.html', optimize: '0' }),
      415,
    );
    expect(await listKeys(variant.keyPrefix)).toEqual([]);
  });

  it('sin file responde 400 JSON', async () => {
    const form = new FormData();
    form.set('filename', 'sin-archivo');
    await expectJsonError(await createSite(variant).postForm('/api/admin/upload', form), 400);
  });

  it('exige multipart/form-data: un POST JSON responde 415 JSON', async () => {
    await expectJsonError(await createSite(variant).postJson('/api/admin/upload', { file: 'x' }), 415);
  });

  it('respeta maxUploadBytes con 413 JSON', async () => {
    const site = createSite(variant, { config: (c) => ({ ...c, images: { ...c.images, maxUploadBytes: 8 } }) });
    await expectJsonError(await site.upload({ bytes: IMG.png, type: MIME.png, filename: 'grande', optimize: '0' }), 413);
  });

  it('la respuesta es no-store y sin CORS', async () => {
    const res = await createSite(variant).upload({ bytes: IMG.webp, type: MIME.webp, filename: 'h.webp', optimize: '0' });
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
