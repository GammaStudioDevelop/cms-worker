// @vitest-environment happy-dom
// Ola 7: contador remoto de pestañas `extension`, refreshData/refreshCounts, buscador, descuento de tarjeta,
// prefijos de imagen, borrador sin base (r2), salir y textos sin jerga.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearViews, registerView, type CmsViewContext } from '../../src/client/api';
import { countFor, mountPage, readRemoteCount, resetBootForTests, type BootData } from '../../src/client/boot';
import { buildDiscount } from '../../src/client/collections';
import { writeDraft, readDraft } from '../../src/client/draft';
import { safeUrl } from '../../src/client/dom';
import { formatRelative } from '../../src/client/format';
import { configureAdminFetch, describeError, CmsHttpError } from '../../src/client/http';
import { createWorkTracker } from '../../src/client/session';
import { createStore } from '../../src/client/store';
import { createSync, describeSaveResult } from '../../src/client/sync';
import { createExtensionContext } from '../../src/client/views/extension';
import { validateConfig } from '../../src/config/validate';
import { parseConfig } from '../../src/index';
import { createEmptyState } from '../../src/client/api';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const raw = (count: unknown = { endpoint: '/lifecycle', path: 'trash' }, extra: Record<string, unknown> = {}) => ({
  version: 2,
  site: { id: 'ext' },
  tabs: [
    { slug: 'productos', title: 'Productos', type: 'collection', default: true, collection: 'products', fields: [{ name: 'name', label: 'Nombre', type: 'string' }] },
    { slug: 'papelera', title: 'Papelera ({count})', type: 'extension', extension: 'papelera', ...(count === undefined ? {} : { count }), ...extra },
  ],
});
const config = parseConfig(raw()).config;
const bootData = (tab: string): BootData => ({ v: 1, tab, config, initial: null });

const PAGE = `
<span id="cms-draft-status" class="hidden"></span><button id="cms-btn-save"><span id="cms-save-label">Guardar</span></button>
<span data-cms-count="papelera">…</span><span data-cms-count="productos" class="hidden"></span>
<h2 id="cms-view-title"></h2><div id="cms-search-wrap"><input id="cms-search"><button id="cms-search-clear" class="hidden"></button></div>
<div id="cms-view-root"><div data-cms-placeholder="extension"></div></div>
<template id="cms-empty-state-template"><div><h3 data-slot="title"></h3><p data-slot="text"></p></div></template>`;

interface Call { url: string; method: string }
function backend(trash: () => unknown = () => [1, 2, 3]) {
  const calls: Call[] = [];
  configureAdminFetch({
    base: '/api/admin',
    fetchImpl: (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? 'GET' });
      if (url.endsWith('/lifecycle')) return json({ success: true, trash: trash() });
      if (url.endsWith('/save')) return json({ success: true, rev: 'r2', hasDeployHook: true, redeployTriggered: true });
      return json({ success: true, data: { site: 'x' }, products: { products: [{ id: 'a', name: 'A' }] }, rev: 'r1' });
    }) as unknown as typeof fetch,
  });
  return calls;
}
const lifecycleCalls = (calls: Call[]) => calls.filter((c) => c.url.endsWith('/lifecycle')).length;
const countText = () => document.querySelector('[data-cms-count="papelera"]')?.textContent;

beforeEach(() => {
  document.body.innerHTML = PAGE;
  localStorage.clear();
  clearViews();
});
afterEach(() => {
  resetBootForTests();
  document.body.innerHTML = '';
  configureAdminFetch({ fetchImpl: undefined });
  vi.restoreAllMocks();
});

