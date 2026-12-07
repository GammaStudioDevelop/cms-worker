/**
 * Vista `collection`: grilla de tarjetas de una lista del backend, con búsqueda, filtros, orden, alta,
 * edición, duplicado y borrado. `views/view.ts` la reutiliza para las pestañas `view` (lista filtrada de
 * otra colección). Dibuja con las plantillas de `CmsCollectionGrid.astro` / `CmsCard.astro`.
 */
import { createDataGate, skeletonCards } from '../skeleton';
import type { CollectionTab, TabConfig, ViewTab } from '../../config/types.ts';
import { registerView, type CmsViewContext, type CmsViewCleanup } from '../api';
import {
  applyGridFilters,
  buildCard,
  categoryFieldOf,
  categoryOptions,
  duplicateItem,
  editorPrice,
  featuredFieldOf,
  itemTitle,
  matchesFilter,
  matchesViewFilter,
  newItem,
  NO_CATEGORY,
  pickItem,
  sortItems,
  sortOptionsOf,
  type BadgeTone,
  type Item,
  type SortKey,
} from '../collections';
import { h, slot } from '../dom';
import { getActiveEditor, openEntryEditor, restoreEntryDraft } from '../editor';
import { adminFetch, CmsHttpError, describeError } from '../http';
import { todayISO } from '../format';
import { stagger } from '../motion';
import { getPath, setPath } from '../paths';
import { nextId } from '../sync';
import { showToast } from '../ui/toast';
import { clone, cloneTpl, entryNoun, thumbSrc, widgetContext } from '../viewKit';

const TONE_CLASS: Record<BadgeTone, string> = {
  default: 'bg-cms-surface/90 text-cms-main border border-cms-border',
  accent: 'bg-cms-accent text-white',
  muted: 'bg-black/60 text-white',
  danger: 'bg-rose-950/90 text-rose-300 border border-rose-800/40',
  warning: 'bg-amber-500 text-white',
  info: 'bg-sky-600 text-white',
  success: 'bg-emerald-600 text-white',
};
const BADGE_BASE = 'px-2 py-0.5 text-xs font-bold backdrop-blur-md';
const CHIP_CLASS = 'px-2 py-0.5 rounded-md bg-cms-surface/90 backdrop-blur-md text-xs font-semibold text-cms-accent border border-cms-accent/30';
const FLAG_CLASS = 'px-2 py-0.5 rounded-md bg-rose-950/90 text-rose-300 text-xs font-bold border border-rose-800/40';
const QUICK_CLASS =
  'shrink-0 whitespace-nowrap flex items-center gap-1 px-3 py-1 rounded-xl bg-sky-500/15 hover:bg-sky-600 text-sky-700 hover:text-white text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer';

function sourceOf(ctx: CmsViewContext, tab: TabConfig): CollectionTab | null {
  if (tab.type === 'collection') return tab;
  if (tab.type !== 'view') return null;
  const src = ctx.config.tabs.find((t) => t.slug === tab.of);
  return src?.type === 'collection' ? src : null;
}

