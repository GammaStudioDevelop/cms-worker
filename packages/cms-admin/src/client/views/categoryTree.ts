/**
 * Vista `category_tree`: árbol de categorías editable (alta, renombre, borrado, subir/bajar, mover a otro
 * padre) y "filtros principales". Edita `data[treeKey]` (`{ name, subcategories? }`, sin `subcategories`
 * vacíos) y `data[filtersKey]` (raíces marcadas, en el orden del árbol). Renombrar o borrar actualiza
 * los ítems de otras colecciones según `tab.cascade` (ver `cascade.ts`).
 */
import { createDataGate, skeletonTree } from '../skeleton';
import { registerView, type CmsViewContext } from '../api';
import { countUsage, deleteInTargets, renameInTargets, targetsOf, type CascadePath, type CascadeTarget } from '../cascade';
import { h, replaceChildren } from '../dom';
import { stagger } from '../motion';
import { ensureList, getPath, setPath } from '../paths';
import { cmsConfirm } from '../ui/confirm';
import { closeCustomSelect, createCustomSelect, type SelectOption } from '../ui/select';
import { showToast } from '../ui/toast';
import type { CategoryTreeTab } from '../../config/types.ts';

interface CatNode {
  name: string;
  subcategories?: CatNode[];
}

const ROOT_VALUE = '\u0000root';
const SVG_NS = 'http://www.w3.org/2000/svg';
const TRASH = ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'];

const GRIP_DOTS: Array<[number, number]> = [[9, 6], [15, 6], [9, 12], [15, 12], [9, 18], [15, 18]];
const DROP_CLASSES = ['ring-2', 'ring-cms-accent'];

const ICON_COLORS: Record<string, string> = {
  default: 'border-cms-border bg-cms-surface text-cms-muted hover:text-cms-main hover:border-cms-accent/40',
  ghost: 'border-transparent bg-transparent text-cms-muted hover:text-cms-main',
  accent: 'border-cms-accent/40 bg-cms-accent/15 text-cms-accent hover:bg-cms-accent hover:text-white',
  danger: 'border-cms-border bg-cms-surface text-cms-muted hover:border-rose-500/50 hover:bg-rose-500/10',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function trashIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'w-3.5 h-3.5');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of TRASH) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(p);
  }
  return svg;
}

function gripIcon(): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'w-4 h-4');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  for (const [cx, cy] of GRIP_DOTS) {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', String(cx));
    c.setAttribute('cy', String(cy));
    c.setAttribute('r', '1.5');
    svg.appendChild(c);
  }
  return svg;
}

