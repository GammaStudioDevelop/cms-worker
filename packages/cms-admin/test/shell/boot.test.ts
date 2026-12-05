// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearViews, getView, jsonForScript, plainTitle, registerView, tabHref, titleParts, type CmsViewContext } from '../../src/client/api';
import { countFor, legacyHashTarget, mountPage, readBootData, redirectLegacyHash, resetBootForTests, type BootData } from '../../src/client/boot';
import { configureAdminFetch } from '../../src/client/http';
import { createStore } from '../../src/client/store';
import { parseConfig } from '../../src/index';

const raw = {
  version: 2,
  site: { id: 'demo' },
  tabs: [
    { slug: 'productos', title: '📦 Productos ({count})', type: 'collection', default: true, collection: 'products', fields: [{ name: 'name', label: 'Nombre', type: 'string' }] },
    { slug: 'guestLists', title: 'Invitados', type: 'single', fields: [] },
    { slug: 'sucursales', title: 'Sucursales', type: 'object_list', rootKey: 'branches', itemLabel: 'sucursal', fields: [] },
  ],
};
const config = parseConfig(raw).config;
const bootData = (tab: string, initial: unknown = null): BootData => ({ v: 1, tab, config, initial });

const PAGE = `
<aside id="cms-sidebar" class="-translate-x-full"></aside><div id="cms-sidebar-overlay" class="hidden"></div>
<button id="cms-btn-menu"></button><button id="cms-btn-close-menu"></button>
<span id="cms-draft-status" class="hidden"></span><button id="cms-btn-save"><span id="cms-save-label">Guardar</span></button>
<button id="cms-btn-reset"></button><button id="cms-btn-deploy"></button><span id="cms-deploy-dot"></span>
<span data-cms-count="productos">…</span><a data-cms-link="sucursales"><span data-cms-count="sucursales" class="hidden"></span></a>
<h2 id="cms-view-title"></h2><div id="cms-search-wrap"><input id="cms-search"></div><button id="cms-btn-add"></button>
<div id="cms-view-root"><div data-cms-placeholder="collection"></div></div>
<template id="cms-empty-state-template"><div><h3 data-slot="title"></h3><p data-slot="text"></p></div></template>`;

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  document.body.innerHTML = PAGE;
  localStorage.clear();
  clearViews();
  configureAdminFetch({
    base: '/api/admin',
    fetchImpl: (async () => jsonResponse({ success: true, data: {}, products: { products: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }, rev: 'r1' })) as unknown as typeof fetch,
  });
});
afterEach(() => {
  resetBootForTests();
  document.body.innerHTML = '';
});

describe('redirección de hash', () => {
  it('#guestLists -> /admin/cms/guestLists', () => {
    expect(legacyHashTarget(config, 'productos', '#guestLists')).toBe('/admin/cms/guestLists');
    expect(legacyHashTarget(config, 'guestLists', '#productos')).toBe('/admin/cms');
  });

  it('ignora hashes vacíos, de la misma pestaña o desconocidos', () => {
    expect(legacyHashTarget(config, 'productos', '')).toBeNull();
    expect(legacyHashTarget(config, 'productos', '#productos')).toBeNull();
    expect(legacyHashTarget(config, 'productos', '#seccion-x')).toBeNull();
  });

  it('redirectLegacyHash usa location.replace', () => {
    const replace = vi.fn();
    expect(redirectLegacyHash(config, 'productos', { hash: '#guestLists', replace })).toBe(true);
    expect(replace).toHaveBeenCalledWith('/admin/cms/guestLists');
    expect(redirectLegacyHash(config, 'productos', { hash: '', replace })).toBe(false);
    expect(replace).toHaveBeenCalledTimes(1);
  });
});

