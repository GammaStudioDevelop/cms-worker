// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getView } from '../../src/client/api';
import { configureAdminFetch } from '../../src/client/http';
import '../../src/client/views/view';
import { parseConfig } from '../../src/index';
import type { CmsConfig } from '../../src/config/types';
import { $, $$, astroBody, click, setup, tick, typeInto, type Harness } from './helpers';

type P = Record<string, unknown>;
let h: Harness | null = null;
let unmount: (() => void) | void;
const fetchCalls: { url: string; method: string; body: unknown }[] = [];

beforeEach(() => {
  localStorage.clear();
  fetchCalls.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-10T15:00:00Z')); // 12:00 en Buenos Aires
});
afterEach(() => {
  unmount?.();
  h?.cleanup();
  h = null;
  vi.useRealTimers();
  configureAdminFetch({ fetchImpl: undefined });
  document.body.replaceChildren();
});

const products = (): P[] => [
  { id: 'a', name: 'Vence en 3 días', price: 100, publishedAt: '2026-01-01', expiresAt: '2026-06-13' },
  { id: 'b', name: 'Vence hoy', price: 200, publishedAt: '2026-01-01', expiresAt: '2026-06-10' },
  { id: 'c', name: 'Vencido', price: 300, publishedAt: '2026-01-01', expiresAt: '2026-06-01' },
  { id: 'd', name: 'Vigente', price: 400, publishedAt: '2026-01-01', expiresAt: '2027-01-01' },
  { id: 'e', name: 'Permanente', price: 500 },
];

function raw(extra: P = {}, via: 'draft' | 'endpoint' = 'draft'): P {
  return {
    version: 2,
    site: { id: 't', timeZone: 'America/Argentina/Buenos_Aires' },
    ...extra,
    tabs: [
      {
        slug: 'productos',
        title: 'Productos',
        type: 'collection',
        default: true,
        lifetime: 'temporal',
        collection: 'products',
        entryLabel: 'producto',
        fields: [
          { name: 'name', label: 'Nombre', type: 'string' },
          { name: 'price', label: 'Precio', type: 'number' },
          { name: 'publishedAt', label: 'Publicado', type: 'date' },
          { name: 'expiresAt', label: 'Vence', type: 'date' },
        ],
        card: { title: 'name', subtitle: 'price', subtitleFormat: 'currency', dates: ['publishedAt', 'expiresAt'] },
        temporal: { startField: 'publishedAt', endField: 'expiresAt', warningDays: { default: 14 }, extend: { options: [1, 3, 12], max: 24, via } },
      },
      { slug: 'por-vencer', title: 'Por vencer', type: 'view', of: 'productos', filter: { temporal: 'expiring' } },
      { slug: 'vencidos', title: 'Vencidos', type: 'view', of: 'productos', filter: { temporal: 'expired' } },
    ],
  };
}

function open(config: CmsConfig, slug: string, items: P[] = products(), data: P = {}): Harness {
  const x = setup(config, slug, { data, collections: { products: { products: items } } });
  x.root.replaceChildren();
  document.body.insertAdjacentHTML('beforeend', astroBody('views/CmsTemporalList.astro').replace(/\{[^}]*\}/g, '') + astroBody('views/CmsTemporalRow.astro'));
  // El componente real va dentro de #cms-view-root.
  const list = document.querySelector('[data-cms-view-body]')!;
  x.root.append(list);
  h = x;
  return x;
}

const titles = () => $$('[data-slot="title"]', $('[data-cms-temporal-mount]')).map((e) => e.textContent);
const rows = () => $$('article', $('[data-cms-temporal-mount]'));
const mount = (x: Harness) => (unmount = getView('view')!(x.ctx) as () => void);

