import { describe, expect, it } from 'vitest';
import { applyInternalFields } from '../../src/public/visibility';

const input = () => ({
  data: { costo: 'dato del sitio' },
  products: {
    migrated: true,
    products: [{ id: 'a', hidden: true, costo: 1, nota: 'n' }, { id: 'b', hidden: false, costo: 2 }],
    accessories: [{ id: 'c', costo: 3 }],
  },
});

describe('applyInternalFields', () => {
  it('vacio: devuelve todo igual', () => {
    expect(applyInternalFields(input(), [])).toEqual(input());
  });
  it('quita solo los campos de cada item de cada coleccion; hidden se publica', () => {
    const out = applyInternalFields(input(), ['costo', 'nota']);
    expect(out.products.products).toEqual([{ id: 'a', hidden: true }, { id: 'b', hidden: false }]);
    expect(out.products.accessories).toEqual([{ id: 'c' }]);
    expect(out.products.migrated).toBe(true);
    expect(out.data).toEqual({ costo: 'dato del sitio' });
  });
  it('no muta la entrada', () => {
    const i = input();
    applyInternalFields(i, ['costo']);
    expect(i).toEqual(input());
  });
});
