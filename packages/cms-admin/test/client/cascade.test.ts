// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { countUsage, deleteInTargets, renameInTargets, targetsOf } from '../../src/client/cascade';
import { createStore } from '../../src/client/store';

const config: any = {
  tabs: [
    { slug: 'products', type: 'collection', collection: 'products', listKey: 'products' },
    { slug: 'brands', type: 'object_list', rootKey: 'brands' },
    { slug: 'notes', type: 'single' },
  ],
};
const mk = () =>
  createStore({
    doc: {
      data: { brands: [{ name: 'Acme', origin: 'Norte' }, { name: 'Zeta', origin: 'Sur' }] },
      collections: {
        products: {
          products: [
            { id: 1, category: ['Muebles', 'Hogar'], brand: 'Acme', path: 'Muebles > Sillas' },
            { id: 2, category: 'Muebles', brand: 'acme', path: 'Muebles' },
            { id: 3, category: ['Hogar', 'hogar'], brand: 'Zeta', path: 'Hogar' },
          ],
        },
      },
    },
  });
const items = (s: ReturnType<typeof mk>) => s.doc.collections.products!.products as any[];

describe('cascade', () => {
  it('renombra en campo lista y simple, sin distinguir mayúsculas', () => {
    const store = mk();
    const r = renameInTargets({ config, store }, [{ tab: 'products', field: 'category' }], ['Muebles'], ['Mobiliario']);
    expect(r.items).toBe(2);
    expect(items(store)[0].category).toEqual(['Mobiliario', 'Hogar']);
    expect(items(store)[1].category).toBe('Mobiliario');
    expect(items(store)[2].category).toEqual(['Hogar', 'hogar']);
  });

  it('deduplica la lista si el nuevo nombre ya estaba', () => {
    const store = mk();
    renameInTargets({ config, store }, [{ tab: 'products', field: 'category' }], ['Muebles'], ['Hogar']);
    expect(items(store)[0].category).toEqual(['Hogar']);
  });

  it('jerarquía con separador: renombra el prefijo y a los descendientes', () => {
    const store = mk();
    const t = [{ tab: 'products', field: 'path', separator: ' > ' }];
    const r = renameInTargets({ config, store }, t, ['Muebles'], ['Mobiliario']);
    expect(r.items).toBe(2);
    expect(items(store)[0].path).toBe('Mobiliario > Sillas');
    expect(items(store)[1].path).toBe('Mobiliario');
    expect(countUsage({ config, store }, t, [['Mobiliario']]).items).toBe(1);
    expect(countUsage({ config, store }, t, [['Mobiliario']], { subtree: true }).items).toBe(2);
  });

  it('destino genérico (no categorías): marcas de una lista de objetos y de productos', () => {
    const store = mk();
    const t = targetsOf({ referencedBy: [{ tab: 'products', field: 'brand' }, { tab: 'brands', field: 'name' }] });
    const r = renameInTargets({ config, store }, t, ['Acme'], ['Acme SA']);
    expect(r.byTarget.map((x) => x.items)).toEqual([2, 1]);
    expect(items(store)[1].brand).toBe('Acme SA');
    expect((store.doc.data.brands as any[])[0].name).toBe('Acme SA');
  });

  it('borrado: keep no toca; remove saca de la lista o vacía el campo simple', () => {
    const store = mk();
    const t = [{ tab: 'products', field: 'category' }];
    expect(deleteInTargets({ config, store }, t, [['Muebles']], 'keep').items).toBe(0);
    expect(items(store)[1].category).toBe('Muebles');
    const r = deleteInTargets({ config, store }, t, [['Muebles']], 'remove');
    expect(r.items).toBe(2);
    expect(items(store)[0].category).toEqual(['Hogar']);
    expect(items(store)[1].category).toBe('');
  });

  it('pestañas inexistentes o de otro tipo se ignoran', () => {
    const store = mk();
    const r = renameInTargets({ config, store }, [{ tab: 'nope', field: 'x' }, { tab: 'notes', field: 'x' }], ['a'], ['b']);
    expect(r.items).toBe(0);
  });

  it('targetsOf lee cascade o referencedBy y conserva separator', () => {
    expect(targetsOf({ cascade: [{ tab: 'a', field: 'b', separator: '/' } as any] })).toEqual([{ tab: 'a', field: 'b', separator: '/' }]);
    expect(targetsOf({})).toEqual([]);
  });
});
