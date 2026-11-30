import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_VARIANTS, clearBucket, createSite, seedSite } from '../helpers/contract';

describe.each(ALL_VARIANTS)('GET /api/admin/data [$name]', (variant) => {
  beforeEach(clearBucket);

  it('con bucket vacio responde success y source "empty"', async () => {
    const res = await createSite(variant).get('/api/admin/data');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.success).toBe(true);
    expect(body.source).toBe('empty');
  });

  it('con datos guardados devuelve { success, data, products } con source "r2"', async () => {
    await seedSite(variant);
    const res = await createSite(variant).get('/api/admin/data');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.success).toBe(true);
    expect(body.source).toBe('r2');
    expect(body.data).toEqual(variant.data);
    expect(body.products).toEqual(variant.products);
    expect(Array.isArray(body.products.products)).toBe(true);
  });

  it('rev, si viene, es un string', async () => {
    await seedSite(variant);
    const body = (await (await createSite(variant).get('/api/admin/data')).json()) as Record<string, any>;
    if ('rev' in body) expect(typeof body.rev).toBe('string');
  });

  it('es no-store y no lleva CORS', async () => {
    await seedSite(variant);
    const res = await createSite(variant).get('/api/admin/data', { headers: { Origin: 'https://evil.example' } });
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('access-control-allow-headers')).toBeNull();
  });
});

describe('GET /api/admin/data [variante B: accessories y migrated]', () => {
  const variant = ALL_VARIANTS[1]!;
  beforeEach(clearBucket);

  it('incluye accessories y migrated', async () => {
    await seedSite(variant);
    const body = (await (await createSite(variant).get('/api/admin/data')).json()) as Record<string, any>;
    expect(body.success).toBe(true);
    expect(body.accessories).toEqual(variant.accessories);
    expect(Array.isArray(body.accessories.accessories)).toBe(true);
    expect('migrated' in body).toBe(true);
    expect(typeof body.migrated).toBe('boolean');
  });

  it('con bucket vacio sigue siendo "empty" y no rompe la forma', async () => {
    const body = (await (await createSite(variant).get('/api/admin/data')).json()) as Record<string, any>;
    expect(body.success).toBe(true);
    expect(body.source).toBe('empty');
  });
});

describe('GET /api/admin/data [variantes A y C: sin accessories]', () => {
  beforeEach(clearBucket);
  it.each([ALL_VARIANTS[0]!, ALL_VARIANTS[2]!])('$name no expone una coleccion no configurada', async (variant) => {
    await seedSite(variant);
    const body = (await (await createSite(variant).get('/api/admin/data')).json()) as Record<string, any>;
    expect('accessories' in body).toBe(false);
  });
});
