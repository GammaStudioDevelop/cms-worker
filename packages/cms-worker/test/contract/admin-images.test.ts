import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_VARIANTS, expectedImageUrl, urlPath, IMG, MIME, VARIANTS, clearBucket, createSite, putJson, seedImage, type Json } from '../helpers/contract';

async function seedMixedBucket(keyPrefix: string) {
  await seedImage(`${keyPrefix}a.webp`, IMG.webp, MIME.webp);
  await seedImage(`${keyPrefix}b.png`, IMG.png, MIME.png);
  await seedImage(`${keyPrefix}foto con espacio.webp`, IMG.webp, MIME.webp);
  // cosas que nunca deben aparecer
  await putJson('data/data.json', { website: { name: 'x' } });
  await putJson('data/products.json', { products: [] });
  await putJson('private/settings.json', { deployHookUrl: 'https://hooks.example.test/x' });
  await seedImage('indexnow/clave.txt', new Uint8Array([97]), 'text/plain');
  await seedImage('imagesX/otra.webp', IMG.webp, MIME.webp);
  await seedImage('raiz.webp', IMG.webp, MIME.webp);
}

describe.each(ALL_VARIANTS)('GET /api/admin/images [$name]', (variant) => {
  beforeEach(clearBucket);

  it('bucket vacio: { success:true, images:[] }', async () => {
    const res = await createSite(variant).get('/api/admin/images');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.images).toEqual([]);
  });

  it('lista solo bajo el prefijo configurado y nunca data/, private/ ni indexnow/', async () => {
    await seedMixedBucket(variant.keyPrefix);
    const res = await createSite(variant).get('/api/admin/images');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    const images = body.images as Json[];
    const keys = images.map((i) => i.key);
    expect(keys.sort()).toEqual(
      [`${variant.keyPrefix}a.webp`, `${variant.keyPrefix}b.png`, `${variant.keyPrefix}foto con espacio.webp`].sort(),
    );
    const text = JSON.stringify(body);
    expect(text).not.toContain('data/');
    expect(text).not.toContain('private/');
    expect(text).not.toContain('indexnow/');
  });

  it('cada item trae name, url y size, y la url esta codificada y se puede pedir', async () => {
    await seedMixedBucket(variant.keyPrefix);
    const site = createSite(variant);
    const images = ((await (await site.get('/api/admin/images')).json()) as Json).images as Json[];
    for (const img of images) {
      expect(typeof img.name).toBe('string');
      expect(typeof img.url).toBe('string');
      expect(typeof img.size).toBe('number');
      expect(urlPath(img.url as string).startsWith(variant.prefix)).toBe(true);
    }
    const spaced = images.find((i) => i.key === `${variant.keyPrefix}foto con espacio.webp`)!;
    expect(spaced.url).toBe(expectedImageUrl(variant, 'foto con espacio.webp'));
    expect(spaced.url).toContain('foto%20con%20espacio.webp');
    expect(spaced.name).toBe('foto con espacio.webp');
    const served = await site.get(urlPath(spaced.url as string));
    expect(served.status).toBe(200);
  });

  it('es no-store y sin CORS', async () => {
    const res = await createSite(variant).get('/api/admin/images');
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('GET /api/admin/images con rootFallback', () => {
  beforeEach(clearBucket);

  it('suma imagenes de la raiz pero nunca data/ ni private/', async () => {
    const variant = VARIANTS.a;
    await seedMixedBucket(variant.keyPrefix);
    const site = createSite(variant, { config: (c) => ({ ...c, images: { ...c.images, rootFallback: true } }) });
    const body = (await (await site.get('/api/admin/images')).json()) as Json;
    const keys = (body.images as Json[]).map((i) => i.key as string);
    expect(keys).toContain('raiz.webp');
    expect(keys.some((k) => k.startsWith('data/') || k.startsWith('private/') || k.startsWith('indexnow/'))).toBe(false);
  });
});
