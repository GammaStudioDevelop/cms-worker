/**
 * Editor lateral de una entrada (colección u objeto de una lista): formulario de widgets, "Aplicar cambios",
 * "Eliminar" con confirmación y aviso al cerrar con cambios. El marcado lo dibuja `CmsEntryEditorModal.astro`.
 *
 * - "Aplicar" valida, entrega una copia mezclada a `onApply` UNA sola vez (un doble clic no duplica) y cierra.
 * - Escribe el borrador del editor abierto en `cms:<site>:entry` para retomarlo si se cambia de página.
 */
import type { FieldConfig } from '../config/types.ts';
import type { EditorPrice } from './collections';
import { h } from './dom';
import { readEntry, writeEntry } from './draft';
import { createFieldGroup, type FieldContext, type FieldGroup } from './fields';
import type { Dict } from './paths';
import { cmsConfirm } from './ui/confirm';
import { showToast } from './ui/toast';
import { clone, mergeDeep } from './viewKit';

const MODAL_ID = 'cms-entry-editor';
const CLOSE_MS = 300;

export interface EntryDraftRef {
  /** Pestaña (o `slug#sección`) a la que pertenece el borrador. */
  scope: string;
  siteId: string;
  /** Con qué se vuelve a ubicar la entrada: `{ id }` o `{ index }`. */
  ref: Record<string, unknown>;
}

export interface EntryEditorOptions {
  fields: FieldConfig[];
  /** Valores con los que se abre el formulario. */
  values: Dict;
  /** Referencia para el aviso de cambios sin aplicar (por defecto, `values`). */
  baseline?: Dict;
  isNew: boolean;
  /** "producto", "turno": va en el título ("Editar producto"). */
  noun: string;
  /** Título de la entrada para el encabezado (vacío = solo el sustantivo). */
  titleOf?: (values: Dict) => string;
  /** Precio que se muestra junto al título y se actualiza al editar (null = no mostrar). */
  priceOf?: (values: Dict) => EditorPrice | null;
  fieldContext?: FieldContext;
  /** Id de la entrada (filtro "Solo este producto" de la biblioteca de imágenes). */
  itemId?: string;
  deletable: boolean;
  deleteMessage?: string;
  onApply: (values: Dict) => void;
  onDelete?: () => void | Promise<void>;
  /** Si se pasa, el estado del editor se guarda como borrador. */
  draft?: EntryDraftRef;
}

export interface EntryEditor {
  readonly group: FieldGroup;
  readonly isOpen: boolean;
  /** Valida y aplica. false si hay campos inválidos o si ya se estaba aplicando. */
  apply(): boolean;
  /** Cierra; pide confirmación si hay cambios (salvo `force`). true = se cerró. */
  close(opts?: { force?: boolean }): Promise<boolean>;
  /** Saca el editor sin tocar el borrador (al dejar la página). */
  dispose(): void;
}

interface Active {
  editor: EntryEditor;
  itemId: string;
}
let active: Active | null = null;

/** Id de la entrada abierta en el editor (para la biblioteca de imágenes). */
export function getEditingItemId(): string {
  return active?.itemId ?? '';
}

export function getActiveEditor(): EntryEditor | null {
  return active?.editor ?? null;
}

// --- Borrador del editor abierto ------------------------------------------------------------------

