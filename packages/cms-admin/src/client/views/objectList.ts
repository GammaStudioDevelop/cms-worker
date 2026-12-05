/**
 * Vista `object_list`: lista simple de objetos dentro de `data` (reseñas, horarios, álbumes), con la ruta
 * `rootKey` anidada ("kitchen.shifts"). Filas con foto, título, segunda línea (`secondaryTemplate`) y badge;
 * alta (al inicio o al final), edición en el editor lateral y borrado con confirmación.
 * `views/single.ts` la usa también para las secciones `object_list` de una pestaña `single`.
 */
import { createDataGate, skeletonRows } from '../skeleton';
import { stagger } from '../motion';
import type { FieldConfig } from '../../config/types.ts';
import { registerView, type CmsViewCleanup, type CmsViewContext } from '../api';
import { fieldDefaults } from '../collections';
import { h, slot } from '../dom';
import { getActiveEditor, openEntryEditor, restoreEntryDraft } from '../editor';
import { todayISO } from '../format';
import { ensureList, getPath } from '../paths';
import { cmsConfirm } from '../ui/confirm';
import { showToast } from '../ui/toast';
import { clone, cloneTpl, thumbSrc, widgetContext } from '../viewKit';

type Row = Record<string, unknown>;

/** Lo que necesita la lista: lo comparten `ObjectListTab` y `SectionConfig`. */
export interface ListParams {
  rootKey: string;
  itemLabel: string;
  displayField?: string;
  secondaryTemplate?: string;
  imageField?: string;
  badgeField?: string;
  newEntryPosition: 'start' | 'end';
  fields: FieldConfig[];
}

export interface ListMountOptions {
  /** Clave del borrador del editor: slug de la pestaña (o `slug#sección`). */
  scope: string;
  /** true = la barra superior maneja el buscador, el botón "Nuevo" y el contador de la pestaña. */
  toolbar: boolean;
}

const asText = (v: unknown): string => {
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join(', ');
  return v === null || v === undefined || typeof v === 'object' ? '' : String(v);
};

/** "{from} a {to} hs" con los campos del objeto; vacío si no hay ningún valor. */
export function fillTemplate(template: string, item: unknown): string {
  let filled = false;
  const out = template.replace(/\{([\w.-]+)\}/g, (_, path: string) => {
    const v = asText(getPath(item, path)).trim();
    if (v) filled = true;
    return v;
  });
  return filled ? out.trim() : '';
}

function searchText(item: unknown): string {
  if (item === null || item === undefined) return '';
  if (typeof item !== 'object') return String(item);
  return Object.values(item as Record<string, unknown>).map(searchText).join(' ');
}

const firstUrl = (v: unknown): string => {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === 'string' ? x : '';
};

