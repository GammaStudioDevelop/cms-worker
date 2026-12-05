// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertExtensions, clearExtensions, defineExtensions, getExtensionMount, missingExtensions, registerExtension, waitForExtension } from '../../src/extensions';
import type { CmsExtensionContext } from '../../src/extensions';
import { bootCms, resetBootForTests } from '../../src/client/boot';
import { configureAdminFetch } from '../../src/client/http';
import { createExtensionContext, mountExtension } from '../../src/client/views/extension';
import { parseConfig } from '../../src/index';
import type { CmsConfig } from '../../src/config/types';
import { setup, tick, type Harness } from './helpers';

const raw = (usesSave = false) => ({
  version: 2,
  site: { id: 'ext' },
  tabs: [
    { slug: 'productos', title: 'Productos', type: 'collection', default: true, collection: 'products', fields: [{ name: 'name', label: 'Nombre', type: 'string' }] },
    { slug: 'notas', title: 'Notas', type: 'extension', extension: 'notas', options: { apiPath: '/notas', nested: { a: 1 } }, usesSave },
  ],
});
const load = (usesSave = false): CmsConfig => parseConfig(raw(usesSave)).config;

let h: Harness | null = null;
const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  clearExtensions();
  localStorage.clear();
});
afterEach(() => {
  h?.cleanup();
  h = null;
  resetBootForTests();
  configureAdminFetch({ fetchImpl: undefined });
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** Página de la pestaña `notas` con el contenedor que dibuja CmsExtensionHost. */
function open(config = load(), data: Record<string, unknown> = { website: { name: 'Sitio' } }): Harness {
  h = setup(config, 'notas', { data });
  h.root.replaceChildren();
  h.root.insertAdjacentHTML('beforeend', '<div data-cms-extension="notas"><p>marcado del servidor</p></div>');
  return h;
}

describe('defineExtensions', () => {
  const Comp = () => null;

  it('valida nombres y componente, y congela el registro', () => {
    const defs = defineExtensions({ notas: { component: Comp }, 'guest-lists': { component: Comp } });
    expect(Object.isFrozen(defs)).toBe(true);
    expect(() => defineExtensions({ '1x': { component: Comp } })).toThrow(/nombre de extensión inválido/);
    expect(() => defineExtensions({ x: {} as never })).toThrow(/necesita un `component`/);
  });

  it('el build falla con un mensaje claro si una pestaña pide una extensión que no existe', () => {
    const config = load();
    expect(missingExtensions(config, defineExtensions({ otra: { component: Comp } }))).toEqual(['notas']);
    expect(missingExtensions(config, defineExtensions({ notas: { component: Comp } }))).toEqual([]);
    expect(() => assertExtensions(config, undefined)).toThrow(/"notas".*no está registrada.*registradas: ninguna/);
    expect(() => assertExtensions(config, defineExtensions({ otra: { component: Comp } }))).toThrow(/registradas: otra/);
    expect(() => assertExtensions(config, defineExtensions({ notas: { component: Comp } }))).not.toThrow();
  });
});

describe('contexto de la extensión', () => {
  it('expone solo la API segura y nada interno', () => {
    const x = open();
    const ctx = createExtensionContext(x.ctx);
    expect(Object.keys(ctx).sort()).toEqual(
      ['alert', 'api', 'confirm', 'describeError', 'dom', 'format', 'options', 'prompt', 'refreshCounts', 'refreshData', 'search', 'setCount', 'signal', 'store', 'tab', 'toast'].sort(),
    );
    expect(Object.keys(ctx.dom).sort()).toEqual(['clearChildren', 'escapeHtml', 'h', 'replaceChildren', 'safeUrl', 'setText']);
    expect(Object.keys(ctx.store).sort()).toEqual(['get', 'subscribe']);
    const anyCtx = ctx as unknown as Record<string, unknown>;
    for (const forbidden of ['config', 'sync', 'work', 'root', 'toolbar', 'fieldContext', 'deploy', 'session', 'doc']) {
      expect(anyCtx[forbidden]).toBeUndefined();
    }
    expect((ctx.store as unknown as Record<string, unknown>).doc).toBeUndefined();
    expect((ctx.store as unknown as Record<string, unknown>).update).toBeUndefined();
    expect(Object.isFrozen(ctx)).toBe(true);
  });

  it('`tab` y `options` son copias de solo lectura', () => {
    const x = open();
    const ctx = createExtensionContext(x.ctx);
    expect(ctx.tab.extension).toBe('notas');
    expect(ctx.options).toEqual({ apiPath: '/notas', nested: { a: 1 } });
    expect(ctx.options).not.toBe((x.tab as { options: object }).options);
    expect(Object.isFrozen(ctx.tab)).toBe(true);
    expect(() => {
      (ctx.tab as { slug: string }).slug = 'otra';
    }).toThrow();
  });

  it('el store es de lectura: `get` devuelve copias y `set` solo existe con usesSave', () => {
    const x = open();
    const ctx = createExtensionContext(x.ctx);
    const site = ctx.store.get('website') as { name: string };
    site.name = 'cambiado';
    expect(x.store.get('website.name')).toBe('Sitio');
    expect(ctx.store.get('nada', 'dflt')).toBe('dflt');
    expect(ctx.store.set).toBeUndefined();

    const y = open(load(true));
    const writer = createExtensionContext(y.ctx);
    writer.store.set!('website.name', 'Nuevo');
    expect(y.store.get('website.name')).toBe('Nuevo');
  });

  it('suscripción: avisa en cada cambio y se corta con la señal de la página', () => {
    const x = open();
    const ctx = createExtensionContext(x.ctx);
    const seen = vi.fn();
    ctx.store.subscribe(seen);
    x.store.set('website.name', 'A');
    expect(seen).toHaveBeenCalledTimes(1);
    x.abort.abort();
    x.store.set('website.name', 'B');
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('api usa adminFetch contra apiBase, rastrea el trabajo y marca las escrituras', async () => {
    const calls: { url: string; method?: string }[] = [];
    configureAdminFetch({
      base: '/api/admin',
      fetchImpl: (async (url: string, init: RequestInit = {}) => {
        calls.push({ url, method: init.method });
        return jsonResponse({ ok: true });
      }) as unknown as typeof fetch,
    });
    const x = open();
    const track = vi.fn(<T,>(p: Promise<T>) => p);
    const ctx = createExtensionContext({ ...x.ctx, work: { ...x.ctx.work, track } });
    await expect(ctx.api('/notas')).resolves.toEqual({ ok: true });
    await ctx.api('/notas', { method: 'POST', json: { a: 1 } });
    expect(calls).toEqual([{ url: '/api/admin/notas', method: undefined }, { url: '/api/admin/notas', method: 'POST' }]);
    expect(track.mock.calls.map((c) => c[1])).toEqual([{ write: false }, { write: true }]);
  });

  it('toast, confirm y helpers de dom funcionan; escapeHtml neutraliza marcado', async () => {
    const x = open();
    const ctx = createExtensionContext(x.ctx);
    ctx.toast('Hola', 'info');
    expect(document.getElementById('cms-toast-container')?.textContent).toContain('Hola');
    expect(ctx.dom.escapeHtml('<b>"x"</b>')).toBe('&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
    const el = ctx.dom.h('p', { onclick: 'alert(1)' }, '<img src=x onerror=1>');
    expect(el.getAttribute('onclick')).toBeNull();
    expect(el.querySelector('img')).toBeNull();
    const answer = ctx.confirm({ message: '¿Seguro?' });
    for (let i = 0; i < 20 && !document.querySelector('[data-cms-dialog]'); i++) await tick();
    (document.querySelector('[data-cms-dialog] [data-action="confirm"]') as HTMLElement).click();
    await expect(answer).resolves.toBe(true);
    ctx.setCount(4);
    expect(x.setCount).toHaveBeenCalledWith(4);
    expect(ctx.format.today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('montaje', () => {
  it('monta en el contenedor de la extensión con su contexto y limpia una sola vez', async () => {
    const x = open();
    const cleanup = vi.fn();
    let received: { root: HTMLElement; ctx: CmsExtensionContext } | null = null;
    registerExtension('notas', (root, ctx) => {
      received = { root, ctx };
      return cleanup;
    });
    const off = await mountExtension(x.ctx);
    expect(received!.root.dataset.cmsExtension).toBe('notas');
    expect(received!.ctx.tab.slug).toBe('notas');
    off();
    off();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('espera a una extensión que se registra después del shell', async () => {
    const x = open();
    const mounted = vi.fn();
    const pending = mountExtension(x.ctx);
    await tick();
    expect(mounted).not.toHaveBeenCalled();
    registerExtension('notas', mounted);
    await pending;
    expect(mounted).toHaveBeenCalledTimes(1);
  });

  it('sin registro tras el plazo muestra un aviso en la pestaña y no lanza', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const x = open();
    const pending = mountExtension(x.ctx);
    await vi.advanceTimersByTimeAsync(8001);
    await expect(pending).resolves.toBeTypeOf('function');
    expect(x.root.textContent).toContain('No se pudo mostrar esta pestaña');
    error.mockRestore();
  });

  it('una extensión que falla (al montar o al limpiar) no rompe el panel', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const x = open();
    registerExtension('notas', () => {
      throw new Error('boom');
    });
    const off = await mountExtension(x.ctx);
    expect(x.root.textContent).toContain('No se pudo mostrar esta pestaña');
    expect(() => off()).not.toThrow();

    const y = open();
    registerExtension('notas', async () => () => {
      throw new Error('al limpiar');
    });
    const off2 = await mountExtension(y.ctx);
    expect(() => off2()).not.toThrow();
    error.mockRestore();
  });

  it('el registro del cliente: registrar, consultar y esperar con abort', async () => {
    const mount = vi.fn();
    expect(getExtensionMount('x')).toBeUndefined();
    const waiting = waitForExtension('x', { timeoutMs: 1000 });
    registerExtension('x', mount);
    await expect(waiting).resolves.toBe(mount);
    const ac = new AbortController();
    const aborted = waitForExtension('y', { signal: ac.signal, timeoutMs: 1000 });
    ac.abort();
    await expect(aborted).resolves.toBeNull();
  });
});

describe('navegación (ClientRouter)', () => {
  const PAGE = (tab: string) => `
<span id="cms-draft-status" class="hidden"></span><button id="cms-btn-save"><span id="cms-save-label">Guardar</span></button>
<h2 id="cms-view-title"></h2><div id="cms-view-root"><div data-cms-placeholder="extension"></div><div data-cms-extension="notas"></div></div>
<template id="cms-empty-state-template"><div><h3 data-slot="title"></h3><p data-slot="text"></p></div></template>
<script type="application/json" id="cms-boot-data">${JSON.stringify({ v: 1, tab, config: load(), initial: null })}</script>`;

  it('monta en astro:page-load, limpia en astro:before-swap y vuelve a montar en la página siguiente', async () => {
    configureAdminFetch({ base: '/api/admin', fetchImpl: (async () => jsonResponse({ success: true, data: {}, rev: 'r1' })) as unknown as typeof fetch });
    const cleanup = vi.fn();
    const signals: AbortSignal[] = [];
    const mount = vi.fn((_root: HTMLElement, ctx: CmsExtensionContext) => {
      signals.push(ctx.signal);
      return cleanup;
    });
    registerExtension('notas', mount);

    document.body.innerHTML = PAGE('notas');
    bootCms();
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[data-cms-placeholder]')).toBeNull();
    expect(cleanup).not.toHaveBeenCalled();

    // Navega a otra pestaña del panel: el shell limpia la extensión antes del cambio de documento.
    const swap = new Event('astro:before-swap') as Event & { to: URL };
    swap.to = new URL('/admin/cms/notas', location.href);
    document.dispatchEvent(swap);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(signals[0]!.aborted).toBe(true);

    // Documento nuevo con la extensión otra vez (volver a la pestaña): se monta de nuevo, con una señal nueva.
    document.body.innerHTML = PAGE('notas');
    document.dispatchEvent(new Event('astro:after-swap'));
    document.dispatchEvent(new Event('astro:page-load'));
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
    expect(signals[1]!.aborted).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
