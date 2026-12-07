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

  // Texto con teclado numérico (no `type="number"`): las flechitas nativas cambian en cada navegador y no se pueden
  // ocultar sin CSS propio. Las flechas de abajo (y ↑/↓ del teclado) suben y bajan de a `step`.
  const step = Number(field.step ?? (integer ? 1 : 0.01)) || 1;
  const decimals = (String(step).split('.')[1] ?? '').length;
  const input = h('input', {
    type: 'text',
    inputmode: integer ? 'numeric' : 'decimal',
    autocomplete: 'off',
    placeholder: field.placeholder,
    readonly: field.readonly,
    'aria-required': field.required ? 'true' : undefined,
    class: `${INPUT_CLASS} ${field.unit ? 'pr-20' : 'pr-12'}`,
  });
  input.value = String(num(value) ?? fallback);
  markControl(shell, input);
  input.addEventListener('input', () => shell.emit());

  const stepBy = (dir: 1 | -1) => {
    if (field.readonly) return;
    let next = (num(input.value) ?? fallback) + dir * step;
    if (field.min !== undefined) next = Math.max(field.min, next);
    if (field.max !== undefined) next = Math.min(field.max, next);
    input.value = String(Number(next.toFixed(decimals)));
    shell.emit();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    stepBy(e.key === 'ArrowUp' ? 1 : -1);
  });

  const arrow = (dir: 1 | -1) => {
    const btn = h(
      'button',
      {
        type: 'button',
        tabindex: '-1',
        'aria-label': dir === 1 ? 'Subir' : 'Bajar',
        dataset: { step: dir === 1 ? 'up' : 'down' },
        class: 'flex-1 flex items-center justify-center px-2.5 text-cms-muted hover:text-cms-main hover:bg-cms-accent/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
      },
      chevron(dir === 1 ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'),
    ) as HTMLButtonElement;
    btn.disabled = field.readonly === true;
    btn.addEventListener('click', () => stepBy(dir));
    return btn;
  };
  const stepper = h('div', { class: 'absolute inset-y-px right-px flex flex-col border-l border-cms-border rounded-r-xl overflow-hidden' }, arrow(1), arrow(-1));

  const row = h('div', { class: 'relative flex items-center' }, input, stepper);
  if (field.unit) row.appendChild(h('span', { class: 'absolute right-12 text-xs text-cms-muted pointer-events-none' }, field.unit));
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

const SVG_NS = 'http://www.w3.org/2000/svg';

function chevron(d: string): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'w-3 h-3');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  svg.appendChild(p);
  return svg;
}
