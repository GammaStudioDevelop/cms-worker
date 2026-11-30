import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_VARIANTS,
  HOOK_SECRET_PART,
  HOOK_URL,
  IMG,
  MIME,
  R2_KEYS,
  VARIANTS,
  clearBucket,
  clone,
  createSite,
  expectJsonError,
  listKeys,
  mockHook,
  readJson,
  seedImage,
  seedSite,
  type Json,
} from '../helpers/contract';

afterEach(() => vi.restoreAllMocks());

describe.each(ALL_VARIANTS)('POST /api/admin/save [$name]', (variant) => {
  beforeEach(clearBucket);

  it('guarda y un GET posterior devuelve lo mismo', async () => {
    const site = createSite(variant);
    const data = clone(variant.data);
    const products = clone(variant.products);
    const payload: Json = { data, products };
    if (variant.accessories) payload.accessories = clone(variant.accessories);

    const res = await site.save(payload);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).success).toBe(true);

    const body = await site.adminData();
    expect(body.success).toBe(true);
    expect(body.source).toBe('r2');
    expect(body.data).toEqual(data);
    expect(body.products).toEqual(products);
    if (variant.accessories) expect(body.accessories).toEqual(variant.accessories);
  });

  it('la respuesta es no-store y sin CORS', async () => {
    const res = await createSite(variant).save({ data: variant.data, products: variant.products });
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('guardar solo products no toca data', async () => {
    await seedSite(variant);
    const site = createSite(variant);
    const products = clone(variant.products);
    (products.products as Json[])[0]!.name = 'Nombre editado';
    expect((await site.save({ products })).status).toBe(200);
    const body = await site.adminData();
    expect(body.data).toEqual(variant.data);
    expect(body.products).toEqual(products);
  });

  it('sin rev es last-write-wins y deja backup .prev.json de lo anterior', async () => {
    await seedSite(variant);
    const site = createSite(variant);
    const next = clone(variant.products);
    (next.products as Json[])[0]!.name = 'Segunda version';
    expect((await site.save({ products: next })).status).toBe(200);
    expect((await site.save({ products: variant.products })).status).toBe(200);

    const prevKeys = (await listKeys('data/')).filter((k) => k.endsWith('.prev.json'));
    expect(prevKeys.length).toBeGreaterThan(0);
    const prevDocs = await Promise.all(prevKeys.map((k) => readJson(k)));
    expect(prevDocs).toContainEqual(next);
  });

  it('JSON invalido o null devuelve 400 JSON', async () => {
    const site = createSite(variant);
    await expectJsonError(await site.postJson('/api/admin/save', '{"data": '), 400);
    await expectJsonError(await site.postJson('/api/admin/save', 'null'), 400);
  });
});

describe.each(ALL_VARIANTS)('POST /api/admin/save con rev [$name]', (variant) => {
  beforeEach(clearBucket);

  async function currentRev(site: ReturnType<typeof createSite>): Promise<string> {
    const body = await site.adminData();
    expect(typeof body.rev, 'GET /api/admin/data debe devolver rev para poder detectar conflictos').toBe('string');
    return body.rev as string;
  }

  it('con el rev vigente guarda y el rev cambia', async () => {
    await seedSite(variant);
    const site = createSite(variant);
    const rev0 = await currentRev(site);
    const products = clone(variant.products);
    (products.products as Json[])[0]!.name = 'Cambio con rev';
    expect((await site.save({ products, rev: rev0 })).status).toBe(200);
    expect(await currentRev(site)).not.toBe(rev0);
  });

  it('con un rev viejo responde 409 code "conflict" y no pisa lo guardado', async () => {
    await seedSite(variant);
    const site = createSite(variant);
    const rev0 = await currentRev(site);

    const other = clone(variant.products);
    (other.products as Json[])[0]!.name = 'Otro editor';
    expect((await site.save({ products: other, rev: rev0 })).status).toBe(200);

    const mine = clone(variant.products);
    (mine.products as Json[])[0]!.name = 'Mi edicion vieja';
    await expectJsonError(await site.save({ products: mine, rev: rev0 }), 409, 'conflict');
    expect((await site.adminData()).products).toEqual(other);
  });

  it('con force pisa aunque el rev este desactualizado', async () => {
    await seedSite(variant);
    const site = createSite(variant);
    const rev0 = await currentRev(site);
    const other = clone(variant.products);
    (other.products as Json[])[0]!.name = 'Otro editor';
    await site.save({ products: other, rev: rev0 });

    const forced = clone(variant.products);
    (forced.products as Json[])[0]!.name = 'Forzado';
    const res = await site.save({ products: forced, rev: rev0, force: true });
    expect(res.status).toBe(200);
    expect((await site.adminData()).products).toEqual(forced);
  });
});

