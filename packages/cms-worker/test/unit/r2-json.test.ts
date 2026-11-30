import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { createR2JsonStorage, findDuplicateIds, imageKeyFromString } from '../../src/storage/r2-json';
import { clearBucket, listKeys } from '../helpers/security';

const make = (over: Partial<Parameters<typeof createR2JsonStorage>[0]> = {}) =>
  createR2JsonStorage({ bucket: env.BUCKET, collections: ['products'], internalFields: [], imagePrefix: '/images/', ...over });

const readJson = async (key: string) => JSON.parse(await (await env.BUCKET.get(key))!.text());

beforeEach(() => clearBucket(env.BUCKET));

describe('r2-json: load/save', () => {
  it('bucket vacio => source empty', async () => {
    const r = await make().load();
    expect(r).toMatchObject({ data: null, products: null, source: 'empty' });
    expect((await make().publicData()).source).toBe('empty');
  });

  it('guarda y carga en las keys esperadas, con extra', async () => {
    const s = make({ collections: ['products', 'accessories'] });
    const res = await s.save({ data: { a: 1 }, products: { products: [{ id: 1 }] }, extra: { accessories: { accessories: [{ id: 2 }] }, otra: { x: 1 } } });
    expect(res.ok).toBe(true);
    expect(await listKeys(env.BUCKET, 'data/')).toEqual(['data/accessories.json', 'data/data.json', 'data/products.json']);
    const l = await s.load();
    expect(l.source).toBe('r2');
    expect(l.extra.accessories).toEqual({ accessories: [{ id: 2 }] });
    expect(l.extra.otra).toBeUndefined();
    if (res.ok) expect(res.rev).toBe(l.rev);
  });

  it('backup .prev.json de lo anterior y 1 solo nivel', async () => {
    const s = make();
    await s.save({ products: { products: [{ id: 'v1' }] } });
    expect(await listKeys(env.BUCKET, 'data/products.prev')).toEqual([]);
    await s.save({ products: { products: [{ id: 'v2' }] } });
    await s.save({ products: { products: [{ id: 'v3' }] } });
    expect(await readJson('data/products.prev.json')).toEqual({ products: [{ id: 'v2' }] });
  });

  it('knownRev vigente guarda; viejo => conflicto sin pisar; force pisa', async () => {
    const s = make();
    await s.save({ data: { v: 0 }, products: { products: [] } });
    const rev0 = (await s.load()).rev;
    expect((await s.save({ products: { products: [{ id: 'a' }] }, knownRev: rev0 })).ok).toBe(true);
    const r = await s.save({ products: { products: [{ id: 'mine' }] }, knownRev: rev0 });
    expect(r).toMatchObject({ ok: false, conflict: true });
    expect((await s.load()).products).toEqual({ products: [{ id: 'a' }] });
    if (!r.ok && 'conflict' in r) expect(r.currentRev).toBe((await s.load()).rev);
    expect((await s.save({ products: { products: [{ id: 'f' }] }, knownRev: rev0, force: true })).ok).toBe(true);
    expect((await s.load()).products).toEqual({ products: [{ id: 'f' }] });
  });

  it('knownRev invalido => conflicto', async () => {
    const s = make();
    expect(await s.save({ products: {}, knownRev: 'basura' })).toMatchObject({ ok: false, conflict: true });
  });

  it('knownRev con archivo inexistente y luego creado por otro => conflicto', async () => {
    const s = make();
    const rev0 = (await s.load()).rev;
    await s.save({ products: { products: [] } });
    expect(await s.save({ products: { products: [1] }, knownRev: rev0 })).toMatchObject({ conflict: true });
  });
});

