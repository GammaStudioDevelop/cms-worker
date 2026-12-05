import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import { createEmptyState, type CmsViewContext } from '../../src/client/api';
import { createStore, type CmsStore } from '../../src/client/store';
import { createWidgetContext } from '../../src/client/viewKit';
import { parseConfig } from '../../src/index';
import type { CmsConfig, TabConfig } from '../../src/config/types';
import { FIXTURES_DIR } from '../config/helpers';

const COMPONENTS = path.resolve(FIXTURES_DIR, '../src/components');

/** Cuerpo de un componente Astro sin expresiones (lo que va después del frontmatter). */
export function astroBody(rel: string): string {
  const src = fs.readFileSync(path.join(COMPONENTS, rel), 'utf8');
  return src.replace(/^---[\s\S]*?\n---\n/, '');
}

export function loadFixture(name: string): CmsConfig {
  return parseConfig(JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, `${name}.v2.json`), 'utf8'))).config;
}

const GRID = `
<div data-cms-filters hidden>
  <select data-filter="category" hidden></select>
  <button type="button" data-filter="featured" hidden aria-pressed="false">★ Destacados <span data-slot="count"></span></button>
  <select data-filter="sort" hidden></select>
</div>
<div data-cms-grid></div>`;

const TOOLBAR = `
<h2 id="cms-view-title"></h2>
<div id="cms-search-wrap"><input type="search" id="cms-search"><button type="button" id="cms-search-clear" class="hidden"></button></div>
<button type="button" id="cms-btn-add"></button>`;

export interface SetupOptions {
  data?: Record<string, unknown>;
  collections?: Record<string, Record<string, unknown>>;
  /** Cambios sobre la config ya normalizada (antes de armar el contexto). */
  patch?: (config: CmsConfig) => void;
}

export interface Harness {
  config: CmsConfig;
  tab: TabConfig;
  store: CmsStore;
  ctx: CmsViewContext;
  root: HTMLElement;
  abort: AbortController;
  sync: { applyServerChange: ReturnType<typeof vi.fn>; rememberServerItem: ReturnType<typeof vi.fn> };
  setCount: ReturnType<typeof vi.fn>;
  cleanup: () => void;
}

/** Arma la página (toolbar, plantillas, editor) y el contexto de la vista de `slug`. No monta la vista. */
export function setup(config: CmsConfig, slug: string, opts: SetupOptions = {}): Harness {
  opts.patch?.(config);
  const tab = config.tabs.find((t) => t.slug === slug)!;
  const sections = tab.type === 'single' ? (tab.sections ?? []) : [];
  const viewMarkup =
    tab.type === 'collection' || tab.type === 'view'
      ? GRID
      : '<div data-cms-list-mount></div><div data-cms-form-mount></div>';
  const body = sections.length
    ? sections.map((_, i) => `<section data-section-body="${i}"><div data-cms-form-mount></div></section>`).join('')
    : viewMarkup;
  document.body.innerHTML = `${TOOLBAR}<div id="cms-view-root">${body}</div>
    <template id="cms-empty-state-template"><div><h3 data-slot="title"></h3><p data-slot="text"></p></div></template>
    ${astroBody('views/CmsCard.astro')}${astroBody('views/CmsListRow.astro')}${astroBody('CmsEntryEditorModal.astro')}`;
  const root = document.getElementById('cms-view-root')!;
  const store = createStore({ doc: { data: opts.data ?? {}, collections: opts.collections ?? {} } });
  store.setMeta({ syncedSnapshot: store.snapshot() });
  const abort = new AbortController();
  const sync = { applyServerChange: vi.fn((fn: () => void) => { fn(); store.notify('remote'); }), rememberServerItem: vi.fn() };
  const setCount = vi.fn();
  const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
  const work = { track: <T>(p: Promise<T>) => p, waitForPending: async () => {}, pending: 0, pendingWrites: 0 };
  const ctx: CmsViewContext = {
    config,
    tab,
    root,
    store,
    sync: sync as unknown as CmsViewContext['sync'],
    work,
    toolbar: {
      title: q('cms-view-title'),
      searchWrap: q('cms-search-wrap'),
      searchInput: q<HTMLInputElement>('cms-search'),
      clearSearch: q<HTMLButtonElement>('cms-search-clear'),
      addButton: q<HTMLButtonElement>('cms-btn-add'),
    },
    signal: abort.signal,
    setCount,
    refreshCounts: async () => {},
    createEmptyState,
    fieldContext: createWidgetContext(config, store),
  };
  return { config, tab, store, ctx, root, abort, sync, setCount, cleanup: () => abort.abort() };
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, from: ParentNode = document): T => from.querySelector(sel) as T;
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string, from: ParentNode = document): T[] => [...from.querySelectorAll<T>(sel)];

export function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Escribe en el campo `name` del editor abierto. */
export function fillField(name: string, value: string): void {
  const el = document.querySelector(`#cms-entry-editor [data-field="${name}"] input, #cms-entry-editor [data-field="${name}"] textarea`) as HTMLInputElement;
  typeInto(el, value);
}

export const click = (el: Element | null) => (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));

/** Espera el diálogo de confirmación del panel y lo acepta o cancela. */
export async function answerDialog(accept: boolean): Promise<string> {
  for (let i = 0; i < 20 && !document.querySelector('[data-cms-dialog]'); i++) await tick();
  const dialog = document.querySelector('[data-cms-dialog]') as HTMLElement;
  if (!dialog) throw new Error('no apareció el diálogo de confirmación');
  const text = dialog.textContent ?? '';
  click(dialog.querySelector(accept ? '[data-action="confirm"]' : '[data-action="cancel"]'));
  await tick();
  return text;
}
