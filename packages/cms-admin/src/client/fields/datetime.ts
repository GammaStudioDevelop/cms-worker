import { h } from '../dom';
import { getFormatConfig, todayISO } from '../format';
import { createDatePicker, formatDisplayDate } from '../ui/datePicker';
import { INPUT_CLASS, assemble, createShell, isEmpty, markControl, requiredMessage } from './common';
import type { FieldContext, FieldInput, FieldWidget } from './types';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

/** 'YYYY-MM-DD' de un valor guardado (día simple o ISO con hora, en la zona del sitio); '' si no es fecha. */
export function toDateInput(value: unknown, timeZone: string = getFormatConfig().timeZone): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  const v = value.trim();
  if (DAY.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : todayISO(timeZone, d);
}

/** `date`. Si no se toca conserva el valor original (ISO exacto); al cambiarlo guarda "YYYY-MM-DD". */
export function createDateWidget(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string> {
  const shell = createShell(field);
  const tz = ctx.timeZone ?? getFormatConfig().timeZone;
  let original: unknown = value;
  let initial = toDateInput(value, tz);
  if (!initial && isEmpty(value) && field.default === 'today') initial = todayISO(tz);
  else if (!initial && typeof field.default === 'string') initial = toDateInput(field.default, tz);
  let touched = false;

  const min = field.minDays !== undefined ? todayISO(tz, new Date(Date.now() + field.minDays * 86_400_000)) : undefined;
  const label = field.label || field.name;
  const issueMessage = (kind: 'format' | 'range'): string =>
    kind === 'format'
      ? `«${label}»: ingresá una fecha válida (DD/MM/AAAA).`
      : min
        ? `«${label}»: la fecha mínima es ${formatDisplayDate(min)}.`
        : `«${label}»: la fecha está fuera del rango permitido.`;
  const picker = createDatePicker({
    id: shell.controlId,
    value: initial,
    min,
    required: field.required,
    readonly: field.readonly,
    today: () => todayISO(tz),
    dialogLabel: `Elegir ${label.toLowerCase()}`,
    inputClass: INPUT_CLASS,
    onChange: () => {
      touched = true;
      shell.emit();
    },
    onIssue: (kind) => shell.setError(kind ? issueMessage(kind) : null),
  });
  markControl(shell, picker.input, { id: false });
  if (field.required) picker.input.setAttribute('aria-required', 'true');
  shell.body.appendChild(picker.el);

  const read = (): string => {
    const v = picker.getValue();
    return !touched && typeof original === 'string' && original && toDateInput(original, tz) === v ? original : v;
  };
  return assemble(field, shell, {
    getValue: read,
    setValue: (v) => {
      original = v;
      touched = false;
      picker.setValue(toDateInput(v, tz));
    },
    validate() {
      const bad = picker.issue();
      if (bad) return issueMessage(bad);
      const v = picker.getValue();
      if (!v) return field.required ? requiredMessage(field) : null;
      if (touched && min && v < min) return `«${field.label || field.name}»: la fecha mínima es ${formatDisplayDate(min)}.`;
      return null;
    },
    focusEl: () => picker.input,
    destroy: () => picker.destroy(),
  });
}

/** `time` ("HH:MM"). */
export function createTimeWidget(field: FieldInput, value: unknown): FieldWidget<string> {
  const shell = createShell(field);
  const clean = (v: unknown): string => (typeof v === 'string' && TIME.test(v) ? v : '');
  const input = h('input', { type: 'time', readonly: field.readonly, 'aria-required': field.required ? 'true' : undefined, class: INPUT_CLASS });
  input.value = clean(value) || clean(field.default);
  markControl(shell, input);
  input.addEventListener('input', () => shell.emit());
  shell.body.appendChild(input);
  return assemble(field, shell, {
    getValue: () => input.value,
    setValue: (v) => {
      input.value = clean(v);
    },
    validate: () => (field.required && !input.value ? requiredMessage(field) : null),
    focusEl: () => input,
  });
}
