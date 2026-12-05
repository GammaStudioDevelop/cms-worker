import { h } from '../dom';
import { createCustomSelect } from '../ui/select';
import type { SelectOption } from '../ui/select';
import { assemble, createShell, isEmpty, markControl, requiredMessage } from './common';
import { resolveFieldOptions } from './options';
import type { FieldContext, FieldInput, FieldWidget } from './types';

const CHIP_ON = 'bg-cms-accent text-white font-bold';
const CHIP_OFF = 'bg-cms-surface text-cms-muted hover:text-cms-main border border-cms-border';

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** `select`: lista desplegable (un valor, string) o chips (`multiple`, string[]). */
export function createSelectWidget(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string | string[]> {
  return field.multiple ? createMulti(field, value, ctx) : createSingle(field, value, ctx);
}

/** Opciones actuales; un valor guardado que ya no está en la lista se sigue mostrando (al principio). */
function withStale(options: SelectOption[], stale: readonly string[]): SelectOption[] {
  const known = new Set(options.map((o) => o.value));
  const extra = stale.filter((v) => v && !known.has(v)).map((v) => ({ value: v, label: v }));
  return [...extra, ...options];
}

function createSingle(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string> {
  const shell = createShell(field);
  let current = Array.isArray(value) ? text(value[0]) : text(value);
  const options = (): SelectOption[] => withStale(resolveFieldOptions(field, ctx), [current]);
  const select = createCustomSelect({
    options,
    value: current,
    placeholder: field.placeholder ?? 'Seleccionar...',
    searchable: options().length > 10,
    disabled: field.readonly,
    id: shell.controlId,
    labelledBy: shell.labelId,
    onChange: (v) => {
      current = v;
      shell.emit();
    },
  });
  markControl(shell, select.el, { id: false });
  if (field.required) select.el.setAttribute('aria-required', 'true');
  shell.body.appendChild(select.el);

  return assemble(field, shell, {
    getValue: () => current,
    setValue: (v) => {
      current = Array.isArray(v) ? text(v[0]) : text(v);
      select.setValue(current);
      select.refresh();
    },
    validate() {
      if (!current) return field.required ? requiredMessage(field) : null;
      if (field.validateOptions && !resolveFieldOptions(field, ctx).some((o) => o.value === current)) {
        return `«${field.label || field.name}»: «${current}» ya no está en la lista de opciones.`;
      }
      return null;
    },
    focusEl: () => select.el,
    destroy: () => select.destroy(),
  });
}

function createMulti(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string[]> {
  const shell = createShell(field, { wide: true, labelFor: false });
  const toList = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : text(v) ? [text(v)] : []);
  let selected = toList(value);
  const group = h('div', {
    role: 'group',
    'aria-labelledby': shell.labelId,
    class: 'flex flex-wrap gap-2 p-2.5 bg-cms-tertiary/70 rounded-xl border border-cms-border',
  });
  markControl(shell, group);

  function render(): void {
    const opts = withStale(resolveFieldOptions(field, ctx), selected);
    group.replaceChildren();
    if (!opts.length) group.appendChild(h('span', { class: 'text-xs text-cms-muted italic' }, field.emptyLabel ?? 'Sin opciones'));
    for (const opt of opts) {
      const isOn = selected.includes(opt.value);
      group.appendChild(
        h(
          'button',
          {
            type: 'button',
            disabled: field.readonly,
            'aria-pressed': String(isOn),
            class: `px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer disabled:cursor-not-allowed ${isOn ? CHIP_ON : CHIP_OFF}`,
            onclick: () => {
              selected = selected.includes(opt.value) ? selected.filter((v) => v !== opt.value) : [...selected, opt.value];
              render();
              shell.emit();
            },
          },
          opt.label,
        ),
      );
    }
  }
  render();
  shell.body.appendChild(group);

  return assemble(field, shell, {
    getValue: () => [...selected],
    setValue: (v) => {
      selected = toList(v);
      render();
    },
    validate() {
      if (isEmpty(selected)) return field.required ? requiredMessage(field) : null;
      if (field.validateOptions) {
        const known = new Set(resolveFieldOptions(field, ctx).map((o) => o.value));
        const bad = selected.filter((v) => !known.has(v));
        if (bad.length) return `«${field.label || field.name}»: ya no están en la lista: ${bad.join(', ')}.`;
      }
      return null;
    },
    focusEl: () => group.querySelector('button'),
  });
}
