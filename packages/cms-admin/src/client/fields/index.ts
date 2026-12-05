/**
 * Registro tipo → widget y grupo de campos con `showWhen`.
 * `createFieldWidget(field, value, ctx)` acepta los alias (`int`, `integer`, `float`, `string_list`, `talles`).
 */
import { FIELD_TYPE_ALIASES } from '../../config/vocab';
import { h } from '../dom';
import { getPath, setPath } from '../paths';
import { WIDE_TYPES, isEmpty } from './common';
import { matchesShowWhen } from './conditions';
import { createBooleanWidget } from './boolean';
import { createColorWidget } from './color';
import { createDateWidget, createTimeWidget } from './datetime';
import { createImageListWidget, createImageWidget } from './image';
import { createNumberWidget } from './number';
import { createSelectWidget } from './select';
import { createTagsWidget } from './tags';
import { createTextWidget } from './text';
import type { FieldContext, FieldInput, FieldWidget, WidgetFactory, WidgetOptions } from './types';
import { createVariantsWidget } from './variants';

export type { FieldContext, FieldInput, FieldWidget, ImagePick, ImageRequest, TreeNode, WidgetFactory, WidgetOptions } from './types';
export { matchesShowWhen } from './conditions';
export { normalizeOptions, resolveFieldOptions, resolveSource } from './options';
export { normalizeVariants } from './variants';
export type { Variant } from './variants';

const registry = new Map<string, WidgetFactory>([
  ['string', createTextWidget],
  ['textarea', createTextWidget],
  ['phone', createTextWidget],
  ['number', createNumberWidget],
  ['boolean', createBooleanWidget],
  ['date', createDateWidget],
  ['time', createTimeWidget],
  ['select', createSelectWidget as WidgetFactory],
  ['tags', createTagsWidget],
  ['color', createColorWidget],
  ['image', createImageWidget],
  ['image_list', createImageListWidget],
  ['variants', createVariantsWidget],
]);

/** Registra (o reemplaza) el widget de un tipo, p. ej. para un tipo propio de una extensión. */
export function registerFieldWidget(type: string, factory: WidgetFactory): void {
  registry.set(type, factory);
}

/** Tipo canónico: resuelve alias (`int` → `number`, `string_list` → `tags`, `talles` → `variants`). */
export function resolveFieldType(type: string): string {
  return (FIELD_TYPE_ALIASES as Record<string, string>)[type] ?? type;
}

/** Crea el widget del campo. Un tipo desconocido se trata como texto. */
export function createFieldWidget(field: FieldInput, value: unknown, ctx: FieldContext = {}, opts: WidgetOptions = {}): FieldWidget {
  const canonical = resolveFieldType(field.type);
  const f: FieldInput = { ...field };
  if ((field.type === 'int' || field.type === 'integer') && f.integer === undefined) f.integer = true;
  const factory = registry.get(canonical) ?? registry.get('string')!;
  return factory(f, value, ctx, opts);
}

export interface FieldGroup {
  el: HTMLElement;
  widgets: ReadonlyMap<string, FieldWidget>;
  /**
   * Valores de los campos visibles (rutas con puntos → objeto anidado), incluidos los extra
   * (`formattedName`, `syncTo`, `avifName`). Los campos ocultos por `showWhen` no se incluyen
   * (no se pisa lo que ya tenían los datos), salvo con `includeHidden`.
   */
  getValues(opts?: { includeHidden?: boolean }): Record<string, unknown>;
  setValues(values: unknown): void;
  /** Valida solo los campos visibles. */
  validate(): { name: string; label: string; message: string }[];
  onChange(cb: (name: string) => void): () => void;
  destroy(): void;
}

/** Formulario de campos: crea cada widget con su valor, aplica `showWhen` y reevalúa al cambiar. */
export function createFieldGroup(fields: readonly FieldInput[], values: unknown, ctx: FieldContext = {}): FieldGroup {
  const grid = h('div', { class: 'grid grid-cols-1 sm:grid-cols-2 gap-4' });
  const widgets = new Map<string, FieldWidget>();
  const listeners = new Set<(name: string) => void>();
  const unsubs: (() => void)[] = [];

  /** Datos actuales: los iniciales con encima lo que muestran los widgets. */
  const current = (): Record<string, unknown> => {
    const out: Record<string, unknown> = JSON.parse(JSON.stringify(values ?? {}));
    for (const [name, w] of widgets) setPath(out, name, w.getValue());
    return out;
  };

  for (const field of fields) {
    let initial = getPath(values, field.name);
    if (isEmpty(initial) && field.fallbackName) initial = getPath(values, field.fallbackName, initial);
    const avif = field.avifName ? getPath(values, field.avifName) : undefined;
    const widget = createFieldWidget(field, initial, ctx, { avifValue: typeof avif === 'string' ? avif : undefined });
    widgets.set(field.name, widget);
    grid.appendChild(widget.el);
    unsubs.push(
      widget.onChange(() => {
        applyVisibility();
        for (const cb of [...listeners]) cb(field.name);
      }),
    );
  }

  function applyVisibility(): void {
    const data = current();
    for (const [name, w] of widgets) {
      const f = fields.find((x) => x.name === name)!;
      const show = matchesShowWhen(f.showWhen, data);
      if (show !== w.isVisible()) w.setVisible(show);
    }
  }
  applyVisibility();

  return {
    el: grid,
    widgets,
    getValues({ includeHidden = false } = {}) {
      const out: Record<string, unknown> = {};
      for (const [name, w] of widgets) {
        if (!includeHidden && !w.isVisible()) continue;
        setPath(out, name, w.getValue());
        for (const [path, v] of Object.entries(w.extra?.() ?? {})) setPath(out, path, v);
      }
      return out;
    },
    setValues(next) {
      for (const field of fields) widgets.get(field.name)?.setValue(getPath(next, field.name));
      applyVisibility();
    },
    validate() {
      const errors: { name: string; label: string; message: string }[] = [];
      for (const [name, w] of widgets) {
        if (!w.isVisible()) continue;
        const message = w.validate();
        if (message) errors.push({ name, label: w.field.label || name, message });
      }
      return errors;
    },
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    destroy() {
      unsubs.forEach((u) => u());
      listeners.clear();
      widgets.forEach((w) => w.destroy());
      widgets.clear();
    },
  };
}

export { WIDE_TYPES };
