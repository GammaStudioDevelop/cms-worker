import { h } from '../dom';
import { assemble, createShell, markControl } from './common';
import type { FieldInput, FieldWidget } from './types';

/** `boolean`: interruptor accesible (`role="switch"`). */
export function createBooleanWidget(field: FieldInput, value: unknown): FieldWidget<boolean> {
  const shell = createShell(field);
  const onLabel = field.labels?.on ?? 'Activado (Sí)';
  const offLabel = field.labels?.off ?? 'Desactivado (No)';
  let on = typeof value === 'boolean' ? value : Boolean(field.default);

  const text = h('span', { class: 'text-xs' });
  const knob = h('span', { class: 'block w-5 h-5 rounded-full bg-cms-surface shadow transform transition-transform duration-200' });
  const track = h('span', { class: 'relative w-11 h-6 rounded-full transition-colors duration-200 p-0.5 shrink-0', 'aria-hidden': 'true' }, knob);
  const button = h(
    'button',
    {
      type: 'button',
      role: 'switch',
      disabled: field.readonly,
      'aria-labelledby': shell.labelId,
      class:
        'flex items-center justify-between gap-3 p-2.5 rounded-xl bg-cms-tertiary border border-cms-border cursor-pointer text-left focus:outline-none focus:border-cms-accent disabled:opacity-60 disabled:cursor-not-allowed',
    },
    text,
    track,
  );
  markControl(shell, button);

  function paint(): void {
    button.setAttribute('aria-checked', String(on));
    text.textContent = on ? onLabel : offLabel;
    text.className = `text-xs ${on ? 'text-cms-main font-medium' : 'text-cms-muted'}`;
    track.className = `relative w-11 h-6 rounded-full transition-colors duration-200 p-0.5 shrink-0 ${on ? 'bg-cms-accent' : 'bg-cms-secondary'}`;
    knob.classList.toggle('translate-x-5', on);
  }
  paint();
  button.addEventListener('click', () => {
    on = !on;
    paint();
    shell.emit();
  });
  shell.body.appendChild(button);

  return assemble(field, shell, {
    getValue: () => on,
    setValue: (v) => {
      on = v === true;
      paint();
    },
    validate: () => null,
    focusEl: () => button,
  });
}
