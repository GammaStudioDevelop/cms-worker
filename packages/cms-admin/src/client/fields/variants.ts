import { DEFAULT_VARIANTS } from '../../config/vocab';
import { h } from '../dom';
import { BOX_CLASS, BTN_CLASS, INPUT_CLASS, assemble, createShell, markControl, requiredMessage } from './common';
import type { FieldInput, FieldWidget } from './types';

export interface Variant {
  name: string;
  stock: boolean;
}

/** Acepta `[{name, stock}]`, textos sueltos, `{talle|size}` o un texto "S, M, L". Sin nada usa `defaults`. */
export function normalizeVariants(raw: unknown, defaults: readonly string[]): Variant[] {
  const fallback = (): Variant[] => defaults.map((name) => ({ name, stock: true }));
  let list: Variant[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        if (item.trim()) list.push({ name: item.trim(), stock: true });
      } else if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        const name = String(o.name ?? o.talle ?? o.size ?? '').trim();
        if (name) list.push({ name, stock: typeof o.stock === 'boolean' ? o.stock : true });
      }
    }
  } else if (typeof raw === 'string') {
    list = raw
      .split(/[,;\-·/|]/)
      .map((s) => ({ name: s.trim(), stock: true }))
      .filter((t) => t.name);
  }
  return list.length ? list : fallback();
}

/** `variants` (alias `talles`): lista de `{name, stock}` con alta, baja y stock sí/no. */
export function createVariantsWidget(field: FieldInput, value: unknown): FieldWidget<Variant[]> {
  const defaults = field.defaultVariants?.length ? field.defaultVariants : DEFAULT_VARIANTS;
  const shell = createShell(field, { wide: true, labelFor: false });
  let items = normalizeVariants(value, defaults);

  const box = h('div', { role: 'group', 'aria-labelledby': shell.labelId, class: BOX_CLASS });
  markControl(shell, box);
  const list = h('ul', { class: 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2' });
  const input = h('input', {
    type: 'text',
    autocomplete: 'off',
    'aria-label': `Nueva variante de ${field.label || field.name}`,
    placeholder: field.placeholder ?? 'Nuevo talle (ej: XL, 38, Único)...',
    class: `${INPUT_CLASS} flex-1 bg-cms-surface rounded-lg px-2.5 py-1.5`,
  });

  function render(): void {
    list.replaceChildren();
    items.forEach((it, i) => {
      list.appendChild(
        h(
          'li',
          {
            class: `flex items-center justify-between gap-1 p-2 rounded-xl border transition-all ${
              it.stock ? 'bg-cms-surface border-cms-accent/40 text-cms-main shadow-sm' : 'bg-cms-surface/50 border-cms-border text-cms-muted opacity-75'
            }`,
          },
          h(
            'div',
            { class: 'flex items-center gap-2 min-w-0' },
            h('span', { class: 'font-bold text-xs uppercase px-2 py-0.5 rounded bg-cms-tertiary border border-cms-border' }, it.name),
            h('span', { class: `text-xs truncate ${it.stock ? 'text-cms-accent font-semibold' : 'text-cms-muted'}` }, it.stock ? 'En Stock' : 'Agotado'),
          ),
          field.readonly
            ? null
            : h(
                'div',
                { class: 'flex items-center gap-1' },
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-pressed': String(it.stock),
                    'aria-label': `${it.name}: ${it.stock ? 'en stock' : 'agotado'}. Cambiar estado`,
                    title: 'Cambiar estado de stock',
                    class: `text-xs px-2 py-1 rounded-lg border cursor-pointer ${it.stock ? 'bg-cms-accent/15 text-cms-accent border-cms-accent/30 font-bold' : 'bg-cms-tertiary text-cms-muted border-cms-border'}`,
                    onclick: () => {
                      it.stock = !it.stock;
                      render();
                      shell.emit();
                    },
                  },
                  it.stock ? '✓' : '✕',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    title: 'Eliminar',
                    'aria-label': `Eliminar ${it.name}`,
                    class: 'text-cms-muted hover:text-red-600 p-1 text-xs cursor-pointer',
                    onclick: () => {
                      items.splice(i, 1);
                      render();
                      shell.emit();
                    },
                  },
                  '✕',
                ),
              ),
        ),
      );
    });
  }

  function add(): void {
    const name = input.value.trim().toUpperCase();
    if (name && !items.some((t) => t.name.toUpperCase() === name)) {
      items.push({ name, stock: true });
      render();
      shell.emit();
    }
    input.value = '';
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add();
    }
  });

  box.appendChild(list);
  if (!field.readonly) {
    box.appendChild(
      h('div', { class: 'flex items-center gap-2 pt-2 border-t border-cms-border' }, input, h('button', { type: 'button', class: BTN_CLASS, onclick: add }, '+ Agregar')),
    );
  }
  render();
  shell.body.appendChild(box);

  return assemble(field, shell, {
    getValue: () => items.map((t) => ({ name: t.name, stock: t.stock })),
    setValue: (v) => {
      items = normalizeVariants(v, defaults);
      render();
    },
    validate: () => (field.required && !items.length ? requiredMessage(field) : null),
    focusEl: () => input,
  });
}
