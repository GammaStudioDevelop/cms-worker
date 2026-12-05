/**
 * Vista `single`: formulario de un documento único (un objeto de `data`, por `rootKey` con puntos o la raíz),
 * en una o varias secciones. Cada cambio se escribe en el documento al instante (sin botón "Aplicar") y
 * marca el borrador como modificado. Una sección puede ser `object_list`: se monta como lista.
 */
import { createDataGate, skeletonForm } from '../skeleton';
import { revealWords, stagger } from '../motion';
import type { FieldConfig, SectionConfig, SingleTab } from '../../config/types.ts';
import { registerView, type CmsViewCleanup, type CmsViewContext } from '../api';
import { h } from '../dom';
import { createFieldGroup, type FieldGroup } from '../fields';
import { ensureObject, getPath, setPath, type Dict } from '../paths';
import { clone, widgetContext } from '../viewKit';
import { mountObjectList, mountPoint } from './objectList';

/** Cambios que reemplazan el documento entero: el formulario se vuelve a armar con los datos nuevos. */
const REBUILD_REASONS = new Set(['remote', 'draft', 'session', 'reset']);
const FORM_CLASS = 'p-4 sm:p-6 rounded-2xl bg-cms-surface border border-cms-border flex flex-col gap-5';

/** Monta un formulario en `host` para el objeto de `rootKey`. Devuelve la limpieza. */
function mountForm(ctx: CmsViewContext, host: HTMLElement, rootKey: string | undefined, fields: FieldConfig[]): CmsViewCleanup {
  const { store } = ctx;
  const fieldCtx = widgetContext(ctx);
  let group: FieldGroup | null = null;
  let offChange: (() => void) | null = null;

  const current = (): Dict => {
    const v = rootKey ? getPath(store.doc.data, rootKey) : store.doc.data;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Dict) : {};
  };
  const target = (): Dict => (rootKey ? ensureObject(store.doc.data, rootKey) : store.doc.data);

  const gate = createDataGate(ctx, host, () => skeletonForm(4));
  function build(): void {
    offChange?.();
    group?.destroy();
    group = createFieldGroup(fields, current(), fieldCtx);
    const g = group;
    let defaultsApplied = false;
    offChange = g.onChange((name) => {
      const obj = target();
      // Un campo nuevo que todavía no está en los datos se guarda con su valor por defecto junto al primer cambio.
      if (!defaultsApplied) {
        defaultsApplied = true;
        for (const f of fields) {
          if (f.default !== undefined && getPath(obj, f.name) === undefined) setPath(obj, f.name, clone(f.default));
        }
      }
      const w = g.widgets.get(name);
      if (!w || !w.isVisible()) return;
      setPath(obj, name, w.getValue());
      for (const [path, value] of Object.entries(w.extra?.() ?? {})) setPath(obj, path, value);
      store.notify('edit');
    });
    host.replaceChildren(h('div', { class: FORM_CLASS, 'data-cms-form': rootKey ?? '' }, g.el));
    if (!entered) {
      entered = true;
      stagger(Array.from(g.el.children), 'fadeUp', { signal: ctx.signal });
    }
  }
  let entered = false;
  gate.open(build);
  const unsubscribe = store.subscribe((_, reason) => {
    if (gate.ready && REBUILD_REASONS.has(reason)) build();
  });
  return () => {
    unsubscribe();
    offChange?.();
    group?.destroy();
    group = null;
  };
}

function mountSection(ctx: CmsViewContext, host: HTMLElement, section: SectionConfig, scope: string): CmsViewCleanup {
  if (section.type === 'object_list' && section.rootKey) {
    return mountObjectList(
      ctx,
      mountPoint(host, 'data-cms-list-mount'),
      {
        rootKey: section.rootKey,
        itemLabel: section.itemLabel ?? 'elemento',
        displayField: section.displayField,
        secondaryTemplate: section.secondaryTemplate,
        imageField: section.imageField,
        badgeField: section.badgeField,
        newEntryPosition: section.newEntryPosition ?? 'start',
        fields: section.fields,
      },
      { scope, toolbar: false },
    );
  }
  return mountForm(ctx, mountPoint(host, 'data-cms-form-mount'), section.rootKey, section.fields);
}

registerView('single', (ctx) => {
  const tab = ctx.tab as SingleTab;
  for (const heading of ctx.root.querySelectorAll<HTMLElement>('[data-cms-heading]')) revealWords(heading, { signal: ctx.signal });
  const cleanups: CmsViewCleanup[] = [];
  if (tab.sections?.length) {
    tab.sections.forEach((section, index) => {
      const host = ctx.root.querySelector<HTMLElement>(`[data-section-body="${index}"]`);
      if (host) cleanups.push(mountSection(ctx, host, section, `${tab.slug}#${index}`));
    });
  } else {
    cleanups.push(mountForm(ctx, mountPoint(ctx.root, 'data-cms-form-mount'), tab.rootKey, tab.fields));
  }
  return () => cleanups.forEach((c) => c());
});
