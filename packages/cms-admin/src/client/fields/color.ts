import { h } from '../dom';
import { INPUT_CLASS, assemble, createShell, markControl, requiredMessage } from './common';
import type { FieldInput, FieldWidget } from './types';

const HEX = /^#[0-9a-fA-F]{6}$/;

/** `color`: selector nativo + código hex (`#rrggbb`, en minúsculas). */
export function createColorWidget(field: FieldInput, value: unknown): FieldWidget<string> {
  const shell = createShell(field);
  const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const start = clean(value) || clean(field.default);

  const picker = h('input', {
    type: 'color',
    disabled: field.readonly,
    'aria-label': `Selector de color: ${field.label || field.name}`,
    class: 'w-11 h-9 rounded-lg border border-cms-border bg-cms-surface cursor-pointer p-0.5 shrink-0',
  });
  picker.value = HEX.test(start) ? start.toLowerCase() : '#000000';
  const text = h('input', {
    type: 'text',
    maxlength: 7,
    spellcheck: 'false',
    autocomplete: 'off',
    readonly: field.readonly,
    placeholder: field.placeholder ?? '#e31e24',
    class: `${INPUT_CLASS} flex-1 font-mono`,
  });
  text.value = start;
  markControl(shell, text);

  picker.addEventListener('input', () => {
    text.value = picker.value;
    shell.emit();
  });
  text.addEventListener('input', () => {
    const v = text.value.trim();
    if (HEX.test(v)) picker.value = v.toLowerCase();
    shell.emit();
  });
  shell.body.appendChild(h('div', { class: 'flex items-center gap-2' }, picker, text));

  const read = (): string => {
    const v = text.value.trim();
    return HEX.test(v) ? v.toLowerCase() : v;
  };
  return assemble(field, shell, {
    getValue: read,
    setValue: (v) => {
      const s = clean(v);
      text.value = s;
      if (HEX.test(s)) picker.value = s.toLowerCase();
    },
    validate() {
      const v = read();
      if (!v) return field.required ? requiredMessage(field) : null;
      return HEX.test(v) ? null : `«${field.label || field.name}» debe ser un color hexadecimal (#rrggbb).`;
    },
    focusEl: () => text,
  });
}