describe('registro de vistas', () => {
  it('registerView / getView por tipo', () => {
    const mount = vi.fn();
    expect(getView('collection')).toBeUndefined();
    registerView('collection', mount);
    expect(getView('collection')).toBe(mount);
    expect(getView('single')).toBeUndefined();
  });

  it('mountPage monta la vista del tipo con su contexto, quita el placeholder y limpia al desmontar', async () => {
    let ctx!: CmsViewContext;
    const cleanup = vi.fn();
    registerView('collection', (c) => {
      ctx = c;
      return cleanup;
    });
    const page = mountPage(bootData('productos'));
    await vi.waitFor(() => expect(ctx).toBeDefined());
    expect(ctx.tab.slug).toBe('productos');
    expect(ctx.root.id).toBe('cms-view-root');
    expect(ctx.toolbar.searchInput?.id).toBe('cms-search');
    expect(ctx.toolbar.addButton?.id).toBe('cms-btn-add');
    expect(document.querySelector('[data-cms-placeholder]')).toBeNull();
    expect(ctx.store).toBe(page.store);
    ctx.setCount(7);
    expect(document.querySelector('[data-cms-count="productos"]')?.textContent).toBe('7');
    const empty = ctx.createEmptyState('Sin datos', 'Agregá uno');
    expect(empty.querySelector('[data-slot="title"]')?.textContent).toBe('Sin datos');
    const aborted = vi.fn();
    ctx.signal.addEventListener('abort', aborted);
    page.dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(aborted).toHaveBeenCalled();
  });

  it('sin vista registrada deja el placeholder', () => {
    const page = mountPage(bootData('productos'));
    expect(document.querySelector('[data-cms-placeholder]')).not.toBeNull();
    page.dispose();
  });

  it('una vista que falla no rompe la página', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    registerView('collection', () => {
      throw new Error('boom');
    });
    const page = mountPage(bootData('productos'));
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    page.dispose();
  });
});

describe('página', () => {
  it('muestra el contador al conocer los datos y el indicador de borrador', async () => {
    const page = mountPage(bootData('productos'));
    await vi.waitFor(() => expect(document.querySelector('[data-cms-count="productos"]')?.textContent).toBe('2'));
    expect(page.store.doc.collections.products).toBeDefined();
    const status = document.getElementById('cms-draft-status')!;
    page.store.update((doc) => {
      (doc.collections.products!.products as unknown[]).push({ id: 'c', name: 'C' });
    });
    expect(status.classList.contains('hidden')).toBe(false);
    expect(document.querySelector('[data-cms-count="productos"]')?.textContent).toBe('3');
    page.dispose();
  });

  it('el botón de menú abre y cierra el sidebar en móvil', () => {
    const page = mountPage(bootData('productos'));
    const side = document.getElementById('cms-sidebar')!;
    document.getElementById('cms-btn-menu')!.click();
    expect(side.classList.contains('-translate-x-full')).toBe(false);
    document.getElementById('cms-sidebar-overlay')!.click();
    expect(side.classList.contains('-translate-x-full')).toBe(true);
    page.dispose();
  });
});

describe('utilidades', () => {
  it('countFor no crea colecciones en el documento', () => {
    const store = createStore();
    const productos = config.tabs[0]!;
    expect(countFor(productos, store)).toBeNull();
    expect(store.doc.collections).toEqual({});
    store.update((d) => {
      d.collections.products = { products: [{ id: 1 }, { id: 2 }] };
      d.data.branches = [{ name: 'x' }];
    });
    expect(countFor(productos, store)).toBe(2);
    expect(countFor(config.tabs[2]!, store)).toBe(1);
    expect(countFor(config.tabs[1]!, store)).toBeNull();
  });

  it('readBootData lee el JSON de la página y rechaza basura', () => {
    document.body.innerHTML = `<script type="application/json" id="cms-boot-data">${jsonForScript({ v: 1, tab: 'x', config, initial: null })}</script>`;
    expect(readBootData()?.tab).toBe('x');
    document.body.innerHTML = '<script type="application/json" id="cms-boot-data">{nope</script>';
    expect(readBootData()).toBeNull();
    document.body.innerHTML = '';
    expect(readBootData()).toBeNull();
  });

  it('títulos, hrefs y JSON seguro', () => {
    expect(titleParts('📦 Productos ({count})')).toEqual(['📦 Productos (', ')']);
    expect(plainTitle('📦 Productos ({count})')).toBe('📦 Productos');
    expect(plainTitle('Invitados {count}')).toBe('Invitados');
    expect(plainTitle('ℹ️ Info')).toBe('ℹ️ Info');
    expect(tabHref(config, config.tabs[0]!)).toBe('/admin/cms');
    expect(tabHref(config, config.tabs[1]!)).toBe('/admin/cms/guestLists');
    const out = jsonForScript({ a: '</script><!--', b: 'x&y' });
    expect(out).not.toMatch(/[<>&]/);
    expect(JSON.parse(out)).toEqual({ a: '</script><!--', b: 'x&y' });
  });
});