describe('r2-json: publicData / internalFields', () => {
  it('sin internalFields no quita nada; con internalFields quita de cada coleccion y deja hidden', async () => {
    const products = { products: [{ id: 1, wholesaleId: 'W', hidden: true }] };
    const acc = { accessories: [{ id: 2, wholesaleId: 'W2' }] };
    await make({ collections: ['products', 'accessories'] }).save({ data: { a: 1 }, products, extra: { accessories: acc } });
    const plain = await make({ collections: ['products', 'accessories'] }).publicData();
    expect(plain.products).toEqual(products);
    const s = make({ collections: ['products', 'accessories'], internalFields: ['wholesaleId'] });
    const pub = await s.publicData();
    expect(pub.products).toEqual({ products: [{ id: 1, hidden: true }] });
    expect(pub.extra.accessories).toEqual({ accessories: [{ id: 2 }] });
    expect(pub.source).toBe('r2');
    expect((await s.load()).products).toEqual(products);
  });
});

describe('r2-json: settings', () => {
  it('merge en private/settings.json y undefined borra', async () => {
    const s = make();
    expect(await s.getSettings()).toEqual({});
    await s.saveSettings({ deployHookUrl: 'https://x/y' });
    await s.saveSettings({ lastDeploy: { at: 't', ok: true } });
    expect(await readJson('private/settings.json')).toEqual({ deployHookUrl: 'https://x/y', lastDeploy: { at: 't', ok: true } });
    await s.saveSettings({ deployHookUrl: undefined });
    expect((await s.getSettings()).deployHookUrl).toBeUndefined();
  });
});

describe('r2-json: referencedImageKeys', () => {
  it('compara keys exactas, no substring', async () => {
    const s = make();
    await s.save({
      data: { hero: 'https://site.test/images/hero.avif', note: 'ver /images/nota.png en el texto' },
      products: { products: [{ id: 1, images: ['/images/xa.webp', '/images/dir%20x/b.webp?v=2', 'otra/images/a.webp', '/media/z.webp'] }] },
    });
    const keys = await make({ ownHosts: ['site.test'] }).referencedImageKeys();
    expect([...keys].sort()).toEqual(['images/dir x/b.webp', 'images/hero.avif', 'images/xa.webp']);
    expect(keys.has('images/a.webp')).toBe(false);
  });

  it('imageKeyFromString: rechaza traversal y malformados', () => {
    expect(imageKeyFromString('/images/../data/data.json', '/images/')).toBeNull();
    expect(imageKeyFromString('/images/%E0%A4%A', '/images/')).toBeNull();
    expect(imageKeyFromString('/images/', '/images/')).toBeNull();
    expect(imageKeyFromString('/media/a.webp', '/media/')).toBe('media/a.webp');
  });
});

describe('r2-json: stampDates', () => {
  const items = (r: any) => r.products.products as any[];

  it('desactivado por defecto', async () => {
    const s = make();
    await s.save({ products: { products: [{ id: 1 }] } });
    expect(items(await s.load())[0].createdAt).toBeUndefined();
  });

  it('crea createdAt/updatedAt, conserva createdAt y solo mueve updatedAt si cambia el contenido', async () => {
    const s = make({ stampDates: true });
    await s.save({ products: { products: [{ id: 1, name: 'A', price: 1 }, { id: 2, name: 'B' }] } });
    const first = items(await s.load());
    expect(first[0].createdAt).toBeTypeOf('string');
    expect(first[0].updatedAt).toBe(first[0].createdAt);

    await new Promise((r) => setTimeout(r, 5));
    await s.save({ products: { products: [{ price: 1, name: 'A', id: 1 }, { id: 2, name: 'B2' }, { id: 3 }] } });
    const second = items(await s.load());
    expect(second[0].createdAt).toBe(first[0].createdAt);
    expect(second[0].updatedAt).toBe(first[0].updatedAt);
    expect(second[1].createdAt).toBe(first[1].createdAt);
    expect(second[1].updatedAt).not.toBe(first[1].updatedAt);
    expect(second[2].createdAt).toBeTypeOf('string');
  });
});


