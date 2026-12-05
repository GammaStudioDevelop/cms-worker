/**
 * Select personalizado del panel (portado de `createCustomSelect` del panel D1 actual, sin innerHTML).
 * Lista flotante (position: fixed) con búsqueda opcional, modo árbol (acordeón por niveles) y
 * navegación por teclado. Todo el texto de las opciones se inserta como texto.
 */
import { enter } from '../motion';
import { h } from '../dom';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Nivel de anidación (modo árbol u opciones indentadas). Las opciones vienen aplanadas, en orden. */
  depth?: number;
}

export interface CustomSelectOptions {
  options: readonly (SelectOption | string)[] | (() => readonly (SelectOption | string)[]);
  value?: string | null;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  tree?: boolean;
  disabled?: boolean;
  onChange?: (value: string) => void;
  buttonClass?: string;
  id?: string;
  /** id del elemento que rotula el botón. */
  labelledBy?: string;
  ariaLabel?: string;
}

export interface CustomSelect {
  /** El botón que se inserta en el formulario. */
  el: HTMLButtonElement;
  getValue(): string;
  setValue(value: string | null | undefined): void;
  /** Vuelve a leer las opciones (cuando son una función) y repinta el botón. */
  refresh(): void;
  open(): void;
  close(): void;
  setDisabled(disabled: boolean): void;
  destroy(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_BUTTON =
  'w-full flex items-center justify-between gap-2 bg-cms-tertiary/70 border border-cms-border rounded-xl px-3 py-2 text-xs text-cms-main text-left hover:border-cms-accent/40 focus:outline-none focus:border-cms-accent aria-invalid:border-red-500 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed';
const INDENT_ROW = ['pl-3', 'pl-6', 'pl-9', 'pl-12', 'pl-16'];
const INDENT_TREE = ['ml-0', 'ml-4', 'ml-8', 'ml-12', 'ml-16'];

function chevron(cls: string): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('d', 'M19 9l-7 7-7-7');
  svg.appendChild(path);
  return svg;
}

interface Row extends SelectOption {
  key: string;
  childCount: number;
  isOpen: boolean;
}

let seq = 0;
let active: { close: () => void; contains: (n: Node) => boolean } | null = null;

/** Cierra el select abierto (si hay uno). */
export function closeCustomSelect(): void {
  active?.close();
}

export function createCustomSelect(opts: CustomSelectOptions): CustomSelect {
  const uid = `cms-select-${++seq}`;
  const placeholder = opts.placeholder ?? 'Seleccionar...';
  let current = opts.value === null || opts.value === undefined ? '' : String(opts.value);

  const getOptions = (): SelectOption[] =>
    (typeof opts.options === 'function' ? opts.options() : opts.options).map((o) =>
      typeof o === 'object' && o !== null ? { ...o, value: String(o.value), label: String(o.label) } : { value: String(o), label: String(o) },
    );

  const labelEl = h('span', { class: 'truncate' });
  const arrow = chevron('w-3.5 h-3.5 shrink-0 text-cms-accent transition-transform duration-200');
  const button = h(
    'button',
    {
      type: 'button',
      id: opts.id,
      class: opts.buttonClass || DEFAULT_BUTTON,
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      'aria-controls': `${uid}-list`,
      'aria-labelledby': opts.labelledBy ? `${opts.labelledBy} ${opts.id ?? `${uid}-btn`}` : undefined,
      'aria-label': opts.ariaLabel,
      disabled: opts.disabled,
    },
    labelEl,
    arrow,
  );
  if (opts.labelledBy && !opts.id) button.id = `${uid}-btn`;

  function renderLabel(): void {
    const selected = getOptions().find((o) => o.value === current);
    labelEl.textContent = selected ? selected.label : placeholder;
    labelEl.classList.toggle('text-cms-muted', !selected);
  }
  renderLabel();

  let panel: HTMLElement | null = null;
  let listEl: HTMLElement | null = null;
  let searchInput: HTMLInputElement | null = null;
  let visible: Row[] = [];
  let activeIndex = -1;
  let query = '';
  const expanded = new Set<string>();
  let cleanup: (() => void) | null = null;

  function close(): void {
    if (!panel) return;
    cleanup?.();
    cleanup = null;
    panel.remove();
    panel = null;
    listEl = null;
    searchInput = null;
    button.setAttribute('aria-expanded', 'false');
    arrow.classList.remove('rotate-180');
    if (active && active.contains(button)) active = null;
  }

  function choose(opt: SelectOption | undefined): void {
    if (!opt || opt.disabled) return;
    current = opt.value;
    renderLabel();
    close();
    button.focus();
    opts.onChange?.(opt.value);
  }

  function position(): void {
    if (!panel) return;
    const rect = button.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const width = Math.max(rect.width, 224);
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const below = vh - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < 160 && above > below;
    panel.style.width = `${width}px`;
    panel.style.left = `${left}px`;
    if (up) {
      panel.style.top = '';
      panel.style.bottom = `${vh - rect.top + 6}px`;
    } else {
      panel.style.bottom = '';
      panel.style.top = `${rect.bottom + 6}px`;
    }
    panel.style.maxHeight = `${Math.max(120, up ? above : below)}px`;
  }

  function treeRows(all: SelectOption[], q: string): Row[] {
    const parents: number[] = [];
    const stack: number[] = [];
    all.forEach((o, i) => {
      const depth = o.depth ?? 0;
      stack.length = Math.min(stack.length, depth);
      parents[i] = stack.length ? stack[stack.length - 1]! : -1;
      stack[depth] = i;
    });
    const keyOf = (i: number): string => (parents[i]! >= 0 ? `${keyOf(parents[i]!)}/` : '') + all[i]!.value;
    const show = new Set<number>();
    all.forEach((o, i) => {
      if (q && !o.label.toLowerCase().includes(q)) return;
      let p = parents[i]!;
      let open = true;
      while (p >= 0) {
        if (!q && !expanded.has(keyOf(p))) open = false;
        p = parents[p]!;
      }
      if (!open) return;
      show.add(i);
      for (p = parents[i]!; p >= 0; p = parents[p]!) show.add(p);
    });
    return all
      .map((o, i) => ({
        ...o,
        key: keyOf(i),
        childCount: parents.filter((x) => x === i).length,
        isOpen: Boolean(q) || expanded.has(keyOf(i)),
      }))
      .filter((_, i) => show.has(i));
  }

  function computeVisible(): void {
    query = (searchInput?.value ?? '').toLowerCase().trim();
    const all = getOptions();
    visible = opts.tree
      ? treeRows(all, query)
      : all.filter((o) => !query || o.label.toLowerCase().includes(query)).map((o) => ({ ...o, key: o.value, childCount: 0, isOpen: false }));
  }

  function optionId(i: number): string {
    return `${uid}-opt-${i}`;
  }

  function renderList(): void {
    if (!listEl) return;
    computeVisible();
    listEl.replaceChildren();
    if (!visible.length) {
      listEl.appendChild(h('li', { class: 'px-3 py-2 text-xs text-cms-muted italic', role: 'presentation' }, opts.emptyText ?? 'Sin resultados'));
      return;
    }
    visible.forEach((opt, i) => {
      const isSelected = opt.value === current;
      const li = h('li', {
        id: optionId(i),
        role: 'option',
        'aria-selected': String(isSelected),
        'aria-disabled': opt.disabled ? 'true' : undefined,
        'aria-expanded': opts.tree && opt.childCount ? String(opt.isOpen) : undefined,
        'aria-level': opts.tree ? String((opt.depth ?? 0) + 1) : undefined,
      });
      const depth = Math.min(opt.depth ?? 0, 4);
      if (opts.tree) {
        const isRoot = !opt.depth;
        li.className = `${INDENT_TREE[depth]} flex items-center gap-1 rounded-lg border transition-colors ${
          isRoot ? 'border-cms-border/70 bg-cms-surface' : 'border-transparent'
        } ${opt.disabled ? 'opacity-50' : 'hover:border-cms-accent'}`;
        li.appendChild(
          h(
            'span',
            {
              class: `flex-1 min-w-0 truncate px-3 py-2 text-xs ${isRoot ? 'font-bold uppercase tracking-wider' : 'font-medium'} ${
                opt.disabled ? 'text-cms-muted cursor-not-allowed' : 'text-cms-main cursor-pointer hover:text-cms-accent'
              }`,
              onclick: () => choose(opt),
            },
            opt.label,
          ),
        );
        if (opt.childCount) {
          const toggle = h(
            'button',
            {
              type: 'button',
              tabindex: '-1',
              class: 'flex items-center gap-1.5 shrink-0 px-2.5 py-2 text-cms-accent cursor-pointer',
              title: `${opt.isOpen ? 'Ocultar' : 'Ver'} subcategorías`,
              'aria-label': `${opt.isOpen ? 'Ocultar' : 'Ver'} subcategorías de ${opt.label}`,
              // Sin esto el botón toma el foco y al repintar el panel deja de recibir las teclas.
              onpointerdown: (e: Event) => e.preventDefault(),
              onclick: (e: Event) => {
                e.stopPropagation();
                toggleNode(i);
              },
            },
            h('span', { class: 'text-xs text-cms-muted font-normal' }, `(${opt.childCount})`),
            chevron(`w-4 h-4 transition-transform duration-200 ${opt.isOpen ? 'rotate-180' : ''}`),
          );
          li.appendChild(toggle);
        }
      } else {
        li.className = `flex items-center justify-between gap-2 ${INDENT_ROW[depth]} pr-3 py-2 rounded-lg text-xs transition-colors ${
          opt.disabled
            ? 'text-cms-muted opacity-50 cursor-not-allowed'
            : isSelected
              ? 'text-cms-accent font-semibold cursor-pointer hover:bg-cms-tertiary'
              : 'text-cms-main cursor-pointer hover:bg-cms-tertiary'
        }`;
        li.appendChild(h('span', { class: 'truncate' }, opt.depth ? h('span', { class: 'text-cms-muted' }, '└ ') : null, opt.label));
        if (isSelected) li.appendChild(h('span', { class: 'text-cms-accent shrink-0', 'aria-hidden': 'true' }, '✓'));
        li.addEventListener('click', () => choose(opt));
      }
      li.addEventListener('mouseenter', () => setActive(i, false));
      if (i === activeIndex) li.classList.add('bg-cms-tertiary');
      listEl!.appendChild(li);
    });
  }

  function setActive(index: number, scroll = true): void {
    activeIndex = index;
    if (!listEl) return;
    Array.from(listEl.children).forEach((li, n) => li.classList.toggle('bg-cms-tertiary', n === activeIndex));
    const li = listEl.children[activeIndex] as HTMLElement | undefined;
    const focusEl = searchInput ?? panel;
    if (li && li.id) focusEl?.setAttribute('aria-activedescendant', li.id);
    else focusEl?.removeAttribute('aria-activedescendant');
    if (scroll) li?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Marca la opción `index` o la próxima habilitada en la dirección `dir`. */
  function highlight(index: number, dir: 1 | -1): void {
    if (!visible.some((o) => !o.disabled)) return;
    const start = Math.max(0, Math.min(index, visible.length - 1));
    let i = start;
    while (visible[i]?.disabled) i += dir;
    if (!visible[i]) {
      i = start;
      while (visible[i]?.disabled) i -= dir;
    }
    if (visible[i]) setActive(i);
  }

  function toggleNode(i: number, force?: boolean): void {
    const opt = visible[i];
    if (!opt || !opt.childCount || query) return;
    const next = force === undefined ? !expanded.has(opt.key) : force;
    if (next) expanded.add(opt.key);
    else expanded.delete(opt.key);
    activeIndex = i;
    renderList();
    setActive(i, false);
    position();
  }

  function open(): void {
    if (panel || button.disabled) return;
    closeCustomSelect();
    panel = h('div', {
      class: 'fixed z-70 flex flex-col gap-1 p-1.5 rounded-xl bg-cms-surface border border-cms-border shadow-2xl text-cms-main font-cms-sans',
    });
    if (opts.searchable) {
      searchInput = h('input', {
        type: 'text',
        role: 'combobox',
        'aria-expanded': 'true',
        'aria-controls': `${uid}-list`,
        'aria-autocomplete': 'list',
        'aria-label': opts.searchPlaceholder ?? 'Buscar',
        placeholder: opts.searchPlaceholder ?? 'Buscar...',
        autocomplete: 'off',
        class:
          'w-full shrink-0 bg-cms-tertiary/70 border border-cms-border rounded-lg px-2.5 py-1.5 text-xs text-cms-main placeholder:text-cms-muted focus:outline-none focus:border-cms-accent',
      });
      panel.appendChild(searchInput);
    }
    listEl = h('ul', {
      id: `${uid}-list`,
      role: 'listbox',
      'aria-labelledby': opts.labelledBy,
      'aria-label': opts.labelledBy ? undefined : (opts.ariaLabel ?? placeholder),
      class: 'max-h-72 min-h-0 overflow-y-auto flex flex-col gap-0.5',
    });
    panel.appendChild(listEl);
    activeIndex = -1;
    renderList();
    document.body.appendChild(panel);
    position();
    enter(panel, 'fadeDown');

    const selectedIndex = visible.findIndex((o) => o.value === current);
    if (selectedIndex >= 0) highlight(selectedIndex, 1);

    panel.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        highlight(activeIndex + 1, 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        highlight(activeIndex - 1, -1);
      } else if (opts.tree && e.key === 'ArrowRight' && visible[activeIndex]?.childCount) {
        e.preventDefault();
        toggleNode(activeIndex, true);
      } else if (opts.tree && e.key === 'ArrowLeft' && visible[activeIndex]?.childCount) {
        e.preventDefault();
        toggleNode(activeIndex, false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        choose(visible[activeIndex]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        button.focus();
      } else if (e.key === 'Tab') {
        close();
      }
    });
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        activeIndex = -1;
        renderList();
      });
      searchInput.focus();
    } else {
      panel.tabIndex = -1;
      panel.focus();
    }

    const onDown = (e: Event): void => {
      const t = e.target as Node | null;
      if (t && (button.contains(t) || panel?.contains(t))) return;
      close();
    };
    const onViewport = (): void => position();
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onViewport);
    window.addEventListener('scroll', onViewport, true);
    cleanup = () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('scroll', onViewport, true);
    };

    button.setAttribute('aria-expanded', 'true');
    arrow.classList.add('rotate-180');
    active = { close, contains: (n) => button.contains(n) || Boolean(panel && panel.contains(n)) };
  }

  button.addEventListener('click', () => (panel ? close() : open()));
  button.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!panel && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      open();
    }
  });

  return {
    el: button,
    getValue: () => current,
    setValue(v) {
      current = v === null || v === undefined ? '' : String(v);
      renderLabel();
    },
    refresh() {
      renderLabel();
      if (panel) renderList();
    },
    open,
    close,
    setDisabled(disabled) {
      button.disabled = disabled;
      if (disabled) close();
    },
    destroy() {
      close();
    },
  };
}
