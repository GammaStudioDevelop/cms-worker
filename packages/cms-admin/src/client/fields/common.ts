import { h } from '../dom';
import type { FieldInput, FieldWidget } from './types';

let seq = 0;
export const uid = (prefix: string): string => `${prefix}-${++seq}`;

export const INPUT_CLASS =
  'w-full bg-cms-tertiary/70 border border-cms-border rounded-xl px-3 py-2 text-xs text-cms-main placeholder:text-cms-muted focus:outline-none focus:border-cms-accent aria-invalid:border-red-500 read-only:opacity-60 read-only:cursor-not-allowed disabled:opacity-60 disabled:cursor-not-allowed';
export const BOX_CLASS = 'flex flex-col gap-2.5 p-3 bg-cms-tertiary/70 rounded-xl border border-cms-border';
export const BTN_CLASS =
  'px-3 py-1.5 bg-cms-accent text-white text-xs font-bold rounded-lg hover:brightness-110 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
export const BTN_GHOST_CLASS =
  'px-3 py-1.5 bg-cms-surface text-cms-main text-xs font-semibold rounded-lg border border-cms-border hover:border-cms-accent/40 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';
export const WIDE_TYPES = new Set(['textarea', 'tags', 'image', 'image_list', 'variants']);

export function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

export function labelOf(field: FieldInput): string {
  return field.label || field.name;
}

export const requiredMessage = (field: FieldInput): string => `«${labelOf(field)}» es obligatorio.`;

export interface Shell {
  el: HTMLElement;
  /** Contenedor donde va el control. */
  body: HTMLElement;
  controlId: string;
  labelId: string;
  errorId: string;
  hintId: string | null;
  setError(message: string | null): void;
  emit(): void;
  listeners: Set<() => void>;
}

/** Contenedor común: etiqueta asociada, ayuda y mensaje de error. */
export function createShell(field: FieldInput, opts: { wide?: boolean; labelFor?: boolean } = {}): Shell {
  const controlId = uid('cms-field');
  const labelId = `${controlId}-label`;
  const errorId = `${controlId}-error`;
  const hintId = field.hint ? `${controlId}-hint` : null;
  const listeners = new Set<() => void>();
  const labelChildren = [labelOf(field), field.required ? h('span', { class: 'text-red-600', 'aria-hidden': 'true' }, ' *') : null];
  const labelEl =
    opts.labelFor === false
      ? h('span', { id: labelId, class: 'text-xs font-semibold text-cms-accent' }, ...labelChildren)
      : h('label', { id: labelId, for: controlId, class: 'text-xs font-semibold text-cms-accent' }, ...labelChildren);
  const body = h('div', { class: 'flex flex-col gap-1.5' });
  const error = h('p', { id: errorId, role: 'alert', class: 'text-xs text-red-600 hidden' });
  const el = h(
    'div',
    {
      class: `flex flex-col gap-1.5 ${opts.wide ? 'col-span-full' : ''}`,
      dataset: { field: field.name, fieldType: field.type },
    },
    labelEl,
    body,
    field.hint ? h('p', { id: hintId, class: 'text-xs text-cms-muted' }, field.hint) : null,
    error,
  );
  return {
    el,
    body,
    controlId,
    labelId,
    errorId,
    hintId,
    listeners,
    setError(message) {
      error.textContent = message ?? '';
      error.classList.toggle('hidden', !message);
      el.querySelectorAll('[data-control]').forEach((c) => {
        if (message) c.setAttribute('aria-invalid', 'true');
        else c.removeAttribute('aria-invalid');
      });
    },
    emit() {
      this.setError(null);
      for (const cb of [...listeners]) cb();
    },
  };
}

/** Marca un elemento como control principal (recibe `aria-invalid`, `aria-describedby`). */
export function markControl(shell: Shell, control: HTMLElement, opts: { id?: boolean } = {}): void {
  control.dataset.control = '';
  if (opts.id !== false) control.id = shell.controlId;
  const described = [shell.hintId, shell.errorId].filter(Boolean).join(' ');
  control.setAttribute('aria-describedby', described);
}

export interface WidgetImpl<V> {
  getValue(): V;
  setValue(value: unknown): void;
  validate(): string | null;
  extra?(): Record<string, unknown>;
  focusEl?: () => HTMLElement | null;
  destroy?: () => void;
}

/** Completa la interfaz común (`onChange`, visibilidad, foco, error en `validate`). */
export function assemble<V>(field: FieldInput, shell: Shell, impl: WidgetImpl<V>): FieldWidget<V> {
  let visible = true;
  return {
    field,
    el: shell.el,
    getValue: () => impl.getValue(),
    setValue(value) {
      impl.setValue(value);
      shell.setError(null);
    },
    validate() {
      const message = impl.validate();
      shell.setError(message);
      return message;
    },
    extra: impl.extra ? () => impl.extra!() : undefined,
    onChange(cb) {
      shell.listeners.add(cb);
      return () => shell.listeners.delete(cb);
    },
    setVisible(v) {
      visible = v;
      shell.el.classList.toggle('hidden', !v);
      if (v) shell.el.removeAttribute('hidden');
      else shell.el.setAttribute('hidden', '');
    },
    isVisible: () => visible,
    focus() {
      impl.focusEl?.()?.focus();
    },
    destroy() {
      impl.destroy?.();
      shell.listeners.clear();
    },
  };
}
