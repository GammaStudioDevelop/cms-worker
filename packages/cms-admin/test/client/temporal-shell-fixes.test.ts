// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { addButtonLabel } from '../../src/client/api';
import { countFor } from '../../src/client/boot';
import * as collections from '../../src/client/collections';
import { createStore } from '../../src/client/store';
import { parseConfig } from '../../src/index';

const SRC = path.resolve(__dirname, '../../src');
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const config = parseConfig({
  version: 2,
  site: { id: 'fx', timeZone: 'America/Argentina/Buenos_Aires' },
  tabs: [
    {
      slug: 'productos',
      title: 'Productos',
      type: 'collection',
      default: true,
      lifetime: 'temporal',
      collection: 'products',
      fields: [{ name: 'name', label: 'Nombre', type: 'string' }],
      filter: { field: 'hidden', equals: false },
      temporal: { startField: 'publishedAt', endField: 'expiresAt', warningDays: { default: 14 } },
    },
    { slug: 'ocultos', title: 'Ocultos', type: 'view', of: 'productos', filter: { field: 'hidden', equals: true } },
    { slug: 'por-vencer', title: 'Por vencer', type: 'view', of: 'productos', filter: { temporal: 'expiring' } },
  ],
}).config;

describe('corrección 1: fieldContext vive en CmsViewContext (api.ts)', () => {
  it('ya no hay fusión de interfaces en viewKit.ts y la definición está en api.ts', () => {
    expect(read('client/viewKit.ts')).not.toMatch(/declare module/);
    expect(read('client/api.ts')).toMatch(/fieldContext: FieldContext/);
  });
});

describe('corrección 2: countFor usa el mismo filtro que la grilla', () => {
  const store = createStore();
  store.update((d) => {
    d.collections.products = {
      products: [
        { id: 1, name: 'sin la clave hidden' },
        { id: 2, name: 'visible', hidden: false },
        { id: 3, name: 'oculto', hidden: true },
        { id: 4, name: 'null', hidden: null },
      ],
    };
  });

  it('un ítem sin la clave (o null) cuenta como false en `equals: false`', () => {
    expect(countFor(config.tabs[0]!, store)).toBe(3);
    const items = store.doc.collections.products!.products as Record<string, unknown>[];
    expect(items.filter((i) => collections.matchesFilter(i, { field: 'hidden', equals: false })).length).toBe(3);
  });

  it('las pestañas `view` cuentan con la misma lógica (ocultos y estado temporal)', () => {
    expect(countFor(config.tabs[1]!, store, config)).toBe(1);
    expect(countFor(config.tabs[1]!, store)).toBeNull(); // sin config no puede ubicar la colección
    const s = createStore();
    const today = new Date().toISOString().slice(0, 10);
    s.update((d) => {
      d.collections.products = { products: [{ id: 1, expiresAt: today }, { id: 2, expiresAt: '2000-01-01' }, { id: 3 }] };
    });
    expect(countFor(config.tabs[2]!, s, config)).toBe(1);
  });
});

describe('corrección 3: botón de alta sin prefijo duplicado', () => {
  it('usa entryLabel tal cual si ya trae el verbo; si no, antepone `add`', () => {
    expect(addButtonLabel(undefined, 'Nuevo producto')).toBe('Nuevo producto');
    expect(addButtonLabel(undefined, 'nueva sucursal')).toBe('nueva sucursal');
    expect(addButtonLabel(undefined, 'Agregar socio')).toBe('Agregar socio');
    expect(addButtonLabel(undefined, 'producto')).toBe('Nuevo producto');
    expect(addButtonLabel(undefined, 'Nuevoss')).toBe('Nuevo Nuevoss');
    expect(addButtonLabel(undefined, '')).toBe('Nuevo');
    expect(addButtonLabel({ add: 'Agregar' }, 'socio')).toBe('Agregar socio');
  });

  it('CmsPage usa addButtonLabel', () => {
    expect(read('components/CmsPage.astro')).toMatch(/addButtonLabel\(labels, entryLabel\)/);
  });
});

describe('corrección 4: una sola fuente del estado temporal', () => {
  it('collections.ts no define su propio cálculo y el badge sale de temporal.ts', () => {
    expect('temporalState' in collections).toBe(false);
    expect(read('client/collections.ts')).not.toMatch(/function (temporalState|addDays)/);
    const tab = config.tabs[0]!;
    if (tab.type !== 'collection') throw new Error('x');
    const card = collections.buildCard({ name: 'x', expiresAt: '2026-01-01' }, tab, {}, { data: {}, today: '2026-06-10' });
    expect(card.badges.map((b) => b.text)).toEqual(['Vencido']);
    expect(collections.matchesViewFilter({ expiresAt: '2026-06-12' }, { temporal: 'expiring' }, tab, {}, '2026-06-10')).toBe(true);
  });
});

describe('corrección 5: clave del ítem en la respuesta de itemEndpoint', () => {
  it('el backend D1 responde `product`; `item` es el nombre genérico y no se adivina otra clave', () => {
    const product = { id: 'a', name: 'x' };
    expect(collections.pickItem({ success: true, product })).toBe(product);
    expect(collections.pickItem({ success: true, item: product })).toBe(product);
    expect(collections.pickItem({ success: true, otro: product })).toBeNull();
    expect(collections.pickItem({ success: true, product: [1] })).toBeNull();
    expect(collections.pickItem(null)).toBeNull();
    expect(collections.pickItem('x')).toBeNull();
  });
});
