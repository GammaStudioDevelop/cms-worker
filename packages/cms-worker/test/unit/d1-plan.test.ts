import { describe, expect, it } from 'vitest';
import { planDataSync, planItemSync, stableHash } from '../../src/storage/d1-plan';
import type { D1ItemMapper } from '../../src/storage/types';

describe('stableHash (vectores dorados generados con la implementación del sitio de referencia)', () => {
  const golden: [unknown, string][] = [
    [null, 'x0xxgk'],
    [0, 'epw9f3'],
    [1, 'efwnq4'],
    [-1.5, '7qt3z2'],
    [1e21, '1eohnn9'],
    [true, 'lk2v39'],
    [false, '324swo'],
    ['', '1yz14zp'],
    ['hola', '1hgyjf3'],
    ['ñandú ü €', '1neln1x'],
    [[], 'w7k42t'],
    [{}, 'nf0rvp'],
    [[1, 'a', null], 'bwyce4'],
    [{ b: 1, a: 2 }, '1cnvx7n'],
    [{ a: 2, b: 1 }, '1cnvx7n'],
    [{ z: { y: [{ d: 1, c: 2 }], x: null }, a: 'á', B: 'mayús', b: 'minús', _rev: 'x', '10': 1, '9': 2 }, '900o3p'],
    [
      {
        id: 'item-1',
        name: 'Producto uno',
        price: 1000,
        images: [{ url: 'https://example.test/images/a.webp', r2Key: 'images/a.webp' }],
        categories: ['Hogar', 'Cocina'],
        attributes: { color: 'rojo' },
        publishedAt: 1700000000000,
        hidden: false,
      },
      '1nrm1tu',
    ],
    [{ website: { title: 'Tienda', phone: '+00' }, lifecycle: { expirationMonths: 3 }, categories: [] }, '15u9cv9'],
    [{ é: 1, e: 2, f: 3, É: 4, Z: 5, a: 6 }, '4xlmp2'],
    [{ emoji: '😀', u: undefined, nested: { arr: [undefined, () => 1] } }, 'hy7na6'],
  ];
  it.each(golden.map((g, i) => [i, ...g] as const))('vector %i', (_i, value, expected) => {
    expect(stableHash(value)).toBe(expected);
  });

  it('no depende del orden de las claves', () => {
    expect(stableHash({ x: { b: 1, a: [{ d: 1, c: 2 }] } })).toBe(stableHash({ x: { a: [{ c: 2, d: 1 }], b: 1 } }));
  });
});

// ---------------------------------------------------------------------------- planItemSync

interface T {
  id: string;
  name: string;
  v: number;
  /** override manual de un campo del servidor (=> forceWrite). */
  exp?: boolean;
  active?: boolean;
}

const mapper = {
  collection: 'products',
  id: (x: T) => x.id,
  name: (s: T) => s.name,
  isActive: (s: T) => s.active !== false,
  editable: (x: T) => ({ id: x.id, name: x.name, v: x.v }),
  prepare: (item: T) => ({ item, forceWrite: item.exp === true }),
} as unknown as D1ItemMapper<T, T>;

const rev = (x: T) => stableHash(mapper.editable(x));
const s = (id: string, v: number, extra: Partial<T> = {}): T => ({ id, name: `N${id}`, v, ...extra });

const plan = (stored: T[], incoming: T[], known?: Record<string, string>) =>
  planItemSync({ mapper, stored, incoming, ...(known ? { knownItems: new Map(Object.entries(known)) } : {}), now: 0 });