describe('lista temporal: estados', () => {
  it('por vencer: hoy y los próximos 14 días, ordenados por fecha; sin vencidos ni permanentes', () => {
    const x = open(parseConfig(raw()).config, 'por-vencer');
    mount(x);
    expect(titles()).toEqual(['Vence hoy', 'Vence en 3 días']);
    expect(x.setCount).toHaveBeenLastCalledWith(2);
    expect($('[data-slot="intro"]').textContent).toContain('14 días');
    expect($('[data-slot="status-before"]', rows()[0]!).textContent).toBe('Publicado el 1 ene 2026 · vence el ');
    expect($('[data-slot="status-after"]', rows()[0]!).textContent).toBe(' (hoy)');
    expect($('[data-slot="status-after"]', rows()[1]!).textContent).toBe(' (en 3 días)');
  });

  it('vencidos: solo los que pasaron su fin, con "venció el" y "hace N días"', () => {
    const x = open(parseConfig(raw()).config, 'vencidos');
    mount(x);
    expect(titles()).toEqual(['Vencido']);
    expect($('[data-slot="status-before"]', rows()[0]!).textContent).toContain('venció el ');
    expect($('[data-slot="status-after"]', rows()[0]!).textContent).toBe(' (hace 9 días)');
    expect(x.setCount).toHaveBeenLastCalledWith(1);
  });

  it('el umbral de aviso configurable cambia qué entra en "por vencer"', () => {
    const cfg = parseConfig(raw()).config;
    (cfg.tabs[0] as { temporal: { warningDays: { default: number } } }).temporal.warningDays.default = 2;
    const x = open(cfg, 'por-vencer');
    mount(x);
    expect(titles()).toEqual(['Vence hoy']);
  });

  it('respeta la zona horaria: a las 22:30 de Buenos Aires un ítem que vence "ayer UTC" sigue por vencer', () => {
    vi.setSystemTime(new Date('2026-06-11T01:30:00Z')); // 22:30 del 10 en Buenos Aires
    const x = open(parseConfig(raw()).config, 'vencidos');
    mount(x);
    expect(titles()).toEqual(['Vencido']); // "Vence hoy" (10) no venció todavía para el sitio
  });

  it('lista vacía y búsqueda sin resultados', async () => {
    const x = open(parseConfig(raw()).config, 'vencidos', [{ id: 'z', name: 'Nuevo', expiresAt: '2030-01-01' }]);
    mount(x);
    expect($('[data-cms-temporal-mount]').textContent).toContain('Nada vencido');
    unmount?.();
    const y = open(parseConfig(raw()).config, 'por-vencer');
    mount(y);
    typeInto($('#cms-search') as HTMLInputElement, 'zzz');
    expect($('[data-cms-temporal-mount]').textContent).toContain('No se encontraron resultados');
    typeInto($('#cms-search') as HTMLInputElement, 'hoy');
    expect(titles()).toEqual(['Vence hoy']);
  });
});