describe('POST /api/admin/save [variante B: coleccion accessories]', () => {
  const variant = VARIANTS.b;
  beforeEach(clearBucket);

  it('guarda accessories en su propio archivo y el GET las devuelve', async () => {
    const site = createSite(variant);
    const accessories = clone(variant.accessories!);
    (accessories.accessories as Json[])[0]!.name = 'Accesorio editado';
    expect((await site.save({ data: variant.data, products: variant.products, accessories })).status).toBe(200);
    expect(await readJson(R2_KEYS.accessories)).toEqual(accessories);
    expect((await site.adminData()).accessories).toEqual(accessories);
  });

  it('guardar sin accessories no las pierde', async () => {
    await seedSite(variant);
    const site = createSite(variant);
    expect((await site.save({ products: variant.products })).status).toBe(200);
    expect((await site.adminData()).accessories).toEqual(variant.accessories);
  });

  it('data y products pasan opacos (campos extra se conservan)', async () => {
    const site = createSite(variant);
    const products = clone(variant.products);
    (products.products as Json[])[0]!.campoExtraDelSitio = { a: 1 };
    await site.save({ products });
    expect(((await site.adminData()).products.products as Json[])[0]!.campoExtraDelSitio).toEqual({ a: 1 });
  });
});

describe('POST /api/admin/save [no configurada la coleccion accessories]', () => {
  beforeEach(clearBucket);
  it('variante A ignora o rechaza accessories pero no la guarda', async () => {
    const site = createSite(VARIANTS.a);
    const res = await site.save({ products: VARIANTS.a.products, accessories: { accessories: [{ id: 1 }] } });
    expect([200, 400]).toContain(res.status);
    expect(await readJson(R2_KEYS.accessories)).toBeNull();
  });
});

describe.each(ALL_VARIANTS)('POST /api/admin/save: deploy hook [$name]', (variant) => {
  beforeEach(clearBucket);

  const withHook = (extra: Json = {}) => createSite(variant, { env: { DEPLOY_HOOK_URL: HOOK_URL, ...extra } });

  it('con hook configurado lo dispara (POST) y responde deploy.triggered=true', async () => {
    const hook = mockHook('ok');
    const res = await withHook().save({ data: variant.data, products: variant.products });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.deploy).toMatchObject({ triggered: true });
    expect(hook.calls).toHaveLength(1);
    expect(hook.calls[0]!.method).toBe('POST');
    expect(hook.calls[0]!.url).toBe(HOOK_URL);
    expect(JSON.stringify(body)).not.toContain(HOOK_SECRET_PART);
  });

  it('mantiene los campos que lee el panel (hasDeployHook, redeployTriggered)', async () => {
    mockHook('ok');
    const body = (await (await withHook().save({ products: variant.products })).json()) as Json;
    expect(body.hasDeployHook).toBe(true);
    expect(body.redeployTriggered).toBe(true);
  });

  it('el User-Agent del hook es configurable (default GammaStudio-CMS)', async () => {
    const hook = mockHook('ok');
    await withHook().save({ products: variant.products });
    expect(hook.calls[0]!.headers.get('user-agent')).toBe('GammaStudio-CMS');

    const hook2 = mockHook('ok');
    const site = createSite(variant, {
      env: { DEPLOY_HOOK_URL: HOOK_URL },
      config: (c) => ({ ...c, deploy: { ...c.deploy, userAgent: 'Sitio-Test-UA' } }),
    });
    await site.save({ products: variant.products });
    expect(hook2.calls.at(-1)!.headers.get('user-agent')).toBe('Sitio-Test-UA');
  });

  it('si el hook falla, el save igual responde 200 con deploy.triggered=false', async () => {
    mockHook('fail');
    const res = await withHook().save({ products: variant.products });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.deploy.triggered).toBe(false);
    expect(JSON.stringify(body)).not.toContain(HOOK_SECRET_PART);
  });

  it('si el hook no responde, corta por timeout y el save sigue en 200', async () => {
    mockHook('hang');
    const site = createSite(variant, {
      env: { DEPLOY_HOOK_URL: HOOK_URL },
      config: (c) => ({ ...c, deploy: { ...c.deploy, timeoutMs: 50 } }),
    });
    const t0 = Date.now();
    const res = await site.save({ products: variant.products });
    expect(res.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(3000);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.deploy.triggered).toBe(false);
    expect(typeof body.deploy.error).toBe('string');
    // el dato quedo guardado igual
    expect((await site.adminData()).products).toEqual(variant.products);
  });

  it('sin hook configurado responde 200 con deploy.triggered=false y no hace requests', async () => {
    const hook = mockHook('ok');
    const res = await createSite(variant).save({ products: variant.products });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.deploy.triggered).toBe(false);
    expect(body.hasDeployHook).toBe(false);
    expect(hook.calls).toHaveLength(0);
  });
});

describe('POST /api/admin/save: limpieza de imagenes', () => {
  const variant = VARIANTS.a;
  beforeEach(clearBucket);

  it('borra imagenes del producto eliminado por comparacion exacta de keys y conserva las demas', async () => {
    const products = {
      products: [
        { id: 'a', name: 'A', images: ['/images/a.webp'] },
        { id: 'b', name: 'B', images: ['/images/xa.webp'] },
      ],
    };
    await seedSite(variant, { products });
    await seedImage('images/a.webp', IMG.webp, MIME.webp);
    await seedImage('images/xa.webp', IMG.webp, MIME.webp);

    const site = createSite(variant);
    const res = await site.save({ products: { products: [products.products[1]] } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    if ('deletedImages' in body) expect(Array.isArray(body.deletedImages)).toBe(true);

    const keys = await listKeys('images/');
    expect(keys).not.toContain('images/a.webp');
    expect(keys).toContain('images/xa.webp');
  });
});