describe('planItemSync', () => {
  it('aplica una edición cuando base == actual', () => {
    const p = plan([s('a', 1)], [s('a', 2)], { a: rev(s('a', 1)) });
    expect(p.conflicts).toEqual([]);
    expect(p.write.map((x) => x.v)).toEqual([2]);
    expect(p.stats).toMatchObject({ updated: 1, created: 0, unchanged: 0 });
    expect(p.sent).toEqual(['a']);
  });

  it('sin cambios: entrante == actual (aunque la base sea vieja)', () => {
    const p = plan([s('a', 1)], [s('a', 1)], { a: 'vieja' });
    expect(p.conflicts).toEqual([]);
    expect(p.write).toEqual([]);
    expect(p.stats.unchanged).toBe(1);
  });

  it('keepServer: cambió en el servidor y el panel no lo tocó', () => {
    const base = rev(s('a', 1));
    const p = plan([s('a', 5)], [s('a', 1)], { a: base });
    expect(p.conflicts).toEqual([]);
    expect(p.keepServer).toEqual(['a']);
    expect(p.write).toEqual([]);
    expect(p.sent).toEqual([]);
    expect(p.stats).toMatchObject({ keptServer: 1, trashedElsewhere: 0, unchanged: 0 });
  });

  it('trashedElsewhere: el panel lo conocía y ya no está activo (no se revive)', () => {
    const p = plan([s('a', 1, { active: false })], [s('a', 2)], { a: rev(s('a', 1)) });
    expect(p.conflicts).toEqual([]);
    expect(p.keepServer).toEqual(['a']);
    expect(p.write).toEqual([]);
    expect(p.stats).toMatchObject({ keptServer: 0, trashedElsewhere: 1, created: 0 });
  });

  it('conflicto edited: cambió en el servidor y en el panel', () => {
    const p = plan([s('a', 5)], [s('a', 2)], { a: rev(s('a', 1)) });
    expect(p.conflicts).toEqual([{ id: 'a', name: 'Na', reason: 'edited' }]);
    // Con force se escribiría lo del panel.
    expect(p.write.map((x) => x.v)).toEqual([2]);
  });

  it('conflicto deleted: activo, no vino, base conocida distinta de la actual', () => {
    const p = plan([s('a', 5), s('b', 1)], [s('b', 1)], { a: rev(s('a', 1)), b: rev(s('b', 1)) });
    expect(p.conflicts).toEqual([{ id: 'a', name: 'Na', reason: 'deleted' }]);
    expect(p.remove).toEqual(['a']);
  });

  it('borrado limpio: base == actual => papelera sin conflicto', () => {
    const p = plan([s('a', 1), s('b', 1)], [s('b', 1)], { a: rev(s('a', 1)), b: rev(s('b', 1)) });
    expect(p.conflicts).toEqual([]);
    expect(p.remove).toEqual(['a']);
    expect(p.stats).toMatchObject({ deleted: 1, unchanged: 1, preserved: 0 });
  });

  it('forceWrite: nunca "sin cambios" y nunca keepServer', () => {
    const p1 = plan([s('a', 1)], [s('a', 1, { exp: true })], { a: rev(s('a', 1)) });
    expect(p1.write).toHaveLength(1);
    expect(p1.stats.updated).toBe(1);
    // Cambió en el servidor, el panel no tocó los campos editables pero trae override => conflicto.
    const p2 = plan([s('a', 5)], [s('a', 1, { exp: true })], { a: rev(s('a', 1)) });
    expect(p2.conflicts.map((c) => c.reason)).toEqual(['edited']);
    expect(p2.keepServer).toEqual([]);
  });

  it("base '' (desconocida): cambio => conflicto edited; faltante => deleted", () => {
    const p = plan([s('a', 1), s('b', 1)], [s('a', 2)], { a: '', b: '' });
    expect(p.conflicts).toEqual([
      { id: 'a', name: 'Na', reason: 'edited' },
      { id: 'b', name: 'Nb', reason: 'deleted' },
    ]);
  });

  it('preserved: activos que el panel no conocía no se tocan', () => {
    const p = plan([s('a', 1), s('nuevo', 1)], [s('a', 1)], { a: rev(s('a', 1)) });
    expect(p.remove).toEqual([]);
    expect(p.stats).toMatchObject({ preserved: 1, deleted: 0 });
  });

  it('alta: no existe y el panel no lo conocía', () => {
    const p = plan([], [s('x', 1)], {});
    expect(p.write.map((x) => x.id)).toEqual(['x']);
    expect(p.stats.created).toBe(1);
  });

  it('ids repetidos => CmsValidationError con "ID duplicado: <id>"', () => {
    expect(() => plan([], [s('a', 1), s('b', 1), s('a', 2)])).toThrowError(
      expect.objectContaining({ name: 'CmsValidationError', details: ['ID duplicado: a'] }),
    );
  });

  it('modo clásico: sin conflictos ni keepServer; faltantes a la papelera', () => {
    const p = plan([s('a', 5), s('b', 1), s('c', 1, { active: false })], [s('a', 2), s('c', 3)]);
    expect(p.conflicts).toEqual([]);
    expect(p.keepServer).toEqual([]);
    expect(p.remove).toEqual(['b']);
    expect(p.stats).toEqual({ created: 1, updated: 1, deleted: 1, unchanged: 0, preserved: 0, keptServer: 0, trashedElsewhere: 0 });
  });
});

describe('planDataSync', () => {
  it('sin base => apply', () => expect(planDataSync({ currentRev: 'c', incomingRev: 'i' })).toBe('apply'));
  it('entrante == actual => apply', () => expect(planDataSync({ currentRev: 'c', incomingRev: 'c', knownDataRev: 'x' })).toBe('apply'));
  it('base == actual => apply', () => expect(planDataSync({ currentRev: 'c', incomingRev: 'i', knownDataRev: 'c' })).toBe('apply'));
  it('entrante == base => skip', () => expect(planDataSync({ currentRev: 'c', incomingRev: 'b', knownDataRev: 'b' })).toBe('skip'));
  it('todo distinto => conflict', () => expect(planDataSync({ currentRev: 'c', incomingRev: 'i', knownDataRev: 'b' })).toBe('conflict'));
  it("base '' => conflict si cambió", () => expect(planDataSync({ currentRev: 'c', incomingRev: 'i', knownDataRev: '' })).toBe('conflict'));
});
