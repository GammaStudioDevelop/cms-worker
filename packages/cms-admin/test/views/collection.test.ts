// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configureAdminFetch } from '../../src/client/http';
import { mountCollectionGrid } from '../../src/client/views/collection';
import { $, $$, answerDialog, click, fillField, loadFixture, setup, tick, typeInto, type Harness } from './helpers';

type P = Record<string, unknown>;
let h: Harness | null = null;
afterEach(() => {
  h?.cleanup();
  h = null;
  document.body.replaceChildren();
  localStorage.clear();
});
beforeEach(() => localStorage.clear());

const rugbyProducts = (): P[] => [
  { id: 'a', name: 'Camiseta Azul', codigo: '1001', price: 30000, category: ['Camisetas'], images: ['/images/a.webp'], hidden: false, carousel: true },
  { id: 'b', name: 'Short Negro', codigo: '1002', price: 15000, category: ['Shorts', 'Camisetas'], images: [], carousel: false },
  { id: 'c', name: 'Pelota', codigo: '1003', price: 0, category: [], images: [], hidden: false },
  { id: 'd', name: 'Buzo Oculto', codigo: '1004', price: 50000, category: ['Buzos'], images: [], hidden: true },
];

/** La barra de filtros viene apagada por defecto: estos tests la prenden. */
function withFilters(x: Harness, filters: { category?: boolean; featured?: boolean; sort?: boolean }): Harness {
  const tab = x.ctx.config.tabs.find((t) => t.slug === 'products') as { filters: Record<string, boolean> };
  Object.assign(tab.filters, filters);
  return x;
}

function rugby(products: P[] = rugbyProducts(), extra: Parameters<typeof setup>[2] = {}): Harness {
  const harness = setup(loadFixture('rugby-catalogo'), 'products', {
    data: { filters: ['Camisetas', 'Shorts', 'Buzos'] },
    collections: { products: { products } },
    ...extra,
  });
  h = harness;
  return harness;
}
const list = (x: Harness): P[] => x.store.doc.collections.products!.products as P[];
const titles = () => $$('[data-slot="title"]', $('[data-cms-grid]')).map((e) => e.textContent);