describe('extender en el borrador', () => {
  const months = (row: HTMLElement) => $('[data-slot="months"]', row) as HTMLInputElement;

  it('suma N meses desde el fin vigente, notifica y la fila pasa de lista', () => {
    const x = open(parseConfig(raw()).config, 'por-vencer');
    mount(x);
    const first = rows()[1]!; // "Vence en 3 días"
    typeInto(months(first), '3');
    click($('[data-action="extend"]', first));
    const item = (x.store.doc.collections.products!.products as P[]).find((p) => p.id === 'a')!;
    expect(item.expiresAt).toBe('2026-09-13');
    expect(titles()).toEqual(['Vence hoy']); // salió de "por vencer": se actualiza con el store
    expect(document.getElementById('cms-toast-container')?.textContent).toContain('Guardar');
  });

  it('un ítem vencido se extiende desde hoy', () => {
    const x = open(parseConfig(raw()).config, 'vencidos');
    mount(x);
    typeInto(months(rows()[0]!), '1');
    click($('[data-action="extend"]', rows()[0]!));
    expect((x.store.doc.collections.products!.products as P[])[2]!.expiresAt).toBe('2026-07-10');
    expect($('[data-cms-temporal-mount]').textContent).toContain('Nada vencido');
  });

  it('rechaza meses fuera de 1..max (de la config) sin tocar los datos', () => {
    const x = open(parseConfig(raw()).config, 'por-vencer');
    mount(x);
    const row = rows()[0]!;
    for (const bad of ['0', '25', '']) {
      typeInto(months(row), bad);
      click($('[data-action="extend"]', row));
    }
    expect((x.store.doc.collections.products!.products as P[])[1]!.expiresAt).toBe('2026-06-10');
    expect(document.getElementById('cms-toast-container')?.textContent).toContain('entre 1 y 24 meses');
  });

  it('stepper: tope en max, mínimo 1 y atajos de `extend.options`', () => {
    const x = open(parseConfig(raw()).config, 'por-vencer');
    mount(x);
    const row = rows()[0]!;
    const input = months(row);
    expect(input.value).toBe('6'); // meses de vida por defecto
    expect($$('[data-preset]', row).map((b) => b.textContent)).toEqual(['+1', '+3', '+12']);
    click($('[data-preset="12"]', row));
    expect(input.value).toBe('12');
    typeInto(input, '24');
    expect(($('[data-action="plus"]', row) as HTMLButtonElement).disabled).toBe(true);
    click($('[data-action="plus"]', row));
    expect(input.value).toBe('24');
    typeInto(input, '1');
    expect(($('[data-action="minus"]', row) as HTMLButtonElement).disabled).toBe(true);
  });

  it('`extend.options: []` no dibuja atajos y el stepper sigue andando', () => {
    const r = raw();
    r.tabs[0].temporal.extend.options = [];
    const x = open(parseConfig(r).config, 'por-vencer');
    mount(x);
    const row = rows()[0]!;
    expect($$('[data-preset]', row)).toHaveLength(0);
    expect($('[data-slot="presets"]', row)).toBeNull();
    click($('[data-action="plus"]', row));
    expect(months(row).value).toBe('7');
  });
});