/** Contenedor propio de la vista dentro de `root` (lo dibuja el componente; si falta se agrega uno). */
export function mountPoint(root: HTMLElement, attr: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[${attr}]`) ?? root.appendChild(h('div', { [attr]: '' }));
}

export function mountObjectList(ctx: CmsViewContext, host: HTMLElement, params: ListParams, opts: ListMountOptions): CmsViewCleanup {
  const { store, signal, config } = ctx;
  const fieldCtx = widgetContext(ctx);
  const noun = params.itemLabel || 'elemento';
  const state = { query: '' };
  const titleField = params.displayField ?? params.fields.find((f) => f.name !== 'id')?.name ?? '';

  const list = (): Row[] => {
    const l = getPath(store.doc.data, params.rootKey);
    return Array.isArray(l) ? (l as Row[]) : [];
  };
  const titleOf = (item: Row): string => asText(getPath(item, titleField)).trim();

  const ul = h('ul', { class: 'flex flex-col gap-2', 'data-cms-list': params.rootKey });
  const inlineAdd = opts.toolbar
    ? null
    : (h(
        'button',
        {
          type: 'button',
          class:
            'self-start flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cms-accent/15 hover:bg-cms-accent/25 text-cms-accent border border-cms-accent/40 text-xs font-semibold transition active:scale-95 cursor-pointer',
          dataset: { action: 'add' },
        },
        `+ Agregar ${noun}`,
      ) as HTMLButtonElement);
  host.replaceChildren(h('div', { class: 'flex flex-col gap-3' }, inlineAdd, ul));

  // --- Editor ---
  function openEditor(entry: Row | null, restored?: { values: Row; isNew: boolean }): void {
    const isNew = restored ? restored.isNew : entry === null;
    const values: Row = restored?.values ?? (entry ? clone(entry) : fieldDefaults(params.fields, todayISO(config.site.timeZone)));
    const originalSnap = entry ? JSON.stringify(entry) : '';
    openEntryEditor({
      fields: params.fields,
      values,
      baseline: restored && entry ? clone(entry) : undefined,
      isNew,
      noun,
      titleOf: (v) => asText(getPath(v, titleField)),
      fieldContext: fieldCtx,
      deletable: true,
      deleteMessage: `¿Eliminar este ${noun}? Se quita de la lista y se publica al guardar los cambios.`,
      draft: { siteId: config.site.id, scope: opts.scope, ref: { index: entry ? list().indexOf(entry) : -1 } },
      onApply: (next) => {
        const l = ensureList<Row>(store.doc.data, params.rootKey);
        let at = entry ? l.indexOf(entry) : -1;
        if (at < 0 && originalSnap) at = l.findIndex((x) => JSON.stringify(x) === originalSnap);
        if (at >= 0) l[at] = next;
        else if (params.newEntryPosition === 'end') l.push(next);
        else l.unshift(next);
        // Si se vuelve a abrir esta fila sin recargar, el siguiente "Aplicar" ubica el objeto nuevo.
        entry = next;
        store.notify('edit');
        showToast('Cambios aplicados', 'success');
      },
      onDelete: () => removeAt(entry),
    });
  }

  function removeAt(entry: Row | null): void {
    const l = ensureList<Row>(store.doc.data, params.rootKey);
    let at = entry ? l.indexOf(entry) : -1;
    // Los datos pudieron recargarse con el editor abierto: se ubica la fila por su contenido.
    if (at < 0 && entry) {
      const snap = JSON.stringify(entry);
      at = l.findIndex((x) => JSON.stringify(x) === snap);
    }
    if (at < 0) {
      showToast('No se encontró el elemento: puede que ya se haya eliminado.', 'warning');
      return;
    }
    l.splice(at, 1);
    store.notify('edit');
    showToast('Elemento eliminado', 'info');
  }

  async function confirmRemove(entry: Row): Promise<void> {
    const ok = await cmsConfirm({
      title: 'Eliminar',
      message: `¿Eliminar "${titleOf(entry) || noun}"? Se quita de la lista y se publica al guardar los cambios.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (ok) removeAt(entry);
  }

  // --- Dibujo ---
  function fillRow(entry: Row): HTMLElement {
    const row = cloneTpl('list-row');
    const title = titleOf(entry);
    const titleEl = slot(row, 'title');
    if (titleEl) titleEl.textContent = title || `${noun} sin título`;
    const secondary = slot(row, 'secondary');
    const second = params.secondaryTemplate ? fillTemplate(params.secondaryTemplate, entry) : '';
    if (secondary) {
      secondary.textContent = second;
      secondary.hidden = !second;
    }
    const badge = slot(row, 'badge');
    const badgeText = params.badgeField ? asText(getPath(entry, params.badgeField)).trim() : '';
    if (badge) {
      badge.textContent = badgeText;
      badge.hidden = !badgeText;
    }
    const img = slot(row, 'image') as HTMLImageElement | null;
    const raw = params.imageField ? firstUrl(getPath(entry, params.imageField)) : '';
    const url = raw ? thumbSrc(fieldCtx, raw, params.fields.some((f) => f.name === params.imageField && f.allowUrl === true)) : '';
    if (img && url) {
      img.setAttribute('src', url);
      img.alt = title || noun;
      img.addEventListener('error', () => img.classList.add('opacity-40'), { once: true });
    } else {
      img?.remove();
    }
    for (const el of row.querySelectorAll<HTMLElement>('[data-action="edit"]')) {
      el.addEventListener('click', () => openEditor(entry));
      if (el.getAttribute('role') === 'button') {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openEditor(entry);
          }
        });
      }
    }
    const del = row.querySelector<HTMLElement>('[data-action="delete"]');
    del?.setAttribute('aria-label', `Eliminar ${title || noun}`);
    del?.addEventListener('click', () => void confirmRemove(entry));
    return row;
  }

  let entered = false;
  const gate = createDataGate(ctx, ul, () => skeletonRows(4));
  function render(): void {
    if (!gate.ready) return;
    const all = list();
    if (opts.toolbar) ctx.setCount(all.length);
    const q = state.query.toLowerCase().trim();
    const shown = q ? all.filter((e) => searchText(e).toLowerCase().includes(q)) : all;
    if (!shown.length) {
      ul.replaceChildren(
        h(
          'li',
          { class: 'list-none' },
          q
            ? ctx.createEmptyState('No se encontraron resultados', `No hay coincidencias para "${state.query.trim()}".`)
            : ctx.createEmptyState('Todavía no hay elementos', `Usá el botón "Nuevo" para agregar el primero (${noun}).`),
        ),
      );
      return;
    }
    const rows = shown.map(fillRow);
    ul.replaceChildren(...rows);
    if (!entered) {
      entered = true;
      stagger(rows, 'fadeUp', { signal });
    }
  }

  // --- Conexiones ---
  if (opts.toolbar) {
    const { searchInput, clearSearch, addButton } = ctx.toolbar;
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
    addButton?.addEventListener('click', () => openEditor(null), { signal });
  }
  inlineAdd?.addEventListener('click', () => openEditor(null), { signal });
  const unsubscribe = store.subscribe(render);
  gate.open(render);

  const restored = restoreEntryDraft(config.site.id, opts.scope);
  if (restored) {
    const index = typeof restored.ref.index === 'number' ? restored.ref.index : -1;
    openEditor(restored.isNew ? null : (list()[index] ?? null), { values: restored.values, isNew: restored.isNew });
  }

  return () => {
    unsubscribe();
    getActiveEditor()?.dispose();
  };
}

registerView('object_list', (ctx) => {
  const tab = ctx.tab;
  if (tab.type !== 'object_list') return;
  return mountObjectList(ctx, mountPoint(ctx.root, 'data-cms-list-mount'), tab, { scope: tab.slug, toolbar: true });
});