/** Monta la grilla de una pestaña `collection` o `view`. */
export function mountCollectionGrid(ctx: CmsViewContext): CmsViewCleanup {
  const { root, store, signal, toolbar, config } = ctx;
  const tab = ctx.tab;
  const viewTab: ViewTab | null = tab.type === 'view' ? tab : null;
  const source = sourceOf(ctx, tab);
  const fieldCtx = widgetContext(ctx);
  const siteId = config.site.id;

  if (!source) {
    root.replaceChildren(ctx.createEmptyState('Esta sección no está lista', 'Algo de su configuración no está bien. Avisale a quien administra el sitio.'));
    return () => {};
  }

  const gridEl = root.querySelector<HTMLElement>('[data-cms-grid]') ?? root.appendChild(h('div', { 'data-cms-grid': '' }));
  const filtersEl = root.querySelector<HTMLElement>('[data-cms-filters]');
  const categorySel = filtersEl?.querySelector<HTMLSelectElement>('[data-filter="category"]') ?? null;
  const featuredBtn = filtersEl?.querySelector<HTMLButtonElement>('[data-filter="featured"]') ?? null;
  const sortSel = filtersEl?.querySelector<HTMLSelectElement>('[data-filter="sort"]') ?? null;
  const noun = entryNoun(source.entryLabel);
  const catField = categoryFieldOf(source);
  const featuredField = featuredFieldOf(source);
  const sortOptions = sortOptionsOf(source);
  const state = { query: '', category: '', featuredOnly: false, sort: '' as SortKey };

  const list = (): Item[] => {
    const l = store.doc.collections[source.collection]?.[source.listKey];
    return Array.isArray(l) ? (l as Item[]) : [];
  };
  const ensureList = (): Item[] => store.list<Item>(source.collection, source.listKey);
  const inTab = (item: Item): boolean => {
    if (viewTab) return matchesViewFilter(item, viewTab.filter, source, store.doc.data, todayISO(config.site.timeZone));
    return source.filter ? matchesFilter(item, source.filter) : true;
  };
  const findIndexById = (l: Item[], id: unknown): number => l.findIndex((p) => p && String(p.id) === String(id));
  const imageAllowsUrl = source.fields.some((f) => f.name === source.card.image && f.allowUrl === true);
  const resolveUrl = (url: string): string => thumbSrc(fieldCtx, url, imageAllowsUrl);

  // --- Editor ---
  function openEditor(item: Item | null, restored?: { values: Item; isNew: boolean }): void {
    const isNew = restored ? restored.isNew : item === null;
    const base: Item = restored?.values ?? (item ? clone(item) : newItem(source!, ensureList(), todayISO(config.site.timeZone), store.doc.data));
    openEntryEditor({
      fields: source!.fields,
      values: base,
      baseline: restored && item ? clone(item) : undefined,
      isNew,
      noun,
      titleOf: (v) => itemTitle(v, source!),
      priceOf: source!.card.subtitleFormat === 'currency' ? (v) => editorPrice(v, source!, fieldCtx) : undefined,
      fieldContext: fieldCtx,
      itemId: String(base.id ?? ''),
      deletable: true,
      deleteMessage: `¿Eliminar "${itemTitle(base, source!) || noun}"? Se quita de la lista y se publica al guardar los cambios.`,
      draft: { siteId, scope: tab.slug, ref: { id: base.id } },
      onApply: applyEntry,
      onDelete: () => removeEntry(base.id),
    });
  }

  function applyEntry(values: Item): void {
    const l = ensureList();
    if (values.id === undefined || values.id === null || values.id === '') values.id = nextId(l, source!.idStrategy);
    // Se ubica por id (no por posición): si ya está en la lista se reemplaza, así un doble "Aplicar" no lo duplica.
    const at = findIndexById(l, values.id);
    if (at >= 0) l[at] = values;
    else if (source!.newEntryPosition === 'end') l.push(values);
    else l.unshift(values);
    store.notify('edit');
    const stillHere = inTab(values);
    showToast(
      stillHere ? 'Cambios aplicados' : `Cambios aplicados. "${itemTitle(values, source!) || noun}" ya no aparece en esta pestaña.`,
      stillHere ? 'success' : 'info',
    );
  }

  function removeEntry(id: unknown): void {
    const l = ensureList();
    const at = findIndexById(l, id);
    if (at >= 0) l.splice(at, 1);
    store.notify('edit');
    showToast('Elemento eliminado', 'info');
  }

  function duplicate(item: Item): void {
    const l = ensureList();
    const at = l.indexOf(item);
    if (at < 0) return;
    l.splice(at + 1, 0, duplicateItem(item, source!, l, todayISO(config.site.timeZone)));
    store.notify('edit');
    showToast(`Se creó una copia (${noun})`, 'success');
  }

  // --- Acciones rápidas (vista): se aplican al borrador; con `itemEndpoint` se publican al instante ---
  async function runQuick(item: Item, action: ViewTab['quickActions'][number], button: HTMLButtonElement): Promise<void> {
    const title = itemTitle(item, source!) || noun;
    const applyLocal = (serverItem?: Item) => {
      for (const [path, value] of Object.entries(action.set)) setPath(item, path, value);
      if (serverItem && typeof serverItem._rev === 'string') item._rev = serverItem._rev;
    };
    const endpoint = config.capabilities.itemEndpoint;
    if (!endpoint || item.id === undefined) {
      applyLocal();
      store.notify('edit');
      showToast(`"${title}" actualizado. Tocá "Guardar" para publicarlo.`, 'info');
      return;
    }
    const path = endpoint.replace('{id}', encodeURIComponent(String(item.id)));
    button.disabled = true;
    const job = (async () => {
      try {
        let current: Item | null = null;
        try {
          current = pickItem(await adminFetch(path));
        } catch (err) {
          if (!(err instanceof CmsHttpError && err.status === 404)) throw err;
        }
        if (!current) {
          // Todavía no está en el servidor: se publica con "Guardar".
          applyLocal();
          store.notify('edit');
          showToast(`"${title}" actualizado. Tocá "Guardar" para publicarlo.`, 'info');
          return;
        }
        const body = clone(current);
        for (const [key, value] of Object.entries(clone(action.set))) setPath(body, key, value);
        const updated = pickItem(await adminFetch(path, { method: 'PUT', json: body }));
        ctx.sync.applyServerChange(() => {
          applyLocal(updated ?? undefined);
          if (updated) ctx.sync.rememberServerItem(updated, typeof current?._rev === 'string' ? current._rev : undefined);
        });
        showToast(`"${title}" actualizado`, 'success');
      } catch (err) {
        console.error(err);
        showToast(`No se pudo actualizar: ${describeError(err)}`, 'error');
        button.disabled = false;
      }
    })();
    await ctx.work.track(job, { write: true });
  }

  // --- Dibujo ---
  function fillCard(item: Item): HTMLElement {
    const card = cloneTpl('card');
    const model = buildCard(item, source!, fieldCtx, { data: store.doc.data, today: todayISO(config.site.timeZone) });
    const q = (name: string) => slot(card, name);
    const img = q('image') as HTMLImageElement | null;
    const noImage = q('no-image');
    const url = model.image ? resolveUrl(model.image) : '';
    if (img && url) {
      img.setAttribute('src', url);
      img.alt = model.title;
      img.addEventListener('error', () => img.classList.add('opacity-40'), { once: true });
      noImage?.remove();
    } else {
      img?.remove();
    }
    const badges = q('badges');
    badges?.append(
      ...model.chips.map((c) => h('span', { class: CHIP_CLASS }, c)),
      ...model.badges.filter((b) => b.position !== 'bottom').map((b) => h('span', { class: `${BADGE_BASE} rounded-md ${TONE_CLASS[b.tone] ?? TONE_CLASS.default}` }, b.text)),
      ...model.flags.map((f) => h('span', { class: FLAG_CLASS }, f)),
    );
    // Abajo a la derecha, frente al precio: pastillas (p. ej. ofertas).
    const bottom = model.badges.filter((b) => b.position === 'bottom');
    const badgesBottom = q('badges-bottom');
    if (badgesBottom) {
      badgesBottom.append(...bottom.map((b) => h('span', { class: `${BADGE_BASE} rounded-full shadow-sm ${TONE_CLASS[b.tone] ?? TONE_CLASS.default}` }, b.text)));
      badgesBottom.hidden = bottom.length === 0;
    }
    const sub = q('subtitle');
    if (sub) {
      if (model.discount) {
        // Original tachado y atenuado, final destacado, en el mismo lugar del precio.
        sub.replaceChildren(
          h('span', { class: 'mr-1.5 text-xs font-normal text-white/70 line-through' }, model.discount.original),
          h('span', { class: 'font-bold' }, model.discount.final),
        );
        sub.setAttribute('role', 'img');
        sub.setAttribute('aria-label', model.discount.label);
        sub.hidden = false;
      } else {
        sub.textContent = model.subtitle;
        sub.removeAttribute('aria-label');
        sub.removeAttribute('role');
        sub.hidden = !model.subtitle;
      }
    }
    const titleEl = q('title');
    if (titleEl) titleEl.textContent = model.title;
    const dates = q('dates');
    if (dates) {
      dates.textContent = model.dates;
      dates.hidden = !model.dates;
    }
    if (model.flags.length) card.classList.add('opacity-60');
    card.dataset.id = String(item.id ?? '');

    const actions = q('actions');
    if (viewTab && actions) {
      for (const action of viewTab.quickActions) {
        const btn = h('button', { type: 'button', class: QUICK_CLASS, dataset: { action: 'quick' } }, action.label) as HTMLButtonElement;
        btn.addEventListener('click', () => void runQuick(item, action, btn));
        actions.prepend(btn);
      }
    }
    for (const el of card.querySelectorAll<HTMLElement>('[data-action="edit"]')) {
      el.addEventListener('click', () => openEditor(item));
      if (el.getAttribute('role') === 'button') {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openEditor(item);
          }
        });
      }
    }
    card.querySelector('[data-action="duplicate"]')?.addEventListener('click', () => duplicate(item));
    return card;
  }

  function paintFilters(visible: Item[]): void {
    if (!filtersEl) return;
    const total = visible.length;
    let any = false;
    if (categorySel && source!.filters.category) {
      const { options, uncategorized } = categoryOptions(visible, catField, store.get('filters'));
      let current = state.category;
      if (current && current !== NO_CATEGORY && !options.some((o) => o.value === current)) current = state.category = '';
      if (current === NO_CATEGORY && uncategorized === 0) current = state.category = '';
      categorySel.replaceChildren(
        h('option', { value: '' }, `Todas las categorías (${total})`),
        ...options.map((o) => h('option', { value: o.value }, `${o.label} (${o.count})`)),
        ...(uncategorized > 0 ? [h('option', { value: NO_CATEGORY }, `Sin categoría (${uncategorized})`)] : []),
      );
      categorySel.value = current;
      categorySel.hidden = options.length === 0 && uncategorized === 0;
      any ||= !categorySel.hidden;
    } else if (categorySel) categorySel.hidden = true;

    if (featuredBtn && source!.filters.featured && featuredField) {
      const count = visible.filter((i) => getPath(i, featuredField)).length;
      const countEl = slot(featuredBtn, 'count');
      if (countEl) countEl.textContent = `(${count})`;
      featuredBtn.setAttribute('aria-pressed', String(state.featuredOnly));
      featuredBtn.hidden = false;
      any = true;
    } else {
      if (featuredBtn) featuredBtn.hidden = true;
      state.featuredOnly = false;
    }

    if (sortSel) {
      const show = source!.filters.sort && total > 1 && sortOptions.length > 1;
      if (!sortSel.options.length) sortSel.replaceChildren(...sortOptions.map((o) => h('option', { value: o.value }, o.label)));
      sortSel.value = state.sort;
      sortSel.hidden = !show;
      any ||= show;
    }
    filtersEl.hidden = !any;
  }

  let entered = false;
  const gate = createDataGate(ctx, gridEl, () => skeletonCards(6));
  function render(): void {
    if (!gate.ready) return;
    const all = list();
    const visible = all.filter(inTab);
    ctx.setCount(visible.length);
    paintFilters(visible);
    const shown = sortItems(applyGridFilters(visible, source!, state), state.sort, source!);

    if (!shown.length) {
      const filtered = Boolean(state.query.trim() || state.category || state.featuredOnly);
      let title: string;
      let text: string;
      if (filtered) {
        title = 'No se encontraron resultados';
        text = state.query.trim() ? `No hay coincidencias para "${state.query.trim()}"${state.category || state.featuredOnly ? ' con los filtros elegidos' : ''}.` : 'No hay elementos con los filtros elegidos.';
      } else if (viewTab) {
        title = 'No hay elementos en esta vista';
        text = viewTab.description ?? 'Cuando haya elementos que cumplan la condición, van a aparecer acá.';
      } else {
        title = 'Todavía no hay elementos';
        text = `Usá el botón "Nuevo" para agregar el primero (${noun}).`;
      }
      gridEl.replaceChildren(ctx.createEmptyState(title, text));
      return;
    }
    const cards = shown.map(fillCard);
    gridEl.replaceChildren(...cards);
    // Solo la primera vez que hay tarjetas: no en cada tecla del buscador ni en cada cambio del store.
    if (!entered) {
      entered = true;
      stagger(cards, 'fadeUp', { signal });
    }
  }

  // --- Conexiones ---
  const { searchInput, clearSearch, addButton } = toolbar;
  const onSearch = () => {
    state.query = searchInput?.value ?? '';
    clearSearch?.classList.toggle('hidden', !state.query);
    render();
  };
  searchInput?.addEventListener('input', onSearch, { signal });
  clearSearch?.addEventListener(
    'click',
    () => {
      if (searchInput) searchInput.value = '';
      onSearch();
      searchInput?.focus();
    },
    { signal },
  );
  if (!viewTab) addButton?.addEventListener('click', () => openEditor(null), { signal });
  categorySel?.addEventListener(
    'change',
    () => {
      state.category = categorySel.value;
      render();
    },
    { signal },
  );
  featuredBtn?.addEventListener(
    'click',
    () => {
      state.featuredOnly = !state.featuredOnly;
      render();
    },
    { signal },
  );
  sortSel?.addEventListener(
    'change',
    () => {
      state.sort = sortSel.value as SortKey;
      render();
    },
    { signal },
  );
  const unsubscribe = store.subscribe(render);
  gate.open(render);

  // Editor que quedó abierto al cambiar de página.
  const restored = restoreEntryDraft(siteId, tab.slug);
  if (restored) {
    const item = restored.isNew ? null : (list().find((p) => String(p.id) === String(restored.ref.id)) ?? null);
    openEditor(item, { values: restored.values, isNew: restored.isNew });
  }

  return () => {
    unsubscribe();
    getActiveEditor()?.dispose();
  };
}

registerView('collection', mountCollectionGrid);