describe('config de extensión: count y searchable', () => {
  const problems = (count: unknown, extra: Record<string, unknown> = {}) => validateConfig(raw(count, extra).tabs && raw(count, extra)).errors.map((e) => e.path);

  it('acepta count { endpoint, path? } y searchable', () => {
    expect(validateConfig(raw({ endpoint: '/lifecycle', path: 'stats.total' }, { searchable: true })).errors).toEqual([]);
    expect(validateConfig(raw({ endpoint: '/lifecycle?view=trash' })).errors).toEqual([]);
  });

  it.each([
    ['//otro.host/x'],
    ['https://otro.host/x'],
    ['lifecycle'],
    ['/a/../b'],
    ['/x://y'],
  ])('rechaza el endpoint %s', (endpoint) => {
    expect(problems({ endpoint })).toContain('tabs[1].count.endpoint');
  });

  it('rechaza tipos erróneos y claves de path inválidas', () => {
    expect(problems('/lifecycle')).toContain('tabs[1].count');
    expect(problems({ endpoint: '/x', path: 'a..b' })).toContain('tabs[1].count.path');
    expect(problems({ endpoint: '/x' }, { searchable: 'si' })).toContain('tabs[1].searchable');
  });

  it('apiBase y homeUrl no aceptan "//"', () => {
    const base = raw();
    expect(validateConfig({ ...base, site: { id: 'ext', apiBase: '//evil' } }).errors.map((e) => e.path)).toContain('site.apiBase');
    expect(validateConfig({ ...base, site: { id: 'ext', homeUrl: '//evil' } }).errors.map((e) => e.path)).toContain('site.homeUrl');
  });
});

describe('readRemoteCount y countFor', () => {
  it('lista = su largo; entero >= 0 = ese número; otra cosa = null; 0 cuenta', () => {
    expect(readRemoteCount({ trash: [1, 2] }, 'trash')).toBe(2);
    expect(readRemoteCount({ stats: { total: 0 } }, 'stats.total')).toBe(0);
    expect(readRemoteCount([1, 2, 3])).toBe(3);
    expect(readRemoteCount(7)).toBe(7);
    expect(readRemoteCount({ trash: 'x' }, 'trash')).toBeNull();
    expect(readRemoteCount({ trash: -1 }, 'trash')).toBeNull();
    expect(readRemoteCount({ trash: 1.5 }, 'trash')).toBeNull();
    expect(readRemoteCount({}, 'trash')).toBeNull();
    expect(readRemoteCount({ __proto__: { trash: [1] } }, 'trash')).toBeNull();
  });

  it('una extensión usa el número remoto cacheado', () => {
    const store = createStore({ doc: { data: {}, collections: {} } });
    const tab = config.tabs[1]!;
    expect(countFor(tab, store, config)).toBeNull();
    expect(countFor(tab, store, config, { papelera: 0 })).toBe(0);
  });
});

describe('números remotos en el menú', () => {
  it('se piden al montar, el 0 se muestra, y viajan en la sesión sin volver a pedirse', async () => {
    const calls = backend(() => []);
    const page = mountPage(bootData('productos'));
    await vi.waitFor(() => expect(countText()).toBe('0'));
    expect(lifecycleCalls(calls)).toBe(1);
    const counts = page.exportCounts();
    expect(counts).toEqual({ papelera: 0 });
    page.dispose();

    document.body.innerHTML = PAGE;
    const next = mountPage(bootData('productos'), { session: { v: 1, siteId: 'ext', state: page.store.exportState(), unsettled: false, extra: { counts }, createdAt: 0 } });
    expect(countText()).toBe('0'); // al instante, desde la sesión
    await new Promise((r) => setTimeout(r, 20));
    expect(lifecycleCalls(calls)).toBe(1);
    next.dispose();
  });

  it('un guardado exitoso vuelve a pedirlos', async () => {
    let n = 1;
    const calls = backend(() => Array.from({ length: n }));
    const page = mountPage(bootData('productos'));
    await vi.waitFor(() => expect(countText()).toBe('1'));
    n = 4;
    await page.sync.save();
    await vi.waitFor(() => expect(countText()).toBe('4'));
    expect(lifecycleCalls(calls)).toBe(2);
    page.dispose();
  });

  it('errores de red: silenciosos y el número queda pendiente', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async (url: string) => {
      if (url.endsWith('/lifecycle')) throw new TypeError('network');
      return json({ success: true, data: {}, products: { products: [] }, rev: 'r1' });
    }) as unknown as typeof fetch, onAccessExpired: () => {} });
    const page = mountPage(bootData('productos'));
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(countText()).toBe('…');
    expect(page.exportCounts()).toEqual({});
    page.dispose();
  });

  it('ctx.setCount y ctx.refreshCounts de la extensión actualizan y recuerdan el número', async () => {
    let n = 2;
    const calls = backend(() => Array.from({ length: n }));
    let ctx: CmsViewContext | null = null;
    registerView('extension', (c) => {
      ctx = c;
    });
    const page = mountPage(bootData('papelera'));
    await vi.waitFor(() => expect(ctx).not.toBeNull());
    await vi.waitFor(() => expect(countText()).toBe('2'));
    ctx!.setCount(9);
    expect(countText()).toBe('9');
    expect(page.exportCounts()).toEqual({ papelera: 9 });
    n = 5;
    await ctx!.refreshCounts();
    expect(countText()).toBe('5');
    expect(lifecycleCalls(calls)).toBe(2);
    page.dispose();
  });
});