describe('capacidades del backend (`temporalEndpoints`)', () => {
  const endpointsConfig = () =>
    parseConfig(raw({ capabilities: { itemEndpoint: '/products/{id}', temporalEndpoints: { list: '/lifecycle', extend: '/products/{id}/extend' } } }, 'endpoint')).config;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const useFetch = (handler: (url: string, method: string, body: unknown) => Response) =>
    configureAdminFetch({
      base: '/api/admin',
      fetchImpl: (async (url: string, init: RequestInit = {}) => {
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        fetchCalls.push({ url, method: init.method ?? 'GET', body });
        return handler(url, init.method ?? 'GET', body);
      }) as unknown as typeof fetch,
    });

  it('sin `capabilities` no hace ningún pedido, ni al montar ni al extender', async () => {
    useFetch(() => json({}));
    const x = open(parseConfig(raw({}, 'draft')).config, 'por-vencer');
    mount(x);
    click($('[data-action="extend"]', rows()[0]!));
    await tick();
    expect(fetchCalls).toEqual([]);
  });

  it('con `via: "draft"` aunque el backend declare endpoints, extender no los usa (solo lee los ajustes)', async () => {
    useFetch(() => json({ success: true, settings: { expirationMonths: 3, warningDays: 7 } }));
    const cfg = parseConfig(raw({ capabilities: { temporalEndpoints: { list: '/lifecycle', extend: '/products/{id}/extend' } } }, 'draft')).config;
    const x = open(cfg, 'por-vencer');
    mount(x);
    await vi.waitFor(() => expect(fetchCalls.length).toBe(1));
    click($('[data-action="extend"]', rows()[0]!));
    await tick();
    expect(fetchCalls.map((c) => c.method)).toEqual(['GET']);
  });

  it('lee los ajustes del servidor (aviso y meses) y los usa en la lista', async () => {
    useFetch(() => json({ success: true, settings: { expirationMonths: 4, warningDays: 2, trashDays: 30 }, expiring: [], trash: [] }));
    const x = open(endpointsConfig(), 'por-vencer');
    mount(x);
    await vi.waitFor(() => expect(titles()).toEqual(['Vence hoy'])); // aviso del servidor = 2 días
    expect(fetchCalls[0]).toMatchObject({ url: '/api/admin/lifecycle', method: 'GET' });
    expect((months(rows()[0]!)).value).toBe('4');
  });

  const months = (row: HTMLElement) => $('[data-slot="months"]', row) as HTMLInputElement;

  it('extender por endpoint: POST con los meses, actualiza el ítem con la clave `product` de la respuesta', async () => {
    useFetch((url, method) =>
      method === 'POST' ? json({ success: true, months: 3, product: { id: 'a', name: 'Vence en 3 días', expiresAt: '2026-09-13', _rev: 'r2' } }) : json({ success: true, settings: {} }),
    );
    const x = open(endpointsConfig(), 'por-vencer');
    mount(x);
    await tick();
    const row = rows()[1]!;
    typeInto(months(row), '3');
    click($('[data-action="extend"]', row));
    await vi.waitFor(() => expect(x.sync.applyServerChange).toHaveBeenCalled());
    const post = fetchCalls.find((c) => c.method === 'POST')!;
    expect(post).toMatchObject({ url: '/api/admin/products/a/extend', body: { months: 3 } });
    const item = (x.store.doc.collections.products!.products as P[]).find((p) => p.id === 'a')!;
    expect(item.expiresAt).toBe('2026-09-13');
    expect(item._rev).toBe('r2');
    expect(x.sync.rememberServerItem).toHaveBeenCalled();
  });

  it('si el servidor no tiene el ítem (404) extiende en el borrador', async () => {
    useFetch((url, method) => (method === 'POST' ? json({ error: 'Producto no encontrado' }, 404) : json({ settings: {} })));
    const x = open(endpointsConfig(), 'por-vencer');
    mount(x);
    await tick();
    const row = rows()[1]!;
    typeInto(months(row), '1');
    click($('[data-action="extend"]', row));
    await vi.waitFor(() => expect((x.store.doc.collections.products!.products as P[]).find((p) => p.id === 'a')!.expiresAt).toBe('2026-07-13'));
  });

  it('un error del servidor no cambia el ítem y avisa', async () => {
    useFetch((url, method) => (method === 'POST' ? json({ error: 'boom' }, 500) : json({ settings: {} })));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const x = open(endpointsConfig(), 'por-vencer');
    mount(x);
    await tick();
    click($('[data-action="extend"]', rows()[1]!));
    await vi.waitFor(() => expect(document.getElementById('cms-toast-container')?.textContent).toContain('No se pudo extender'));
    expect((x.store.doc.collections.products!.products as P[]).find((p) => p.id === 'a')!.expiresAt).toBe('2026-06-13');
    err.mockRestore();
  });
});

describe('alta en una pestaña temporal', () => {
  it('el ítem nuevo trae inicio hoy y fin = inicio + meses de vida', async () => {
    const { newItem } = await import('../../src/client/collections');
    const cfg = parseConfig(raw()).config;
    const tab = cfg.tabs[0]!;
    if (tab.type !== 'collection') throw new Error('x');
    const item = newItem(tab, [], '2026-06-10', {});
    expect(item.publishedAt).toBe('2026-06-10');
    expect(item.expiresAt).toBe('2026-12-10'); // default de la config: 6 meses
  });
});

describe('tarjetas de la colección temporal', () => {
  it('muestran "Vencido" o "Vence en N días" según el estado', async () => {
    const { buildCard } = await import('../../src/client/collections');
    const cfg = parseConfig(raw()).config;
    const tab = cfg.tabs[0]!;
    if (tab.type !== 'collection') throw new Error('x');
    const at = (end: string | undefined) => buildCard({ name: 'x', expiresAt: end }, tab, {}, { data: {}, today: '2026-06-10' }).badges.map((b) => b.text);
    expect(at('2026-06-01')).toEqual(['Vencido']);
    expect(at('2026-06-13')).toEqual(['Vence en 3 días']);
    expect(at('2027-01-01')).toEqual([]);
    expect(at(undefined)).toEqual([]);
  });
});