export interface RestoredEntry {
  isNew: boolean;
  ref: Record<string, unknown>;
  values: Dict;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Editor que había abierto antes de cambiar de página, si era de `scope`. El borrador del panel viejo
 * (`{ legacy: true }`) no se puede retomar: se descarta con un aviso.
 */
export function restoreEntryDraft(siteId: string, scope: string, storage?: Storage | null): RestoredEntry | null {
  const raw = readEntry(siteId, storage);
  if (!isRecord(raw)) return null;
  if (raw.legacy === true) {
    writeEntry(siteId, null, storage);
    showToast('Había un elemento abierto en el editor de la versión anterior del panel. No se pudo recuperar y se descartó.', 'warning', 6000);
    return null;
  }
  if (raw.v !== 1 || raw.scope !== scope || !isRecord(raw.values)) return null;
  return { isNew: raw.isNew === true, ref: isRecord(raw.ref) ? raw.ref : {}, values: raw.values };
}

// --- Editor ---------------------------------------------------------------------------------------

function slotOf(root: HTMLElement, name: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(`[data-slot="${name}"]`);
  if (!el) throw new Error(`cms-admin: al editor le falta [data-slot="${name}"]`);
  return el;
}

/** Abre el editor. Si ya había uno abierto, lo reemplaza. null si el componente `CmsEntryEditorModal` no está en la página. */
export function openEntryEditor(opts: EntryEditorOptions, doc: Document = document): EntryEditor | null {
  const modal = doc.getElementById(MODAL_ID);
  if (!modal) {
    console.error('cms-admin: falta CmsEntryEditorModal en la página');
    return null;
  }
  active?.editor.dispose();

  const panel = modal.firstElementChild as HTMLElement;
  const titleEl = slotOf(modal, 'title');
  const priceEl = modal.querySelector<HTMLElement>('[data-slot="price"]');
  const fieldsEl = slotOf(modal, 'fields');
  const deleteBtn = slotOf(modal, 'delete');
  const cancelBtn = slotOf(modal, 'cancel');
  const closeBtn = slotOf(modal, 'close');
  const applyBtn = slotOf(modal, 'apply');

  const formFields = opts.fields.filter((f) => f.name !== 'id');
  const group = createFieldGroup(formFields, opts.values, opts.fieldContext ?? {});
  const snapshot = (v: unknown) => JSON.stringify(v);
  const initial = snapshot(group.getValues({ includeHidden: true }));
  const baselineSnap = opts.baseline ? snapshot(createFieldGroupValues(formFields, opts.baseline, opts.fieldContext)) : initial;

  const merged = (): Dict => mergeDeep(clone(opts.values), group.getValues());
  const isDirty = () => snapshot(group.getValues({ includeHidden: true })) !== baselineSnap;

  const heading = () => {
    const title = (opts.titleOf?.(merged()) ?? '').trim();
    return `${opts.isNew ? 'Nuevo' : 'Editar'}: ${title || opts.noun}`;
  };
  const paintPrice = () => {
    if (!priceEl) return;
    const p = opts.priceOf?.(merged()) ?? null;
    if (!p) {
      priceEl.replaceChildren();
      priceEl.hidden = true;
      priceEl.classList.replace('flex', 'hidden');
      return;
    }
    priceEl.replaceChildren(
      ...(p.discount
        ? [
            h('span', { class: 'text-xs text-cms-muted line-through' }, p.discount.original),
            h('span', { class: 'font-bold' }, p.discount.final),
            h('span', { class: 'px-2 py-0.5 rounded-lg bg-rose-600 text-white text-xs font-bold' }, `-${p.discount.percent}%`),
          ]
        : [h('span', { class: 'font-bold' }, p.price)]),
    );
    priceEl.setAttribute('aria-label', p.discount ? p.discount.label : `Precio: ${p.price}`);
    priceEl.hidden = false;
    priceEl.classList.replace('hidden', 'flex');
  };
  const paintTitle = () => {
    titleEl.textContent = heading();
    paintPrice();
  };
  paintTitle();

  fieldsEl.replaceChildren(group.el);
  deleteBtn.hidden = opts.isNew || !opts.deletable;

  let open = true;
  let busy = false;
  let draftTimer: ReturnType<typeof setTimeout> | null = null;

  const writeDraft = () => {
    draftTimer = null;
    if (!opts.draft || !open) return;
    writeEntry(opts.draft.siteId, { v: 1, scope: opts.draft.scope, isNew: opts.isNew, ref: opts.draft.ref, values: merged() });
  };
  const offChange = group.onChange(() => {
    paintTitle();
    if (!opts.draft) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(writeDraft, 300);
  });

  const hide = (clearDraft: boolean) => {
    if (!open) return;
    if (draftTimer && !clearDraft) writeDraft();
    open = false;
    if (draftTimer) clearTimeout(draftTimer);
    offChange();
    if (clearDraft && opts.draft) writeEntry(opts.draft.siteId, null);
    doc.removeEventListener('keydown', onKey, true);
    modal.dataset.state = 'closed';
    modal.classList.add('opacity-0');
    panel.classList.add('translate-x-full');
    setTimeout(() => {
      group.destroy();
      // Si mientras tanto se abrió otro editor, el modal sigue abierto: no se lo toca.
      if (modal.dataset.state === 'closed') {
        modal.classList.replace('flex', 'hidden');
        fieldsEl.replaceChildren();
      }
    }, CLOSE_MS);
    if (active?.editor === editor) active = null;
    for (const [el, fn] of listeners) el.removeEventListener('click', fn);
    modal.removeEventListener('mousedown', onBackdrop);
  };

  const editor: EntryEditor = {
    group,
    get isOpen() {
      return open;
    },
    apply() {
      if (!open || busy) return false;
      const errors = group.validate();
      if (errors.length) {
        showToast(errors[0]!.message, 'error', 4500);
        group.widgets.get(errors[0]!.name)?.focus();
        return false;
      }
      busy = true;
      try {
        opts.onApply(merged());
      } catch (err) {
        busy = false;
        console.error('cms-admin: falló "Aplicar cambios"', err);
        showToast('No se pudieron aplicar los cambios.', 'error');
        return false;
      }
      hide(true);
      return true;
    },
    async close({ force = false } = {}) {
      if (!open || busy) return false;
      if (!force && isDirty()) {
        busy = true;
        const ok = await cmsConfirm({
          title: 'Descartar cambios',
          message: 'Hay cambios sin aplicar en este formulario. Si cerrás, se pierden.',
          confirmLabel: 'Descartar',
          destructive: true,
        });
        busy = false;
        if (!ok || !open) return false;
      }
      hide(true);
      return true;
    },
    dispose() {
      hide(false);
    },
  };

  async function remove() {
    if (!open || busy || opts.isNew || !opts.onDelete) return;
    busy = true;
    const ok = await cmsConfirm({
      title: 'Eliminar',
      message: opts.deleteMessage ?? `¿Eliminar este ${opts.noun}? Se quita al guardar los cambios.`,
      confirmLabel: 'Eliminar',
      destructive: true,
    });
    if (!ok || !open) {
      busy = false;
      return;
    }
    try {
      await opts.onDelete();
    } catch (err) {
      busy = false;
      console.error('cms-admin: falló "Eliminar"', err);
      showToast('No se pudo eliminar.', 'error');
      return;
    }
    hide(true);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Un diálogo, la biblioteca de imágenes o una lista desplegable abierta se cierran primero.
    if (doc.querySelector('[data-cms-dialog],[data-cms-image-picker],[role="listbox"]')) return;
    e.preventDefault();
    void editor.close();
  }

  const listeners: [HTMLElement, () => void][] = [
    [applyBtn, () => void editor.apply()],
    [cancelBtn, () => void editor.close()],
    [closeBtn, () => void editor.close()],
    [deleteBtn, () => void remove()],
  ];
  for (const [el, fn] of listeners) el.addEventListener('click', fn);
  doc.addEventListener('keydown', onKey, true);
  const onBackdrop = (e: Event) => {
    if (e.target === modal) void editor.close();
  };
  modal.addEventListener('mousedown', onBackdrop);

  active = { editor, itemId: opts.itemId ?? '' };
  modal.dataset.state = 'open';
  modal.classList.replace('hidden', 'flex');
  requestAnimationFrame(() => {
    if (!open) return;
    modal.classList.remove('opacity-0');
    panel.classList.remove('translate-x-full');
  });
  const first = formFields.length ? group.widgets.get(formFields[0]!.name) : null;
  if (opts.isNew) first?.focus();
  if (opts.draft && opts.isNew) writeDraft();
  return editor;
}

/** Valores que produciría el formulario para `values` (para el aviso de cambios en un borrador retomado). */
function createFieldGroupValues(fields: FieldConfig[], values: Dict, ctx?: FieldContext): Dict {
  const g = createFieldGroup(fields, values, ctx ?? {});
  try {
    return g.getValues({ includeHidden: true });
  } finally {
    g.destroy();
  }
}