describe('refreshData', () => {
  const resp = { success: true, data: { site: 'nuevo' }, products: { products: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }, rev: 'r9' };

  function setup() {
    const store = createStore({ doc: { data: { site: 'viejo' }, collections: { products: { products: [{ id: 'a', name: 'A' }] } } } });
    store.setMeta({ syncedSnapshot: store.snapshot() });
    const toast = vi.fn();
    const sync = createSync({ store, config: config as never, toast, work: createWorkTracker() });
    return { store, toast, sync };
  }

  it('sin cambios sin guardar reemplaza el documento, sin aviso de "datos al día"', async () => {
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async () => json(resp)) as unknown as typeof fetch });
    const { store, toast, sync } = setup();
    await expect(sync.refreshData()).resolves.toBe('synced');
    expect(store.get('site')).toBe('nuevo');
    expect((store.doc.collections.products!.products as unknown[]).length).toBe(2);
    expect(store.meta.dirty).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });

  it('con cambios sin guardar devuelve "dirty" sin tocar nada ni pedir datos', async () => {
    const fetchImpl = vi.fn(async () => json(resp));
    configureAdminFetch({ base: '/api/admin', fetchImpl: fetchImpl as unknown as typeof fetch });
    const { store, sync } = setup();
    store.set('site', 'mio');
    await expect(sync.refreshData()).resolves.toBe('dirty');
    expect(store.get('site')).toBe('mio');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('si se edita mientras llega la respuesta, tampoco pisa', async () => {
    const { store, sync } = setup();
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async () => {
      store.set('site', 'mio');
      return json(resp);
    }) as unknown as typeof fetch });
    await expect(sync.refreshData()).resolves.toBe('dirty');
    expect(store.get('site')).toBe('mio');
  });

  it('error de red = "error" y no cambia nada', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async () => { throw new TypeError('x'); }) as unknown as typeof fetch, onAccessExpired: () => {} });
    const { store, sync } = setup();
    await expect(sync.refreshData()).resolves.toBe('error');
    expect(store.get('site')).toBe('viejo');
  });
});

