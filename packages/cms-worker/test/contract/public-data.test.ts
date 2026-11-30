import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_VARIANTS, VARIANTS, clearBucket, clone, createSite, expectJsonError, seedSite, type Json } from '../helpers/contract';

describe.each(ALL_VARIANTS)('GET /api/public/data [$name]', (variant) => {
  beforeEach(clearBucket);

  it('sin sesion devuelve la forma que lee el build, incluidos los productos hidden', async () => {
    await seedSite(variant);
    const res = await createSite(variant).get('/api/public/data', { auth: false });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.source).toBe('r2');
    expect(body.data).toEqual(variant.data);
    expect(body.products).toEqual(variant.products);
    expect((body.products.products as Json[]).some((p) => p.hidden === true)).toBe(true);
    if (variant.accessories) expect(body.accessories).toEqual(variant.accessories);
  });

  it('con bucket vacio responde success y source "empty"', async () => {
    const res = await createSite(variant).get('/api/public/data', { auth: false });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.source).toBe('empty');
  });

  it('por defecto no quita ningun campo (internalFields vacio) ni abre CORS', async () => {
    const products = clone(variant.products);
    (products.products as Json[])[0]!.wholesaleId = 'W-1';
    await seedSite(variant, { products });
    const res = await createSite(variant).get('/api/public/data', { auth: false });
    const body = (await res.json()) as Json;
    expect((body.products.products as Json[])[0]!.wholesaleId).toBe('W-1');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('HEAD responde 200 sin body', async () => {
    await seedSite(variant);
    const res = await createSite(variant).call('/api/public/data', { method: 'HEAD', auth: false });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('%s responde 405 JSON', async (method) => {
    await expectJsonError(
      await createSite(variant).call('/api/public/data', { method, auth: false, body: method === 'DELETE' ? null : '{}' }),
      405,
    );
  });
});

describe('GET /api/public/data opciones', () => {
  beforeEach(clearBucket);

  it('internalFields quita solo esos campos, de cada coleccion, y deja los hidden', async () => {
    const variant = VARIANTS.a;
    const products = clone(variant.products);
    for (const p of products.products as Json[]) p.wholesaleId = `W-${p.id}`;
    await seedSite(variant, { products });
    const site = createSite(variant, {
      config: (c) => ({ ...c, storage: { kind: 'r2-json', collections: ['products'], internalFields: ['wholesaleId'] } }),
    });
    const body = (await (await site.get('/api/public/data', { auth: false })).json()) as Json;
    const items = body.products.products as Json[];
    expect(items).toHaveLength((variant.products.products as Json[]).length);
    expect(items.every((p) => !('wholesaleId' in p))).toBe(true);
    expect(items.some((p) => p.hidden === true)).toBe(true);
    // el panel (admin) sigue viendo el dato completo
    const admin = await site.adminData();
    expect((admin.products.products as Json[])[0]!.wholesaleId).toBeDefined();
  });

  it('publicCors habilita ACAO solo para los origenes configurados', async () => {
    const variant = VARIANTS.a;
    await seedSite(variant);
    const site = createSite(variant, { config: (c) => ({ ...c, publicCors: { allowOrigins: ['https://app.example.test'] } }) });
    const ok = await site.get('/api/public/data', { auth: false, headers: { Origin: 'https://app.example.test' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example.test');
    const bad = await site.get('/api/public/data', { auth: false, headers: { Origin: 'https://evil.example' } });
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
    // nunca en admin
    const admin = await site.get('/api/admin/data', { headers: { Origin: 'https://app.example.test' } });
    expect(admin.headers.get('access-control-allow-origin')).toBeNull();
  });
});
