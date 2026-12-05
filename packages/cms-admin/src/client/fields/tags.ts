import { h } from '../dom';
import { createCustomSelect } from '../ui/select';
import { BOX_CLASS, BTN_CLASS, INPUT_CLASS, assemble, createShell, isEmpty, markControl, requiredMessage, uid } from './common';
import { isTreeSource, resolveFieldOptions } from './options';
import type { FieldContext, FieldInput, FieldWidget } from './types';

const toList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []);

/**
 * `tags` (alias `string_list`): lista de textos. Con `options`/`optionsSource` muestra un desplegable
 * (con árbol si el origen es `tree:`); permite escribir otros salvo con `tree:` o `validateOptions`.
 */
export function createTagsWidget(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string[]> {
  const shell = createShell(field, { wide: true, labelFor: false });
  let tags = toList(value);
  const treeMode = isTreeSource(field.optionsSource);
  const closedList = treeMode || field.validateOptions === true;
  const has = (v: string): boolean => tags.some((t) => t.toLowerCase() === v.toLowerCase());

  const box = h('div', { role: 'group', 'aria-labelledby': shell.labelId, class: BOX_CLASS });
  markControl(shell, box);
  const chips = h('div', { class: 'flex flex-wrap gap-1.5 min-h-7 items-center', role: 'list' });
  const chipsTitle = h('span', { class: 'text-xs text-cms-muted font-medium' }, field.chipsLabel ?? 'Elementos agregados:');

  let dropdown: ReturnType<typeof createCustomSelect> | null = null;
  const hasOptions = (): boolean => resolveFieldOptions(field, ctx).length > 0;
  if (hasOptions()) {
    const selectLabelId = uid('cms-tags-label');
    dropdown = createCustomSelect({
      options: () => resolveFieldOptions(field, ctx).map((o) => ({ ...o, disabled: has(o.value), label: has(o.value) ? `${o.label} (agregada)` : o.label })),
      value: '',
      placeholder: field.placeholder ?? 'Elegí una opción para agregar...',
      searchable: treeMode || resolveFieldOptions(field, ctx).length > 10,
      tree: treeMode,
      disabled: field.readonly,
      labelledBy: selectLabelId,
      buttonClass:
        'w-full flex items-center justify-between gap-2 bg-cms-surface border border-cms-border rounded-lg px-3 py-2 text-xs text-cms-main text-left hover:border-cms-accent/40 focus:outline-none focus:border-cms-accent aria-invalid:border-red-500 transition-colors cursor-pointer disabled:opacity-60',
      onChange: (v) => {
        if (v && !has(v)) {
          tags.push(v);
          render();
          shell.emit();
        }
        dropdown?.setValue('');
      },
    });
    box.appendChild(
      h(
        'div',
        { class: 'flex flex-col gap-1' },
        h('span', { id: selectLabelId, class: 'text-xs font-semibold text-cms-muted' }, field.selectLabel ?? 'Opciones disponibles:'),
        dropdown.el,
      ),
    );
  }

  box.appendChild(h('div', { class: 'flex flex-col gap-1 pt-1 border-t border-cms-border/60' }, chipsTitle, chips));

  let input: HTMLInputElement | null = null;
  if (!closedList && !field.readonly) {
    input = h('input', {
      type: 'text',
      autocomplete: 'off',
      'aria-label': `Agregar a ${field.label || field.name}`,
      placeholder: dropdown ? 'O escribí otro...' : 'Escribí y presioná Enter...',
      class: `${INPUT_CLASS} flex-1 bg-cms-surface rounded-lg px-2.5 py-1.5`,
    });
    const add = (): void => {
      const v = input!.value.trim();
      if (v && !has(v)) {
        tags.push(v);
        input!.value = '';
        render();
        shell.emit();
      } else if (v) input!.value = '';
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    box.appendChild(
      h('div', { class: 'flex items-center gap-2 pt-1 border-t border-cms-border/40' }, input, h('button', { type: 'button', class: BTN_CLASS, onclick: add }, '+ Agregar')),
    );
  }

  function render(): void {
    dropdown?.refresh();
    chips.replaceChildren();
    if (!tags.length) {
      chips.appendChild(h('span', { class: 'text-xs text-cms-muted italic' }, field.emptyLabel ?? 'Sin elementos'));
      return;
    }
    tags.forEach((tag, i) => {
      chips.appendChild(
        h(
          'span',
          { role: 'listitem', class: 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cms-surface text-cms-main text-xs font-medium border border-cms-accent/30 shadow-sm' },
          h('span', { class: 'text-cms-accent font-semibold' }, tag),
          field.readonly
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  class: 'text-cms-muted hover:text-red-600 font-bold ml-0.5 cursor-pointer',
                  title: 'Quitar',
                  'aria-label': `Quitar ${tag}`,
                  onclick: () => {
                    tags.splice(i, 1);
                    render();
                    shell.emit();
                  },
                },
                '✕',
              ),
        ),
      );
    });
  }
  render();
  shell.body.appendChild(box);

  return assemble(field, shell, {
    getValue: () => [...tags],
    setValue: (v) => {
      tags = toList(v);
      render();
    },
    validate() {
      if (isEmpty(tags)) return field.required ? requiredMessage(field) : null;
      if (field.min !== undefined && tags.length < field.min) return `«${field.label || field.name}»: elegí al menos ${field.min}.`;
      if (field.max !== undefined && tags.length > field.max) return `«${field.label || field.name}»: máximo ${field.max}.`;
      if (field.validateOptions) {
        const known = new Set(resolveFieldOptions(field, ctx).map((o) => o.value.toLowerCase()));
        const bad = tags.filter((t) => !known.has(t.toLowerCase()));
        if (bad.length) return `«${field.label || field.name}»: ya no están en la lista: ${bad.join(', ')}.`;
      }
      return null;
    },
    focusEl: () => input ?? dropdown?.el ?? null,
    destroy: () => dropdown?.destroy(),
  });
}