describe('buscador de la extensión', () => {
  function ctxFor(searchable: boolean) {
    const cfg = parseConfig(raw({ endpoint: '/lifecycle' }, { searchable })).config;
    const store = createStore({ doc: { data: {}, collections: {} } });
    const ac = new AbortController();
    const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
    const view: CmsViewContext = {
      config: cfg, tab: cfg.tabs[1]!, root: document.getElementById('cms-view-root')!, store, sync: {} as never,
      work: createWorkTracker(),
      toolbar: { title: null, searchWrap: q('cms-search-wrap'), searchInput: q<HTMLInputElement>('cms-search'), clearSearch: q<HTMLButtonElement>('cms-search-clear'), addButton: null },
      signal: ac.signal, setCount() {}, refreshCounts: async () => {}, createEmptyState, fieldContext: {} as never,
    };
    return { ctx: createExtensionContext(view), ac };
  }
  const input = () => document.getElementById('cms-search') as HTMLInputElement;
  const type = (v: string) => {
    input().value = v;
    input().dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('value() y subscribe() siguen lo que se escribe; limpiar avisa; la señal corta', () => {
    const { ctx, ac } = ctxFor(true);
    const seen = vi.fn();
    const off = ctx.search.subscribe(() => seen(ctx.search.value()));
    type('abc');
    expect(ctx.search.value()).toBe('abc');
    expect(document.getElementById('cms-search-clear')!.classList.contains('hidden')).toBe(false);
    (document.getElementById('cms-search-clear') as HTMLElement).click();
    expect(seen.mock.calls.map((c) => c[0])).toEqual(['abc', '']);
    off();
    type('x');
    expect(seen).toHaveBeenCalledTimes(2);
    const again = vi.fn();
    ctx.search.subscribe(again);
    ac.abort();
    type('y');
    expect(again).not.toHaveBeenCalled();
  });

  it('sin searchable el buscador no se conecta', () => {
    const { ctx } = ctxFor(false);
    type('abc');
    expect(ctx.search.value()).toBe('');
  });
});

describe('descuento de la tarjeta', () => {
  const card = (discount: unknown) => ({ title: 'name', subtitle: 'price', subtitleFormat: 'currency', discount }) as never;
  const ctx = { getData: () => ({ promotions: { promoLow: 25, promoHigh: 40 } }) } as never;
  const item = (extra: Record<string, unknown>) => ({ id: 1, price: 180000, ...extra });
  const rule = { field: 'carousel', map: { '30': 'data.promotions.promoLow', '60': 'data.promotions.promoHigh' }, basePrice: 'originalPrice' };
  const plain = (s: string) => s.replace(/\u00a0/g, ' ');

  it('con map y ruta data.: precio base de basePrice, fórmula exacta y texto accesible', () => {
    const d = buildDiscount(item({ carousel: '30', originalPrice: 180000, price: 0 }), card(rule), ctx)!;
    expect(plain(d.original)).toBe('$ 180.000');
    expect(plain(d.final)).toBe('$ 135.000');
    expect(plain(d.label)).toBe('Precio: $ 135.000 (antes $ 180.000, 25% de descuento)');
    expect(plain(buildDiscount(item({ carousel: 60, originalPrice: 100001 }), card(rule), ctx)!.final)).toBe(plain(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(Math.round((100001 * 60) / 100))));
  });

  it('sin map el valor del campo es el porcentaje; basePrice vacío usa el subtitle', () => {
    const d = buildDiscount(item({ discount: '10', originalPrice: '' }), card({ field: 'discount', basePrice: 'originalPrice' }), ctx)!;
    expect(plain(d.final)).toBe('$ 162.000');
    expect(d.percent).toBe(10);
  });

  it('sin descuento: porcentaje fuera de rango, no numérico, valor sin entrada en map o ruta inexistente', () => {
    for (const extra of [{ discount: 0 }, { discount: 100 }, { discount: 150 }, { discount: -5 }, { discount: 'x' }, { discount: '' }, {}]) {
      expect(buildDiscount(item(extra), card({ field: 'discount' }), ctx)).toBeNull();
    }
    expect(buildDiscount(item({ carousel: '99' }), card(rule), ctx)).toBeNull();
    expect(buildDiscount(item({ carousel: '30' }), card({ field: 'carousel', map: { '30': 'data.nada.nunca' } }), ctx)).toBeNull();
    expect(buildDiscount(item({ discount: 10, price: 0 }), card({ field: 'discount' }), ctx)).toBeNull(); // sin precio base
    expect(buildDiscount(item({ discount: 10 }), card(undefined), ctx)).toBeNull();
  });

  it('lista de reglas: gana la primera con porcentaje válido', () => {
    const rules = [rule, { field: 'discount', basePrice: 'originalPrice' }];
    // promoción y descuento propio: gana la promoción
    expect(buildDiscount(item({ carousel: '30', discount: 50, originalPrice: 100000 }), card(rules), ctx)!.percent).toBe(25);
    // sin promoción: descuento propio
    expect(buildDiscount(item({ carousel: '', discount: 50, originalPrice: 100000 }), card(rules), ctx)!.percent).toBe(50);
    // promoción con ruta inexistente: pasa a la siguiente regla
    const broken = [{ field: 'carousel', map: { '30': 'data.nada' } }, { field: 'discount' }];
    expect(buildDiscount(item({ carousel: '30', discount: 20 }), card(broken), ctx)!.percent).toBe(20);
    expect(buildDiscount(item({}), card(rules), ctx)).toBeNull();
  });

  it('la validación acepta objeto y lista; rechaza porcentajes fuera de rango, rutas no data. y claves raras', () => {
    const cfgWith = (discount: unknown) => {
      const r = raw();
      (r.tabs[0] as Record<string, unknown>).card = { title: 'name', subtitle: 'name', discount };
      return validateConfig(r);
    };
    expect(cfgWith(rule).errors).toEqual([]);
    expect(cfgWith([rule, { field: 'discount' }]).errors).toEqual([]);
    expect(cfgWith({ field: 'x', map: { a: 100 } }).errors.map((e) => e.path)).toEqual(['tabs[0].card.discount.map.a']);
    expect(cfgWith({ field: 'x', map: { a: 'otra.ruta' } }).errors.length).toBe(1);
    expect(cfgWith({ map: {} }).errors.map((e) => e.path)).toContain('tabs[0].card.discount.field');
    expect(cfgWith([]).errors.length).toBe(1);
    expect(cfgWith('30').errors.length).toBe(1);
    expect(cfgWith({ field: 'x', extra: 1 }).warnings.some((w) => w.path.endsWith('discount.extra'))).toBe(true);
  });
});

describe('safeUrl con prefijos permitidos (L2)', () => {
  const origin = 'https://panel.example';
  it('exige el mismo origen exacto: un host que empieza igual no pasa', () => {
    const o = { kind: 'image' as const, origin, allowedPrefixes: ['https://cdn.example.com'] };
    expect(safeUrl('https://cdn.example.com/a.webp', o)).toBe('https://cdn.example.com/a.webp');
    expect(safeUrl('https://cdn.example.com.evil.net/x', o)).toBe('');
    expect(safeUrl('https://cdn.example.com@evil.net/x', o)).toBe('');
  });
  it('respeta el borde de la ruta del prefijo', () => {
    const o = { kind: 'image' as const, origin, allowedPrefixes: ['https://cdn.example.com/img'] };
    expect(safeUrl('https://cdn.example.com/img/a.webp', o)).not.toBe('');
    expect(safeUrl('https://cdn.example.com/imgevil/a.webp', o)).toBe('');
  });
});

describe('guardar un borrador sin base en r2 (L3)', () => {
  function answer(accept: boolean[]) {
    const seen: string[] = [];
    const obs = new MutationObserver(() => {
      const overlay = document.querySelector('[data-cms-dialog]:not([data-answered])') as HTMLElement | null;
      if (!overlay) return;
      overlay.setAttribute('data-answered', '1');
      seen.push(overlay.querySelector('h2')?.textContent ?? '');
      const ok = accept.shift() ?? false;
      setTimeout(() => (overlay.querySelector(`[data-action="${ok ? 'confirm' : 'cancel'}"]`) as HTMLButtonElement).click(), 0);
    });
    obs.observe(document.body, { childList: true, subtree: true });
    return { seen, stop: () => obs.disconnect() };
  }
  function setup() {
    const bodies: Record<string, unknown>[] = [];
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async (url: string, init: RequestInit = {}) => {
      if (String(url).endsWith('/save')) {
        bodies.push(JSON.parse(String(init.body)));
        return json({ success: true, rev: 'r3', hasDeployHook: true, redeployTriggered: true });
      }
      return json({ success: true, data: {}, products: { products: [] }, rev: 'r1' });
    }) as unknown as typeof fetch });
    const store = createStore({ doc: { data: { a: 1 }, collections: { products: { products: [] } } } });
    store.setMeta({ mode: 'r2', syncedBase: { rev: 'r1', dataRev: '', items: {} }, draftBase: { rev: null, dataRev: '', items: {} }, syncedSnapshot: '' });
    store.set('a', 2);
    return { store, bodies, sync: createSync({ store, config: config as never, toast: vi.fn() }) };
  }

  it('pide confirmar y, si acepta, manda la versión del servidor con force', async () => {
    const { store, bodies, sync } = setup();
    const a = answer([true]);
    const r = await sync.save();
    a.stop();
    expect(a.seen).toEqual(['Estos cambios son de una versión anterior']);
    expect(r.status).toBe('saved');
    expect(bodies[0]).toMatchObject({ rev: 'r1', force: true });
    expect(store.meta.draftBase!.rev).toBe('r3');
  });

  it('si no acepta no manda nada y conserva el borrador', async () => {
    const { store, bodies, sync } = setup();
    const a = answer([false, false]);
    const r = await sync.save();
    a.stop();
    expect(r).toMatchObject({ status: 'conflict', choice: 'keep', code: 'unknown_base' });
    expect(bodies).toEqual([]);
    expect(store.get('a')).toBe(2);
  });
});

