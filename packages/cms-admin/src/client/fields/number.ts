import { h } from '../dom';
import { INPUT_CLASS, assemble, createShell, markControl, requiredMessage } from './common';
import type { FieldInput, FieldWidget } from './types';

/**
 * `number` (alias `int`, `integer`, `float`). Devuelve siempre un número: el campo vacío vale 0
 * (como el panel actual); con `required` un campo vacío no valida.
 */
export function createNumberWidget(field: FieldInput, value: unknown): FieldWidget<number> {
  const integer = field.integer === true || field.type === 'int' || field.type === 'integer';
  const shell = createShell(field);
  const num = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? (integer ? Math.round(n) : n) : null;
  };
  const fallback = num(field.default) ?? 0;

  const input = h('input', {
    type: 'number',
    inputmode: integer ? 'numeric' : 'decimal',
    step: String(field.step ?? (integer ? 1 : 0.01)),
    min: field.min !== undefined ? String(field.min) : undefined,
    max: field.max !== undefined ? String(field.max) : undefined,
    placeholder: field.placeholder,
    readonly: field.readonly,
    'aria-required': field.required ? 'true' : undefined,
    class: `${INPUT_CLASS} ${field.unit ? 'pr-12' : ''}`,
  });
  input.value = String(num(value) ?? fallback);
  markControl(shell, input);
  input.addEventListener('input', () => shell.emit());

  const row = h('div', { class: 'relative flex items-center' }, input);
  if (field.unit) row.appendChild(h('span', { class: 'absolute right-3 text-xs text-cms-muted pointer-events-none' }, field.unit));
  shell.body.appendChild(row);

  const read = (): number | null => num(input.value);
  return assemble(field, shell, {
    getValue: () => read() ?? 0,
    setValue: (v) => {
      input.value = String(num(v) ?? fallback);
    },
    validate() {
      const n = read();
      if (n === null) return field.required ? requiredMessage(field) : null;
      if (field.min !== undefined && n < field.min) return `«${field.label || field.name}» debe ser como mínimo ${field.min}.`;
      if (field.max !== undefined && n > field.max) return `«${field.label || field.name}» debe ser como máximo ${field.max}.`;
      return null;
    },
    focusEl: () => input,
  });
}