describe('tarjetas según `card`', () => {
  it('dibuja título, precio, chips, foto con alt y respeta el filtro de la pestaña (ocultos fuera)', () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    expect(titles()).toEqual(['Camiseta Azul', 'Short Negro', 'Pelota']);
    const first = $$('article', $('[data-cms-grid]'))[0]!;
    expect($('[data-slot="subtitle"]', first).textContent).toMatch(/30\.000/);
    expect($('[data-slot="subtitle"]', first).textContent).toContain('$');
    expect($('img', first).getAttribute('src')).toBe('/images/a.webp');
    expect($('img', first).getAttribute('alt')).toBe('Camiseta Azul');
    expect($('img', first).getAttribute('loading')).toBe('lazy');
    expect($('[data-slot="badges"]', first).textContent).toContain('Camisetas');
    // sin precio -> emptySubtitle
    const third = $$('article', $('[data-cms-grid]'))[2]!;
    expect($('[data-slot="subtitle"]', third).textContent).toBe('Consultar');
    expect($('[data-slot="no-image"]', third)).toBeTruthy();
    expect(x.setCount).toHaveBeenLastCalledWith(3);
  });

  it('un producto sin `hidden` cuenta como visible y los textos con <script> se muestran como texto', () => {
    const evil = '<script>window.__pwn = 1</script>';
    const x = rugby([{ id: 'x', name: evil, price: 10, category: [evil] }]);
    mountCollectionGrid(x.ctx);
    expect(titles()).toEqual([evil]);
    expect($('[data-cms-grid]').querySelector('script')).toBeNull();
    expect($('[data-slot="badges"]').textContent).toContain(evil);
    expect((window as unknown as P).__pwn).toBeUndefined();
  });

  const antiguedades = (slug: string): Harness =>
    (h = setup(loadFixture('antiguedades-d1'), slug, {
      data: { promotions: { promoHigh: 40, promoLow: 20 } },
      collections: {
        products: {
          products: [
            { id: 'p1', name: 'Reloj', price: 1200, carousel: '60', stock: false, hidden: false, category: ['Relojes'], publishedAt: '2026-01-10', expiresAt: '2026-04-10' },
            { id: 'p2', name: 'Lámpara', price: 800, carousel: '30', stock: true, hidden: false },
            { id: 'p3', name: 'Jarrón', price: 500, carousel: '60', hidden: true },
          ],
        },
      },
    }));

  it('badges con `map` y plantillas {data.*}, "Sin stock" y fechas (el catálogo no muestra ocultos)', () => {
    mountCollectionGrid(antiguedades('products').ctx);
    const cards = $$('article', $('[data-cms-grid]'));
    expect(cards).toHaveLength(2);
    const [one, two] = cards;
    expect($('[data-slot="badges"]', one).textContent).toContain('Oferta alta (40% OFF)');
    expect($('[data-slot="badges"]', one).textContent).toContain('Sin stock');
    expect($('[data-slot="badges"]', one).textContent).not.toContain('Oculto');
    expect($('[data-slot="dates"]', one).textContent).toMatch(/2026/);
    expect($('[data-slot="badges"]', two).textContent).toContain('Oferta baja (20% OFF)');
    expect($('[data-slot="badges"]', two).textContent).not.toContain('Sin stock');
    expect($('[data-slot="dates"]', two).textContent).toBe('Nuevo (sin guardar)');
  });

  it('badge con position "bottom" va abajo a la derecha (pastilla), no arriba con las categorías', () => {
    const harness = antiguedades('products');
    const tab = harness.ctx.config.tabs.find((t) => t.slug === 'products') as { card: { badges: { field: string; position?: string }[] } };
    for (const b of tab.card.badges) if (b.field === 'carousel') b.position = 'bottom';
    mountCollectionGrid(harness.ctx);
    const [one, two] = $$('article', $('[data-cms-grid]'));
    expect($('[data-slot="badges-bottom"]', one).textContent).toBe('Oferta alta (40% OFF)');
    expect($('[data-slot="badges"]', one).textContent).not.toContain('Oferta');
    expect($('[data-slot="badges"]', one).textContent).toContain('Sin stock');
    expect($('[data-slot="badges-bottom"] span', one).className).toContain('rounded-full');
    expect(($('[data-slot="badges-bottom"]', two) as HTMLElement).hidden).toBe(false);
  });

  it('badge con {value}: muestra el valor del campo y se oculta con 0 o vacío', () => {
    const harness = antiguedades('products');
    const p = harness.store.doc.collections.products!.products as P[];
    p[0]!.discount = 25;
    p[1]!.discount = 0;
    const tab = harness.ctx.config.tabs.find((t) => t.slug === 'products') as { card: { badges: P[] } };
    tab.card.badges = [{ field: 'discount', label: '-{value}%', position: 'bottom' }];
    mountCollectionGrid(harness.ctx);
    const [one, two] = $$('article', $('[data-cms-grid]'));
    expect($('[data-slot="badges-bottom"]', one).textContent).toBe('-25%');
    expect(($('[data-slot="badges-bottom"]', two) as HTMLElement).hidden).toBe(true);
  });

  it('el editor muestra el precio en la cabecera, con descuento, y se actualiza al editar', () => {
    const harness = antiguedades('products');
    const tab = harness.ctx.config.tabs.find((t) => t.slug === 'products') as { card: P };
    tab.card.discount = { field: 'carousel', map: { '60': 'data.promotions.promoHigh', '30': 'data.promotions.promoLow' } };
    mountCollectionGrid(harness.ctx);
    click($('[data-action="edit"]', $$('article', $('[data-cms-grid]'))[0]));
    const price = $('[data-slot="price"]', $('#cms-entry-editor')) as HTMLElement;
    expect(price.hidden).toBe(false);
    const parts = () => $$('span', price).map((s) => s.textContent?.replace(/\D/g, ''));
    expect(parts()).toEqual(['1200', '720', '40']);
    expect($$('span', price)[0]!.className).toContain('line-through');
    fillField('price', '2000');
    expect(parts()).toEqual(['2000', '1200', '40']);
    fillField('price', '');
    expect(price.hidden).toBe(true);
  });

  it('card.footer: talles con stock separados con " · ", después de las fechas', () => {
    const harness = antiguedades('products');
    const p = harness.store.doc.collections.products!.products as P[];
    p[0]!.talles = [{ name: 'S', stock: true }, { name: 'M', stock: false }, { name: 'L', stock: true }];
    p[1]!.talles = [{ name: 'S', stock: false }];
    const tab = harness.ctx.config.tabs.find((t) => t.slug === 'products') as { card: P };
    tab.card.footer = 'talles';
    delete tab.card.dates;
    mountCollectionGrid(harness.ctx);
    const [one, two] = $$('article', $('[data-cms-grid]'));
    expect($('[data-slot="dates"]', one).textContent).toBe('S · L');
    expect(($('[data-slot="dates"]', two) as HTMLElement).hidden).toBe(true);
  });

  it('sin badges abajo, el contenedor de abajo queda oculto', () => {
    mountCollectionGrid(antiguedades('products').ctx);
    const [one] = $$('article', $('[data-cms-grid]'));
    expect(($('[data-slot="badges-bottom"]', one) as HTMLElement).hidden).toBe(true);
  });

  it('la bandera "Oculto" y el atenuado se ven en la pestaña de ocultos', () => {
    mountCollectionGrid(antiguedades('hidden').ctx);
    const cards = $$('article', $('[data-cms-grid]'));
    expect(cards).toHaveLength(1);
    expect($('[data-slot="badges"]', cards[0]).textContent).toContain('Oferta alta (40% OFF)');
    expect($('[data-slot="badges"]', cards[0]).textContent).toContain('Oculto');
    expect(cards[0]!.className).toContain('opacity-60');
  });

  it('lista vacía muestra el aviso', () => {
    mountCollectionGrid(rugby([]).ctx);
    expect($('[data-cms-grid]').textContent).toContain('Todavía no hay elementos');
  });
});