describe('copias locales (L4)', () => {
  it('tras guardar sin cambios pendientes se borran el borrador y el respaldo', async () => {
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async () => json({ success: true, rev: 'r3', hasDeployHook: true, redeployTriggered: true })) as unknown as typeof fetch });
    const store = createStore({ doc: { data: { a: 1 }, collections: { products: { products: [] } } } });
    store.setMeta({ mode: 'r2', syncedBase: { rev: 'r1', dataRev: '', items: {} }, draftBase: { rev: 'r1', dataRev: '', items: {} }, syncedSnapshot: '' });
    store.set('a', 2);
    writeDraft('ext', { doc: store.doc, base: store.meta.draftBase, dirty: true });
    localStorage.setItem('cms:ext:backup', '{}');
    const sync = createSync({ store, config: config as never, toast: vi.fn() });
    expect((await sync.save()).status).toBe('saved');
    expect(readDraft('ext')).toBeNull();
    expect(localStorage.getItem('cms:ext:backup')).toBeNull();
  });

  it('"Salir" sin cambios borra todo lo local y navega', async () => {
    document.body.insertAdjacentElement('beforeend', Object.assign(document.createElement('a'), { id: 'cms-btn-logout', href: '/cdn-cgi/access/logout' }));
    backend();
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, origin: 'http://localhost' });
    localStorage.setItem('cms:ext:backup', '{}');
    localStorage.setItem('cms:ext:draft', '{}');
    const page = mountPage(bootData('productos'));
    (document.getElementById('cms-btn-logout') as HTMLElement).click();
    expect(assign).toHaveBeenCalledWith('/cdn-cgi/access/logout');
    expect(localStorage.getItem('cms:ext:backup')).toBeNull();
    expect(localStorage.getItem('cms:ext:draft')).toBeNull();
    page.dispose();
    vi.unstubAllGlobals();
  });
});

