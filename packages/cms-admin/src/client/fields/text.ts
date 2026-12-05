import { h } from '../dom';
import { applyFormat } from '../format';
import { INPUT_CLASS, assemble, createShell, isEmpty, markControl, requiredMessage, uid } from './common';
import { resolveSource } from './options';
import type { FieldContext, FieldInput, FieldWidget } from './types';

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** `string` (con sugerencias), `textarea` y `phone`. */
export function createTextWidget(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string> {
  const shell = createShell(field, { wide: field.type === 'textarea' });
  const isArea = field.type === 'textarea';
  const isPhone = field.type === 'phone';
  const initial = isEmpty(value) && typeof field.default === 'string' ? field.default : str(value);

  const control = (isArea
    ? h('textarea', { rows: field.rows ?? 3, class: `${INPUT_CLASS} resize-y` })
    : h('input', { type: isPhone ? 'tel' : 'text', inputmode: isPhone ? 'tel' : undefined, autocomplete: 'off', class: INPUT_CLASS })) as
    | HTMLInputElement
    | HTMLTextAreaElement;
  control.value = initial;
  if (field.placeholder) control.placeholder = field.placeholder;
  if (field.readonly) control.readOnly = true;
  if (field.required) control.setAttribute('aria-required', 'true');
  markControl(shell, control);
  control.addEventListener('input', () => shell.emit());
  shell.body.appendChild(control);

  let datalist: HTMLDataListElement | null = null;
  if (!isArea && !isPhone && field.suggestionsSource) {
    const id = uid('cms-suggest');
    datalist = h('datalist', { id });
    control.setAttribute('list', id);
    const fill = (): void => {
      datalist!.replaceChildren(...resolveSource(field.suggestionsSource, ctx).map((o) => h('option', { value: o.value })));
    };
    fill();
    control.addEventListener('focus', fill);
    shell.body.appendChild(datalist);
  }

  return assemble(field, shell, {
    getValue: () => control.value,
    setValue: (v) => {
      control.value = str(v);
    },
    validate: () => (field.required && !control.value.trim() ? requiredMessage(field) : null),
    extra: isPhone
      ? () => {
          const raw = control.value;
          const out: Record<string, unknown> = {};
          if (field.formattedName) out[field.formattedName] = applyFormat(field.format ?? 'phone-ar', raw);
          for (const path of field.syncTo ?? []) out[path] = raw;
          return out;
        }
      : undefined,
    focusEl: () => control,
  });
}