describe('r2-json: CAS interno y backup coherente', () => {
  it('dos saves concurrentes sin rev: no se pierde ninguno y .prev es la version previa real', async () => {
    const s = make();
    await s.save({ products: { products: [{ id: 'v0' }] } });
    const A = { products: [{ id: 'A' }] };
    const B = { products: [{ id: 'B' }] };
    const [ra, rb] = await Promise.all([s.save({ products: A }), s.save({ products: B })]);
    expect(ra.ok && rb.ok).toBe(true);
    const final = await readJson('data/products.json');
    const prev = await readJson('data/products.prev.json');
    expect([A, B]).toContainEqual(final);
    expect([A, B]).toContainEqual(prev);
    expect(final).not.toEqual(prev);
  });

  it('si pierde la carrera, reintenta y el backup es el contenido del interloper', async () => {
    const real = env.BUCKET;
    await make().save({ products: { products: [{ id: 'v0' }] } });
    let first = true;
    const bucket = new Proxy(real, {
      get(t, p) {
        if (p === 'put') {
          return async (key: string, ...rest: any[]) => {
            if (first && key === 'data/products.json') {
              first = false;
              await real.put(key, JSON.stringify({ products: [{ id: 'interloper' }] }));
            }
            return (real.put as any)(key, ...rest);
          };
        }
        const v = (t as any)[p];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }) as R2Bucket;
    const s = make({ bucket });
    const r = await s.save({ products: { products: [{ id: 'mine' }] } });
    expect(r.ok).toBe(true);
    expect(await readJson('data/products.json')).toEqual({ products: [{ id: 'mine' }] });
    expect(await readJson('data/products.prev.json')).toEqual({ products: [{ id: 'interloper' }] });
  });

  it('tras 3 intentos fallidos => conflicto; con knownRev viejo no reintenta', async () => {
    await make().save({ products: { products: [{ id: 'v0' }] } });
    let puts = 0;
    const bucket = new Proxy(env.BUCKET, {
      get(t, p) {
        if (p === 'put') return async (key: string, ...rest: any[]) => (key === 'data/products.json' ? (puts++, null) : (t.put as any)(key, ...rest));
        const v = (t as any)[p];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }) as R2Bucket;
    const s = make({ bucket });
    expect(await s.save({ products: { products: [] } })).toMatchObject({ ok: false, conflict: true });
    expect(puts).toBe(3);
    puts = 0;
    const rev = (await s.load()).rev;
    expect(await s.save({ products: { products: [] }, knownRev: rev })).toMatchObject({ conflict: true });
    expect(puts).toBe(1);
  });

  it('written: false si no hay nada que guardar; true si hay escritura', async () => {
    const s = make();
    expect(await s.save({})).toMatchObject({ ok: true, written: false, removedImageKeys: [] });
    expect(await s.save({ data: {} })).toMatchObject({ ok: true, written: true });
  });
});

describe('r2-json: imagenes removidas', () => {
  it('devuelve solo keys de items eliminados que ya no se referencian en ningun lado', async () => {
    const s = make({ collections: ['products', 'accessories'] });
    await s.save({
      data: { hero: '/images/shared.webp' },
      products: { products: [{ id: 'a', images: ['/images/a.webp', '/images/shared.webp'] }, { id: 'b', images: ['/images/xa.webp'] }, { id: 'c', images: ['/images/inacc.webp'] }] },
      extra: { accessories: { accessories: [{ id: 'z', images: ['/images/inacc.webp'] }] } },
    });
    const r = await s.save({ products: { products: [{ id: 'b', images: ['/images/xa.webp'] }] } });
    expect(r.ok && r.removedImageKeys).toEqual(['images/a.webp']);
  });

  it('no calcula nada si el put no ganó', async () => {
    const s = make();
    await s.save({ products: { products: [{ id: 'a', images: ['/images/a.webp'] }] } });
    const r = await s.save({ products: { products: [] }, knownRev: 'x.y' });
    expect(r.ok).toBe(false);
    expect((await s.referencedImageKeys()).has('images/a.webp')).toBe(true);
  });
});

describe('r2-json: ids duplicados', () => {
  it('findDuplicateIds separa identicos de distintos', () => {
    const r = findDuplicateIds([{ id: 1, a: 1, b: 2 }, { b: 2, id: 1, a: 1 }, { id: 2, n: 1 }, { id: 2, n: 2 }, { id: 3 }, { name: 'sin id' }, null]);
    expect(r).toEqual({ identical: ['1'], conflicting: ['2'] });
    expect(findDuplicateIds([{ k: 'x' }, { k: 'x' }], 'k').identical).toEqual(['x']);
  });

  it('default collapse-identical: colapsa copias identicas conservando la primera', async () => {
    const s = make();
    await s.save({ products: { products: [{ id: 1, n: 'a' }, { id: 2 }, { id: 1, n: 'a' }] } });
    expect((await s.load()).products).toEqual({ products: [{ id: 1, n: 'a' }, { id: 2 }] });
  });

  it('collapse-identical: contenido distinto => error duplicate y no escribe', async () => {
    const s = make({ collections: ['products', 'accessories'] });
    const r = await s.save({ products: { products: [{ id: 1 }] }, extra: { accessories: { accessories: [{ id: 'q', n: 1 }, { id: 'q', n: 2 }] } } });
    expect(r).toEqual({ ok: false, duplicate: true, collection: 'accessories', ids: ['q'] });
    expect(await env.BUCKET.head('data/products.json')).toBeNull();
  });

  it('reject y allow', async () => {
    const dup = { products: [{ id: 1 }, { id: 1 }] };
    expect(await make({ duplicateIds: 'reject' }).save({ products: dup })).toMatchObject({ duplicate: true, ids: ['1'] });
    expect((await make({ duplicateIds: 'allow' }).save({ products: dup })).ok).toBe(true);
    expect((await make().load()).products).toEqual(dup);
  });
});

describe('r2-json: C1, L1, L4', () => {
  it('C1: documentos inexistentes => null en load y publicData', async () => {
    const s = make({ collections: ['products', 'accessories'] });
    expect(await s.publicData()).toEqual({ data: null, products: null, extra: { accessories: null }, source: 'empty' });
    expect((await s.load()).extra).toEqual({ accessories: null });
    await s.save({ data: { a: 1 } });
    const p = await s.publicData();
    expect(p.data).toEqual({ a: 1 });
    expect(p.products).toBeNull();
  });

  it('L1: conflicto en el 2do archivo no deja escrito el 1ro', async () => {
    const s = make();
    await s.save({ data: { v: 0 }, products: { products: [] } });
    const rev0 = (await s.load()).rev;
    await s.save({ products: { products: [{ id: 'otro' }] } });
    const dataBefore = await readJson('data/data.json');
    const r = await s.save({ data: { v: 'mine' }, products: { products: [{ id: 'mine' }] }, knownRev: rev0 });
    expect(r).toMatchObject({ ok: false, conflict: true });
    expect(await readJson('data/data.json')).toEqual(dataBefore);
    expect(await env.BUCKET.head('data/data.prev.json')).toBeNull();
  });

  it('L4: URL de otro host no produce key; host propio y relativas si', () => {
    expect(imageKeyFromString('https://otro.example/images/x.webp', '/images/')).toBeNull();
    expect(imageKeyFromString('https://otro.example/images/x.webp', '/images/', ['site.test'])).toBeNull();
    expect(imageKeyFromString('https://site.test/images/x.webp', '/images/', ['site.test'])).toBe('images/x.webp');
    expect(imageKeyFromString('/images/x.webp', '/images/')).toBe('images/x.webp');
  });

  it('L4: borrar un producto con imagen de otro host no marca la key local', async () => {
    const s = make({ ownHosts: ['site.test'] });
    await s.save({ products: { products: [{ id: 'a', images: ['https://cdn.otro.example/images/shared.webp'] }, { id: 'b' }] } });
    const r = await s.save({ products: { products: [{ id: 'b' }] } });
    expect(r.ok && r.removedImageKeys).toEqual([]);
  });
});