describe('búsqueda, filtros y orden', () => {
  it('busca por nombre, código y categoría; limpiar restablece; sin resultados avisa', () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    const input = $<HTMLInputElement>('#cms-search');
    typeInto(input, 'short');
    expect(titles()).toEqual(['Short Negro']);
    typeInto(input, '1001');
    expect(titles()).toEqual(['Camiseta Azul']);
    typeInto(input, 'camisetas');
    expect(titles()).toEqual(['Camiseta Azul', 'Short Negro']);
    expect($('#cms-search-clear').classList.contains('hidden')).toBe(false);
    typeInto(input, 'zzz');
    expect($('[data-cms-grid]').textContent).toContain('No hay coincidencias para "zzz"');
    click($('#cms-search-clear'));
    expect(input.value).toBe('');
    expect(titles()).toHaveLength(3);
  });

  it('filtro por categoría con conteos y "Sin categoría"', () => {
    const x = withFilters(rugby(), { category: true });
    mountCollectionGrid(x.ctx);
    const sel = $<HTMLSelectElement>('[data-filter="category"]');
    expect(sel.hidden).toBe(false);
    const labels = [...sel.options].map((o) => o.textContent);
    expect(labels).toEqual(['Todas las categorías (3)', 'Camisetas (2)', 'Shorts (1)', 'Buzos (0)', 'Sin categoría (1)']);
    sel.value = 'Camisetas';
    sel.dispatchEvent(new Event('change'));
    expect(titles()).toEqual(['Camiseta Azul', 'Short Negro']);
    sel.value = '__sin_categoria__';
    sel.dispatchEvent(new Event('change'));
    expect(titles()).toEqual(['Pelota']);
  });

  it('sin `filters` la barra de filtros no se muestra', () => {
    mountCollectionGrid(rugby().ctx);
    expect($<HTMLSelectElement>('[data-filter="category"]').hidden).toBe(true);
    expect($('[data-filter="featured"]').hidden).toBe(true);
    expect($<HTMLSelectElement>('[data-filter="sort"]')?.hidden ?? true).toBe(true);
  });

  it('filtro de destacados y orden', () => {
    const x = withFilters(rugby(), { featured: true, sort: true });
    mountCollectionGrid(x.ctx);
    const btn = $('[data-filter="featured"]');
    expect(btn.hidden).toBe(false);
    expect($('[data-slot="count"]', btn).textContent).toBe('(1)');
    click(btn);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(titles()).toEqual(['Camiseta Azul']);
    click(btn);
    const sort = $<HTMLSelectElement>('[data-filter="sort"]');
    expect(sort.hidden).toBe(false);
    sort.value = 'name-desc';
    sort.dispatchEvent(new Event('change'));
    expect(titles()).toEqual(['Short Negro', 'Pelota', 'Camiseta Azul']);
    sort.value = 'price-asc';
    sort.dispatchEvent(new Event('change'));
    // sin precio al final
    expect(titles()).toEqual(['Short Negro', 'Camiseta Azul', 'Pelota']);
    // el orden es de pantalla: la lista guardada no cambia
    expect(list(x).map((p) => p.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('alta, edición, duplicado y borrado', () => {
  it('editar abre el editor, "Aplicar" guarda en el store y marca el borrador', async () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    expect(x.store.refreshDirty()).toBe(false);
    click($('[data-action="edit"]'));
    const modal = $('#cms-entry-editor');
    expect(modal.dataset.state).toBe('open');
    expect($('[data-slot="title"]', modal).textContent).toBe('Editar: Camiseta Azul');
    expect(($('[data-field="name"] input', modal) as HTMLInputElement).value).toBe('Camiseta Azul');
    fillField('name', 'Camiseta Roja');
    expect($('[data-slot="title"]', modal).textContent).toBe('Editar: Camiseta Roja');
    click($('[data-slot="apply"]', modal));
    expect(list(x)[0]!.name).toBe('Camiseta Roja');
    expect(list(x)[0]!.codigo).toBe('1001'); // lo que el formulario no toca se conserva
    expect(list(x)).toHaveLength(4);
    expect(x.store.refreshDirty()).toBe(true);
    expect(titles()[0]).toBe('Camiseta Roja');
    expect(modal.dataset.state).toBe('closed');
    await tick(350);
    expect(modal.classList.contains('hidden')).toBe(true);
  });

  it('alta: arranca con defaults, id único, queda visible en la pestaña y se inserta al inicio', () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    click($('#cms-btn-add'));
    expect($('[data-slot="title"]', $('#cms-entry-editor')).textContent).toBe('Nuevo: producto');
    expect($('[data-slot="delete"]', $('#cms-entry-editor')).hidden).toBe(true);
    // campos obligatorios vacíos: no aplica
    click($('[data-slot="apply"]'));
    expect(list(x)).toHaveLength(4);
    expect($('#cms-entry-editor').dataset.state).toBe('open');
    fillField('name', 'Medias');
    typeInto($('[data-field="price"] input') as HTMLInputElement, '2500');
    click($('[data-slot="apply"]'));
    expect(list(x)).toHaveLength(5);
    const created = list(x)[0]!;
    expect(created.name).toBe('Medias');
    expect(created.price).toBe(2500);
    expect(String(created.id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.hidden).toBe(false);
    expect(titles()[0]).toBe('Medias');
  });

  it('el doble "Aplicar" de una entrada nueva no la duplica', () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    click($('#cms-btn-add'));
    fillField('name', 'Medias');
    typeInto($('[data-field="price"] input') as HTMLInputElement, '100');
    const apply = $('[data-slot="apply"]');
    click(apply);
    click(apply);
    click(apply);
    expect(list(x)).toHaveLength(5);
    expect(new Set(list(x).map((p) => p.id)).size).toBe(5);
  });

  it('cerrar con cambios pide confirmación; descartar no toca los datos', async () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    click($('[data-action="edit"]'));
    fillField('name', 'Otro');
    click($('[data-slot="cancel"]'));
    const text = await answerDialog(false);
    expect(text).toContain('cambios sin aplicar');
    expect($('#cms-entry-editor').dataset.state).toBe('open');
    click($('[data-slot="cancel"]'));
    await answerDialog(true);
    expect($('#cms-entry-editor').dataset.state).toBe('closed');
    expect(list(x)[0]!.name).toBe('Camiseta Azul');
  });

  it('cerrar sin cambios no pregunta', async () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    click($('[data-action="edit"]'));
    click($('[data-slot="close"]'));
    await tick();
    expect(document.querySelector('[data-cms-dialog]')).toBeNull();
    expect($('#cms-entry-editor').dataset.state).toBe('closed');
  });

  it('duplicar: id nuevo, sin _rev, título con sufijo, justo después del original', () => {
    const x = rugby([{ id: 'a', _rev: 'r1', name: 'Camiseta', price: 10, hidden: false }]);
    mountCollectionGrid(x.ctx);
    click($('[data-action="duplicate"]'));
    expect(list(x)).toHaveLength(2);
    const copy = list(x)[1]!;
    expect(copy.name).toBe('Camiseta (Copia)');
    expect(copy.id).not.toBe('a');
    expect(copy._rev).toBeUndefined();
    expect(list(x)[0]!.name).toBe('Camiseta');
    expect(x.store.refreshDirty()).toBe(true);
    expect(titles()).toEqual(['Camiseta', 'Camiseta (Copia)']);
  });

  it('duplicar aplica `reset` y `omitFields` (fecha de hoy, sin vencimiento ni claves de negocio)', () => {
    const x = setup(loadFixture('antiguedades-d1'), 'products', {
      collections: { products: { products: [{ id: 'p', _rev: 'r', name: 'Reloj', publishedAt: '2020-01-01', expiresAt: '2020-04-01', wholesaleId: 'W1' }] } },
      patch: (c) => {
        const t = c.tabs.find((t) => t.slug === 'products');
        if (t?.type === 'collection') t.duplicate.omitFields = ['expiresAt', 'wholesaleId'];
      },
    });
    h = x;
    mountCollectionGrid(x.ctx);
    click($('[data-action="duplicate"]'));
    const copy = list(x)[1]!;
    expect(copy.expiresAt).toBeUndefined();
    expect(copy.wholesaleId).toBeUndefined();
    expect(copy.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(copy.publishedAt).not.toBe('2020-01-01');
    expect(list(x)[0]!.wholesaleId).toBe('W1');
  });

  it('borrar pide confirmación destructiva y quita la entrada', async () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    click($('[data-action="edit"]'));
    click($('[data-slot="delete"]'));
    const text = await answerDialog(false);
    expect(text).toContain('Camiseta Azul');
    expect(list(x)).toHaveLength(4);
    click($('[data-slot="delete"]'));
    await answerDialog(true);
    await tick();
    expect(list(x).map((p) => p.id)).toEqual(['b', 'c', 'd']);
    expect(titles()).toEqual(['Short Negro', 'Pelota']);
    expect($('#cms-entry-editor').dataset.state).toBe('closed');
  });

  it('una edición que lo deja fuera del filtro avisa y la tarjeta desaparece', () => {
    const x = rugby();
    mountCollectionGrid(x.ctx);
    click($('[data-action="edit"]'));
    click($('[data-field="hidden"] button'));
    click($('[data-slot="apply"]'));
    expect(list(x)[0]!.hidden).toBe(true);
    expect(titles()).not.toContain('Camiseta Azul');
    expect(document.body.textContent).toContain('ya no aparece en esta pestaña');
  });
});

describe('borrador del editor abierto', () => {
  it('guarda el editor abierto y lo retoma al volver a montar la pestaña', async () => {
    const x = rugby();
    const stop = mountCollectionGrid(x.ctx);
    click($('[data-action="edit"]'));
    fillField('name', 'Camiseta Editada');
    await tick(350);
    const saved = JSON.parse(localStorage.getItem('cms:rugby-catalogo:entry')!);
    expect(saved.scope).toBe('products');
    expect(saved.values.name).toBe('Camiseta Editada');
    // se deja la página (el editor sigue guardado) y se vuelve
    (stop as () => void)();
    document.body.replaceChildren();
    const y = rugby();
    y.store.replaceDoc(x.store.doc);
    mountCollectionGrid(y.ctx);
    expect($('#cms-entry-editor').dataset.state).toBe('open');
    expect(($('[data-field="name"] input') as HTMLInputElement).value).toBe('Camiseta Editada');
    // y se puede descartar
    click($('[data-slot="close"]'));
    await answerDialog(true);
    expect(localStorage.getItem('cms:rugby-catalogo:entry')).toBeNull();
  });

  it('el borrador del editor viejo ({legacy:true}) se descarta con un aviso', () => {
    localStorage.setItem('cms:rugby-catalogo:entry', JSON.stringify({ legacy: true, value: { isNew: true, data: { name: 'x' } } }));
    mountCollectionGrid(rugby().ctx);
    expect($('#cms-entry-editor').dataset.state).toBe('closed');
    expect(localStorage.getItem('cms:rugby-catalogo:entry')).toBeNull();
    expect(document.body.textContent).toContain('versión anterior');
  });
});

describe('pestaña `view`', () => {
  const hiddenView = (cfgPatch?: Parameters<typeof setup>[2]['patch']) => {
    const harness = setup(loadFixture('antiguedades-d1'), 'hidden', {
      data: {},
      collections: {
        products: {
          products: [
            { id: 'v1', name: 'Visible', price: 1, hidden: false },
            { id: 'o1', name: 'Oculto uno', price: 2, hidden: true, _rev: 'r1' },
            { id: 'o2', name: 'Oculto dos', price: 3, hidden: true },
          ],
        },
      },
      patch: cfgPatch,
    });
    h = harness;
    return harness;
  };

  it('muestra solo lo que cumple el filtro, cuenta y ofrece "Mostrar"', () => {
    const x = hiddenView();
    mountCollectionGrid(x.ctx);
    expect(titles()).toEqual(['Oculto uno', 'Oculto dos']);
    expect(x.setCount).toHaveBeenLastCalledWith(2);
    expect($('#cms-btn-add').onclick).toBeNull();
    expect($$('[data-action="quick"]')).toHaveLength(2);
    expect($('[data-action="quick"]').textContent).toBe('Mostrar');
  });

  it('"Mostrar" sin endpoint cambia el borrador y avisa que hay que guardar', () => {
    const x = hiddenView((c) => {
      c.capabilities.itemEndpoint = false;
    });
    mountCollectionGrid(x.ctx);
    click($('[data-action="quick"]'));
    const p = (x.store.doc.collections.products!.products as P[]).find((i) => i.id === 'o1')!;
    expect(p.hidden).toBe(false);
    expect(titles()).toEqual(['Oculto dos']);
    expect(x.store.refreshDirty()).toBe(true);
    expect(document.body.textContent).toContain('Tocá "Guardar"');
  });

  it('"Mostrar" con itemEndpoint publica el cambio al instante y actualiza las bases', async () => {
    const calls: { method: string; url: string; body?: P }[] = [];
    configureAdminFetch({
      base: '/api/admin',
      fetchImpl: (async (url: string, init: RequestInit) => {
        const method = init.method ?? 'GET';
        calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
        const body = method === 'PUT' ? { success: true, product: { id: 'o1', name: 'Oculto uno', hidden: false, _rev: 'r2' } } : { success: true, product: { id: 'o1', name: 'Oculto uno', hidden: true, _rev: 'r1' } };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as unknown as typeof fetch,
    });
    const x = hiddenView();
    mountCollectionGrid(x.ctx);
    click($('[data-action="quick"]'));
    for (let i = 0; i < 20 && calls.length < 2; i++) await tick();
    await tick();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /api/admin/products/o1', 'PUT /api/admin/products/o1']);
    expect(calls[1]!.body).toMatchObject({ id: 'o1', hidden: false, _rev: 'r1' });
    expect(x.sync.applyServerChange).toHaveBeenCalledTimes(1);
    expect(x.sync.rememberServerItem).toHaveBeenCalledWith(expect.objectContaining({ _rev: 'r2' }), 'r1');
    const p = (x.store.doc.collections.products!.products as P[]).find((i) => i.id === 'o1')!;
    expect(p.hidden).toBe(false);
    expect(p._rev).toBe('r2');
    expect(titles()).toEqual(['Oculto dos']);
  });

  it('acción rápida con ruta con puntos: el PUT anida igual que la copia local', async () => {
    const calls: { method: string; body?: P }[] = [];
    configureAdminFetch({
      base: '/api/admin',
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const method = init.method ?? 'GET';
        calls.push({ method, body: init.body ? JSON.parse(String(init.body)) : undefined });
        return new Response(JSON.stringify({ success: true, product: { id: 'o1', name: 'Oculto uno', hidden: true, flags: { a: 1 }, _rev: 'r1' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as unknown as typeof fetch,
    });
    const x = hiddenView((c) => {
      const tab = (c.tabs as P[]).find((t) => t.slug === 'hidden')!;
      tab.quickActions = [{ label: 'Mostrar', set: { hidden: false, 'flags.b': 2 } }];
    });
    mountCollectionGrid(x.ctx);
    click($('[data-action="quick"]'));
    for (let i = 0; i < 20 && calls.length < 2; i++) await tick();
    expect(calls[1]!.method).toBe('PUT');
    expect(calls[1]!.body).toMatchObject({ hidden: false, flags: { a: 1, b: 2 } });
    expect(calls[1]!.body).not.toHaveProperty(['flags.b']);
  });

  it('una vista de vigencia filtra por estado temporal', () => {
    const plus = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
    const x = setup(loadFixture('antiguedades-d1'), 'expiring', {
      collections: {
        products: {
          products: [
            { id: '1', name: 'Vigente', expiresAt: plus(60) },
            { id: '2', name: 'Por vencer', expiresAt: plus(3) },
            { id: '3', name: 'Vencido', expiresAt: plus(-3) },
            { id: '4', name: 'Sin fecha' },
          ],
        },
      },
    });
    h = x;
    mountCollectionGrid(x.ctx);
    expect(titles()).toEqual(['Por vencer']);
  });
});

describe('cierre', () => {
  it('al desmontar se dejan de escuchar el buscador y el store', () => {
    const x = rugby();
    const stop = mountCollectionGrid(x.ctx) as () => void;
    stop();
    x.abort.abort();
    const before = $('[data-cms-grid]').innerHTML;
    typeInto($<HTMLInputElement>('#cms-search'), 'short');
    list(x).push({ id: 'z', name: 'Nuevo', hidden: false });
    x.store.notify('edit');
    expect($('[data-cms-grid]').innerHTML).toBe(before);
  });
});