export function mountCategoryTree(ctx: CmsViewContext): () => void {
  const tab = ctx.tab as CategoryTreeTab;
  const { store, config, root } = ctx;
  const targets: CascadeTarget[] = targetsOf(tab);
  const cascadeCtx = { config, store };
  const labels = { items: 'ítem', itemsMany: 'ítems' };
  const targetNoun = (n: number) => plural(n, labels.items, labels.itemsMany);
  const separator = targets.find((t) => t.separator)?.separator;

  const expanded = new WeakSet<CatNode>();
  let renaming: CatNode | null = null;
  const addInputs = new Map<CatNode | object, HTMLInputElement>();
  const ROOT_KEY = {};
  let focusKey: CatNode | object | null = null;
  let dragNode: CatNode | null = null;
  let dropEl: HTMLElement | null = null;

  // --- datos ---------------------------------------------------------------------------------
  const roots = (): CatNode[] => ensureList<CatNode>(store.doc.data, tab.treeKey);
  const filtersList = (): string[] => {
    const v = getPath(store.doc.data, tab.filtersKey);
    return Array.isArray(v) ? v.map(String) : [];
  };

  function walk(nodes: CatNode[] | undefined, fn: (n: CatNode, depth: number, parent: CatNode | null) => void, depth = 0, parent: CatNode | null = null): void {
    for (const n of nodes ?? []) {
      if (!n || typeof n.name !== 'string') continue;
      fn(n, depth, parent);
      walk(n.subcategories, fn, depth + 1, n);
    }
  }
  const lower = (s: string) => s.trim().toLowerCase();
  function find(name: string, except: CatNode | null = null): CatNode | null {
    let found: CatNode | null = null;
    walk(roots(), (n) => {
      if (!found && n !== except && lower(n.name) === lower(name)) found = n;
    });
    return found;
  }
  const parentOf = (target: CatNode): CatNode | null => {
    let p: CatNode | null = null;
    walk(roots(), (n, _d, par) => {
      if (n === target) p = par;
    });
    return p;
  };
  const siblingsOf = (n: CatNode) => {
    const parent = parentOf(n);
    return { parent, list: parent ? (parent.subcategories ??= []) : roots() };
  };
  const subtree = (n: CatNode): CatNode[] => {
    const out = [n];
    walk(n.subcategories, (c) => out.push(c));
    return out;
  };
  /** Ruta de nombres desde la raíz hasta el nodo. */
  const pathOf = (n: CatNode): string[] => {
    const parent = parentOf(n);
    return parent ? [...pathOf(parent), n.name] : [n.name];
  };
  const dropEmpty = (n: CatNode | null) => {
    if (n && Array.isArray(n.subcategories) && n.subcategories.length === 0) delete n.subcategories;
  };
  function syncFilters(update?: (set: Set<string>) => void): void {
    const set = new Set(filtersList().map(lower));
    update?.(set);
    setPath(store.doc.data, tab.filtersKey, roots().map((n) => n.name).filter((n) => set.has(lower(n))));
  }
  function validateName(raw: string, except: CatNode | null = null): { name?: string; error?: string } {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!name) return { error: 'Escribí un nombre para la categoría' };
    if (name.length > 80) return { error: 'El nombre puede tener hasta 80 caracteres' };
    if (separator && name.includes(separator.trim() || separator)) return { error: `El nombre no puede contener "${separator.trim() || separator}"` };
    const dup = find(name, except);
    if (dup) return { error: `Ya existe una categoría llamada "${dup.name}"` };
    return { name };
  }
  const count = () => {
    let n = 0;
    walk(roots(), () => n++);
    return n;
  };
  const used = (paths: CascadePath[], subtreeToo = false) => countUsage(cascadeCtx, targets, paths, { subtree: subtreeToo }).items;

  /** Cambio hecho por el usuario: notifica una vez (el suscriptor repinta). */
  function commit(focus?: CatNode | object): void {
    focusKey = focus ?? null;
    store.notify('edit');
  }

  // --- piezas de UI ------------------------------------------------------------------------
  function iconButton(text: string | globalThis.Node, title: string, variant: keyof typeof ICON_COLORS = 'default', onClick?: () => void): HTMLButtonElement {
    return h(
      'button',
      {
        type: 'button',
        title,
        'aria-label': title,
        class: `w-7 h-7 shrink-0 flex items-center justify-center rounded-lg border text-xs font-bold transition-colors cursor-pointer disabled:opacity-30 disabled:pointer-events-none ${ICON_COLORS[variant]}`,
        onclick: onClick,
      },
      text,
    );
  }

  function addRow(parent: CatNode | null): HTMLElement {
    const input = h('input', {
      type: 'text',
      maxlength: '80',
      placeholder: parent ? `Nueva subcategoría en "${parent.name}"...` : 'Nueva categoría principal...',
      'aria-label': parent ? `Nueva subcategoría en ${parent.name}` : 'Nueva categoría principal',
      class:
        'flex-1 min-w-0 bg-cms-surface border border-dashed border-cms-border rounded-lg px-2.5 py-1.5 text-xs text-cms-main placeholder:text-cms-muted focus:outline-none focus:border-cms-accent focus:border-solid',
    });
    const add = () => {
      const { name, error } = validateName(input.value);
      if (error || !name) {
        showToast(error ?? '', 'warning');
        input.focus();
        return;
      }
      if (parent) {
        (parent.subcategories ??= []).push({ name });
        expanded.add(parent);
      } else {
        roots().push({ name });
        syncFilters((set) => set.add(lower(name)));
      }
      commit(parent ?? ROOT_KEY);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    addInputs.set(parent ?? ROOT_KEY, input);
    return h(
      'div',
      { class: 'flex items-center gap-2' },
      input,
      h(
        'button',
        {
          type: 'button',
          onclick: add,
          class:
            'shrink-0 px-3 py-1.5 rounded-lg bg-cms-accent/15 hover:bg-cms-accent text-cms-accent hover:text-white border border-cms-accent/40 text-xs font-bold transition-colors cursor-pointer',
        },
        '+ Agregar',
      ),
    );
  }

  function renameEditor(node: CatNode): HTMLElement {
    const input = h('input', {
      type: 'text',
      maxlength: '80',
      value: node.name,
      'aria-label': `Nuevo nombre de ${node.name}`,
      class: 'flex-1 min-w-0 bg-cms-surface border border-cms-accent rounded-lg px-2.5 py-1.5 text-xs text-cms-main focus:outline-none',
    });
    input.value = node.name;
    const cancel = () => {
      renaming = null;
      rerender();
    };
    const save = () => {
      const { name, error } = validateName(input.value, node);
      if (error || !name) {
        showToast(error ?? '', 'warning');
        input.focus();
        return;
      }
      renaming = null;
      if (name === node.name) return rerender();
      const from = pathOf(node);
      const to = [...from.slice(0, -1), name];
      const wasFilter = !parentOf(node);
      const oldName = node.name;
      node.name = name;
      const res = renameInTargets(cascadeCtx, targets, from, to);
      if (wasFilter) syncFilters((set) => (set.delete(lower(oldName)) ? set.add(lower(name)) : set));
      showToast(`Categoría renombrada a "${name}"${res.items ? ` (actualizada en ${targetNoun(res.items)})` : ''}`, 'success');
      commit();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        save();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    });
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
    return h(
      'div',
      { class: 'flex items-center gap-1.5 flex-1 min-w-48' },
      input,
      h('button', { type: 'button', dataset: { action: 'rename-ok' }, onclick: save, class: 'px-2.5 py-1.5 rounded-lg bg-cms-accent text-white text-xs font-bold hover:brightness-110 cursor-pointer' }, 'Guardar'),
      h('button', { type: 'button', dataset: { action: 'rename-cancel' }, onclick: cancel, class: 'px-2.5 py-1.5 rounded-lg bg-cms-tertiary text-cms-muted hover:text-cms-main border border-cms-border text-xs font-semibold cursor-pointer' }, 'Cancelar'),
    );
  }

  async function removeNode(node: CatNode): Promise<void> {
    const nodes = subtree(node);
    const subCount = nodes.length - 1;
    const paths = nodes.map(pathOf);
    const affected = used(paths, true);
    let message = `¿Eliminar la categoría "${node.name}"${subCount ? ` y sus ${plural(subCount, 'subcategoría', 'subcategorías')}` : ''}?`;
    if (affected) {
      message +=
        tab.onDelete === 'remove'
          ? `\n\n${plural(affected, 'ítem la usa', 'ítems la usan')}: se le${affected === 1 ? '' : 's'} quitará esta categoría.`
          : `\n\n${plural(affected, 'ítem la usa', 'ítems la usan')}: conservan la etiqueta, pero deja de aparecer en el menú.`;
    }
    const ok = await cmsConfirm({ title: 'Eliminar categoría', message, confirmLabel: 'Eliminar', destructive: true });
    if (!ok) return;
    const from = siblingsOf(node);
    const index = from.list.indexOf(node);
    if (index === -1) return;
    from.list.splice(index, 1);
    dropEmpty(from.parent);
    const res = deleteInTargets(cascadeCtx, targets, paths, tab.onDelete);
    syncFilters();
    showToast(`Categoría "${node.name}" eliminada${res.items ? ` (quitada de ${targetNoun(res.items)})` : ''}`, 'info');
    commit();
  }

  function moveSelect(node: CatNode): HTMLElement {
    const sel = createCustomSelect({
      options: () => {
        const blocked = new Set(subtree(node));
        const parent = parentOf(node);
        const opts: SelectOption[] = [{ value: ROOT_VALUE, label: parent ? 'Primer nivel (categoría principal)' : 'Primer nivel (actual)', depth: 0, disabled: !parent }];
        walk(roots(), (n, d) => {
          if (blocked.has(n)) return;
          opts.push({ value: n.name, label: n === parent ? `${n.name} (actual)` : n.name, depth: d + 1, disabled: n === parent });
        });
        return opts;
      },
      value: '',
      placeholder: 'Mover a…',
      searchable: true,
      ariaLabel: `Mover "${node.name}"`,
      buttonClass:
        'shrink-0 flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-cms-border bg-cms-surface text-cms-muted hover:text-cms-main hover:border-cms-accent/40 text-xs font-semibold transition-colors cursor-pointer',
      onChange: (value) => moveNode(node, value === ROOT_VALUE ? null : find(value), value !== ROOT_VALUE),
    });
    return sel.el;
  }

  function moveNode(node: CatNode, target: CatNode | null, needsTarget: boolean): void {
    if (needsTarget && !target) return;
    if (target && subtree(node).includes(target)) return;
    const from = siblingsOf(node);
    const index = from.list.indexOf(node);
    if (index === -1) return;
    const oldPath = pathOf(node);
    from.list.splice(index, 1);
    dropEmpty(from.parent);
    if (target) (target.subcategories ??= []).push(node);
    else roots().push(node);
    // Con jerarquía en el valor guardado, mover cambia la ruta de los ítems que la usan.
    const newPath = pathOf(node);
    if (separator && oldPath.join('\u0000') !== newPath.join('\u0000')) renameInTargets(cascadeCtx, targets, oldPath, newPath);
    for (let n: CatNode | null = target; n; n = parentOf(n)) expanded.add(n);
    syncFilters((set) => (target ? set.delete(lower(node.name)) : set.add(lower(node.name))));
    showToast(`"${node.name}" se movió a ${target ? `"${target.name}"` : 'el primer nivel'}`, 'success');
    commit();
  }

  function swap(list: CatNode[], a: number, b: number, depth: number): void {
    [list[a], list[b]] = [list[b]!, list[a]!];
    if (depth === 0) syncFilters();
    commit();
  }

  function clearDrop(): void {
    dropEl?.classList.remove(...DROP_CLASSES);
    dropEl = null;
  }

  /** Arrastrar solo reordena entre hermanas (mismo padre). */
  const canDropOn = (target: CatNode, e: DragEvent): boolean =>
    dragNode !== null && dragNode !== target && !e.dataTransfer?.types?.includes('Files') && parentOf(dragNode) === parentOf(target);

  function dropOn(target: CatNode): void {
    const dragged = dragNode;
    dragNode = null;
    if (!dragged) return;
    const { list, parent } = siblingsOf(target);
    const from = list.indexOf(dragged);
    const to = list.indexOf(target);
    if (from === -1 || to === -1 || from === to || parentOf(dragged) !== parent) return;
    list.splice(from, 1);
    list.splice(to, 0, dragged);
    if (!parent) syncFilters();
    commit();
  }

  function dragHandle(node: CatNode, box: () => HTMLElement): HTMLElement {
    return h(
      'span',
      {
        draggable: 'true',
        title: 'Arrastrá para cambiar el orden',
        dataset: { action: 'drag' },
        class: 'w-5 h-7 shrink-0 flex items-center justify-center text-cms-muted hover:text-cms-main cursor-grab active:cursor-grabbing select-none',
        ondragstart: (e: DragEvent) => {
          e.stopPropagation();
          dragNode = node;
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', node.name);
            e.dataTransfer.setDragImage?.(box(), 16, 16);
          }
          box().classList.add('opacity-50');
        },
        ondragend: () => {
          dragNode = null;
          box().classList.remove('opacity-50');
          clearDrop();
        },
      },
      gripIcon(),
    );
  }

  function renderNode(node: CatNode, depth: number, siblings: CatNode[], index: number): HTMLElement {
    const children = node.subcategories ?? [];
    const isOpen = expanded.has(node);
    const isRenaming = renaming === node;

    const toggle = iconButton(isOpen ? '▾' : '▸', isOpen ? 'Contraer' : 'Expandir', 'ghost', () => {
      if (isOpen) expanded.delete(node);
      else expanded.add(node);
      rerender();
    });
    toggle.setAttribute('aria-expanded', String(isOpen));
    if (children.length === 0 && !isOpen) toggle.classList.add('invisible');

    const title = h('div', { class: `flex items-center gap-2 min-w-0 ${isRenaming ? 'flex-1 basis-full sm:basis-auto' : ''}` }, isRenaming ? null : dragHandle(node, () => box), toggle);
    const row = h('div', { class: 'flex flex-wrap items-center gap-2' }, title);

    if (isRenaming) {
      title.appendChild(renameEditor(node));
    } else {
      title.appendChild(
        h(
          'button',
          {
            type: 'button',
            title: 'Clic para renombrar',
            dataset: { action: 'rename' },
            onclick: () => {
              renaming = node;
              rerender();
            },
            class: `min-w-0 truncate text-left text-sm text-cms-main hover:text-cms-accent transition-colors cursor-pointer ${depth === 0 ? 'font-bold' : 'font-semibold'}`,
          },
          node.name,
        ),
      );
      const meta: string[] = [];
      if (children.length) meta.push(plural(children.length, 'subcategoría', 'subcategorías'));
      const n = used([pathOf(node)]);
      if (n) meta.push(targetNoun(n));
      if (meta.length) row.appendChild(h('span', { class: 'text-xs text-cms-muted shrink-0', dataset: { role: 'meta' } }, meta.join(' · ')));
    }

    if (depth === 0) {
      const isFilter = filtersList().some((f) => lower(f) === lower(node.name));
      row.appendChild(
        h(
          'button',
          {
            type: 'button',
            dataset: { action: 'filter' },
            'aria-pressed': String(isFilter),
            title: isFilter ? 'Quitar de filtros principales' : 'Marcar como filtro principal',
            onclick: () => {
              syncFilters((set) => (set.has(lower(node.name)) ? set.delete(lower(node.name)) : set.add(lower(node.name))));
              commit();
            },
            class: `shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
              isFilter ? 'bg-cms-accent/15 text-cms-accent border-cms-accent/40' : 'bg-cms-surface text-cms-muted border-cms-border hover:text-cms-main'
            }`,
          },
          isFilter ? '★ Filtro principal' : '☆ Filtro principal',
        ),
      );
    }

    const up = iconButton('↑', 'Subir', 'default', () => swap(siblings, index - 1, index, depth));
    up.disabled = index === 0;
    const down = iconButton('↓', 'Bajar', 'default', () => swap(siblings, index, index + 1, depth));
    down.disabled = index === siblings.length - 1;
    const add = iconButton('+', `Agregar subcategoría en "${node.name}"`, 'accent', () => {
      expanded.add(node);
      focusKey = node;
      rerender();
    });
    add.dataset.action = 'add-sub';
    const del = iconButton(trashIcon(), `Eliminar "${node.name}"`, 'danger', () => void removeNode(node));
    del.dataset.action = 'delete';
    row.appendChild(h('div', { class: 'ml-auto flex items-center gap-1' }, up, down, moveSelect(node), add, del));

    const box: HTMLElement = h(
      'div',
      {
        class: `flex flex-col gap-2 rounded-2xl border p-2 sm:p-3 ${depth % 2 === 0 ? 'bg-cms-tertiary/50' : 'bg-cms-surface'} ${isRenaming ? 'border-cms-accent/60' : 'border-cms-border'}`,
        dataset: { node: node.name, depth },
        ondragover: (e: DragEvent) => {
          if (!canDropOn(node, e)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          if (dropEl !== box) {
            clearDrop();
            dropEl = box;
            box.classList.add(...DROP_CLASSES);
          }
        },
        ondragleave: (e: DragEvent) => {
          if (dropEl === box && !box.contains(e.relatedTarget as Node | null)) clearDrop();
        },
        ondrop: (e: DragEvent) => {
          if (!canDropOn(node, e)) return;
          e.preventDefault();
          e.stopPropagation();
          clearDrop();
          dropOn(node);
        },
      },
      row,
    );
    if (isOpen) {
      box.appendChild(
        h(
          'div',
          { class: 'flex flex-col gap-2 ml-3 sm:ml-5 pl-2 sm:pl-3 border-l border-cms-border' },
          children.map((c, i) => renderNode(c, depth + 1, children, i)),
          addRow(node),
        ),
      );
    }
    return box;
  }

  // --- armado -------------------------------------------------------------------------------
  const treeWrap = h('div', { class: 'flex flex-col gap-2', dataset: { slot: 'tree' } });
  const expandAll = () => {
    walk(roots(), (n) => {
      if (n.subcategories?.length) expanded.add(n);
    });
    rerender();
  };
  const collapseAll = () => {
    walk(roots(), (n) => expanded.delete(n));
    rerender();
  };
  const toolBtn = 'px-3 py-1.5 rounded-xl bg-cms-tertiary hover:bg-cms-surface text-cms-muted hover:text-cms-main border border-cms-border text-xs font-semibold transition-colors cursor-pointer';
  const wrap = h(
    'div',
    { class: 'flex flex-col gap-3', dataset: { cmsCategoryTree: tab.slug } },
    h(
      'div',
      { class: 'flex flex-col sm:flex-row sm:items-end justify-between gap-2' },
      h(
        'p',
        { class: 'text-xs text-cms-muted leading-relaxed max-w-2xl' },
        'Usá ',
        h('strong', { class: 'text-cms-main' }, '+'),
        ' para crear una subcategoría dentro de cualquier categoría, agarrá los puntitos (o usá las flechas) para ordenarlas y "Mover a…" para cambiarlas de lugar. Las categorías marcadas como ',
        h('strong', { class: 'text-cms-main' }, 'Filtro principal'),
        ' se usan como filtros del sitio.',
      ),
      h(
        'div',
        { class: 'flex items-center gap-2 shrink-0' },
        h('button', { type: 'button', dataset: { action: 'expand-all' }, class: toolBtn, onclick: expandAll }, 'Expandir todo'),
        h('button', { type: 'button', dataset: { action: 'collapse-all' }, class: toolBtn, onclick: collapseAll }, 'Contraer todo'),
      ),
    ),
    treeWrap,
  );
  for (const el of root.querySelectorAll('[data-cms-category-tree-ssr]')) el.remove();
  root.appendChild(wrap);

  let entered = false;
  const gate = createDataGate(ctx, treeWrap, () => skeletonTree(4));
  function rerender(): void {
    if (!gate.ready) return;
    closeCustomSelect();
    addInputs.clear();
    const list = roots();
    const nodes = list.map((n, i) => renderNode(n, 0, list, i));
    replaceChildren(
      treeWrap,
      list.length
        ? null
        : h('div', { class: 'p-6 rounded-2xl border border-dashed border-cms-border text-center text-xs text-cms-muted' }, 'Todavía no hay categorías. Creá la primera abajo.'),
      nodes,
      addRow(null),
    );
    if (!entered && nodes.length) {
      entered = true;
      stagger(nodes, 'fadeUp', { signal: ctx.signal });
    }
    ctx.setCount(count());
    const key = focusKey;
    focusKey = null;
    if (key) addInputs.get(key)?.focus();
  }

  gate.open(rerender);
  const off = store.subscribe(() => rerender());
  const cleanup = () => {
    off();
    closeCustomSelect();
    wrap.remove();
  };
  ctx.signal.addEventListener('abort', cleanup, { once: true });
  return cleanup;
}

registerView('category_tree', (ctx) => mountCategoryTree(ctx));