describe('textos sin jerga', () => {
  it('describeSaveResult no menciona hooks, secrets ni códigos', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const noHook = describeSaveResult({ success: true, hasDeployHook: false }, 'r2');
    expect(noHook.message).toBe('Guardado. La web no se actualiza sola todavía: avisale a quien administra el sitio.');
    const failed = describeSaveResult({ success: true, hasDeployHook: true, redeployTriggered: false, redeployStatus: 502 }, 'r2');
    expect(failed.message).toBe('Guardado, pero no se pudo publicar en la web. Probá de nuevo con «Publicar».');
    for (const m of [noHook.message, failed.message]) expect(m).not.toMatch(/hook|secret|worker|http|502|cloudflare/i);
  });

  it('describeError traduce los errores del servidor a frases humanas', () => {
    expect(describeError(new CmsHttpError(500, 'boom', 'x', null))).toMatch(/problema/);
    expect(describeError(new CmsHttpError(404, 'Error 404', undefined, null))).toBe('No se pudo completar la acción.');
    expect(describeError(new CmsHttpError(400, 'Falta el nombre', undefined, null))).toBe('Falta el nombre');
  });

  it('formatRelative: lenguaje natural y fecha completa pasada una semana', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(formatRelative('2026-12-02T11:59:40Z', { now })).toBe('hace un momento');
    expect(formatRelative('2026-12-02T10:00:00Z', { now })).toBe('hace 2 horas');
    expect(formatRelative('2026-12-01T10:00:00Z', { now })).toBe('ayer');
    expect(formatRelative('2026-11-01T10:00:00Z', { now })).toMatch(/2026|nov/i);
    expect(formatRelative('nada', { now })).toBe('');
  });
});
