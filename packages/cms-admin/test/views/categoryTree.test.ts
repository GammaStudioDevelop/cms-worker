// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { normalizeConfig } from '../../src/config/index';
import { readFixture } from '../config/helpers';
import { createStore } from '../../src/client/store';
import { mountCategoryTree } from '../../src/client/views/categoryTree';

const tick = () => new Promise((r) => setTimeout(r, 0));
const base: any = (readFixture as any)('antiguedades-d1', 'v2');

function setup(opts: { tabPatch?: Record<string, unknown>; data?: any; products?: any[] } = {}) {
  document.body.replaceChildren();
  const root = document.createElement('div');
  document.body.appendChild(root);
  const raw = JSON.parse(JSON.stringify(base));
  const tab = raw.tabs.find((t: any) => t.type === 'category_tree');
  Object.assign(tab, opts.tabPatch ?? {});
  const config = (normalizeConfig as any)(raw).config ?? (normalizeConfig as any)(raw);
  const ct = config.tabs.find((t: any) => t.type === 'category_tree');
  const store = createStore({
    doc: {
      data: opts.data ?? {
        categoryTree: [{ name: 'Muebles', subcategories: [{ name: 'Sillas' }] }, { name: 'Hogar' }],
        filters: ['Muebles'],
      },
      collections: { products: { products: opts.products ?? [{ id: 'a', category: ['Muebles', 'Sillas'] }, { id: 'b', category: ['Hogar'] }] } },
    },
  });
  const counts: number[] = [];
  const ac = new AbortController();
  mountCategoryTree({
    config,
    tab: ct,
    root,
    store,
    signal: ac.signal,
    setCount: (n: number | null) => void counts.push(n as number),
  } as any);
  return { root, store, ct, ac, counts, prods: () => store.doc.collections.products!.products as any[] };
}
const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement;
const nodeEl = (root: HTMLElement, name: string) => root.querySelector(`[data-node="${name}"]`) as HTMLElement;
const dlg = () => document.querySelector('[data-cms-dialog]') as HTMLElement | null;

describe('category_tree view', () => {
  beforeEach(() => document.body.replaceChildren());

  it('dibuja el árbol del fixture, con contadores y filtros', () => {
    const { root, counts } = setup();
    expect(nodeEl(root, 'Muebles')).toBeTruthy();
    expect(nodeEl(root, 'Hogar').textContent).toContain('1 ítem');
    expect(nodeEl(root, 'Muebles').querySelector('[data-action="filter"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(counts.at(-1)).toBe(3);
  });

  it('alta de raíz y de subcategoría; la raíz entra en filtros', () => {
    const { root, store } = setup();
    const input = root.querySelector('input[placeholder^="Nueva categoría principal"]') as HTMLInputElement;
    input.value = '  Cocina   y mesa ';
    input.nextElementSibling!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect((store.get('categoryTree') as any[]).map((n) => n.name)).toEqual(['Muebles', 'Hogar', 'Cocina y mesa']);
    expect(store.get('filters')).toEqual(['Muebles', 'Cocina y mesa']);
    nodeEl(root, 'Hogar').querySelector<HTMLElement>('[data-action="add-sub"]')!.click();
    const sub = root.querySelector('input[placeholder*="Hogar"]') as HTMLInputElement;
    sub.value = 'Cortinas';
    sub.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect((store.get('categoryTree') as any[])[1].subcategories).toEqual([{ name: 'Cortinas' }]);
  });

  it('rechaza nombres vacíos o repetidos', () => {
    const { root, store } = setup();
    const input = root.querySelector('input[placeholder^="Nueva categoría principal"]') as HTMLInputElement;
    input.value = 'hogar';
    input.nextElementSibling!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    input.value = '';
    input.nextElementSibling!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect((store.get('categoryTree') as any[]).length).toBe(2);
  });

  it('renombrar actualiza filtros y productos (lista) y no toca el resto', () => {
    const { root, store, prods } = setup();
    nodeEl(root, 'Muebles').querySelector<HTMLElement>('[data-action="rename"]')!.click();
    const input = nodeEl(root, 'Muebles').querySelector('input') as HTMLInputElement;
    input.value = 'Mobiliario';
    nodeEl(root, 'Muebles').querySelector<HTMLElement>('[data-action="rename-ok"]')!.click();
    expect((store.get('categoryTree') as any[])[0].name).toBe('Mobiliario');
    expect(store.get('filters')).toEqual(['Mobiliario']);
    expect(prods()[0].category).toEqual(['Mobiliario', 'Sillas']);
    expect(prods()[1].category).toEqual(['Hogar']);
  });

  it('renombrar con campo simple y con jerarquía (separador)', () => {
    const { root, prods } = setup({
      tabPatch: { cascade: [{ tab: 'products', field: 'category', separator: ' > ' }] },
      products: [{ id: 'a', category: 'Muebles > Sillas' }, { id: 'b', category: 'Muebles' }],
    });
    nodeEl(root, 'Muebles').querySelector<HTMLElement>('[data-action="rename"]')!.click();
    nodeEl(root, 'Muebles').querySelector('input')!.value = 'Mobiliario';
    nodeEl(root, 'Muebles').querySelector<HTMLElement>('[data-action="rename-ok"]')!.click();
    expect(prods().map((p) => p.category)).toEqual(['Mobiliario > Sillas', 'Mobiliario']);
  });

  it('textos con <script> quedan como texto', () => {
    const { root } = setup({ data: { categoryTree: [{ name: '<script>alert(1)</script>' }], filters: [] } });
    expect(root.querySelector('script')).toBeNull();
    expect(root.textContent).toContain('<script>alert(1)</script>');
  });

  it('borrar pide confirmación destructiva; cancelar no cambia nada', async () => {
    const { root, store } = setup();
    nodeEl(root, 'Hogar').querySelector<HTMLElement>('[data-action="delete"]')!.click();
    await tick();
    expect(dlg()!.querySelector('[role="alertdialog"]')).toBeTruthy();
    expect(dlg()!.textContent).toContain('conservan la etiqueta');
    document.querySelector<HTMLElement>('[data-action="cancel"]')!.click();
    await tick();
    expect((store.get('categoryTree') as any[]).length).toBe(2);
  });

  it('borrar con onDelete keep deja los productos; con remove los limpia (subárbol incluido)', async () => {
    const keep = setup();
    nodeEl(keep.root, 'Muebles').querySelector<HTMLElement>('[data-action="delete"]')!.click();
    await tick();
    document.querySelector<HTMLElement>('[data-action="confirm"]')!.click();
    await tick();
    expect((keep.store.get('categoryTree') as any[]).map((n) => n.name)).toEqual(['Hogar']);
    expect(keep.store.get('filters')).toEqual([]);
    expect(keep.prods()[0].category).toEqual(['Muebles', 'Sillas']);

    const rem = setup({ tabPatch: { onDelete: 'remove' } });
    nodeEl(rem.root, 'Muebles').querySelector<HTMLElement>('[data-action="delete"]')!.click();
    await tick();
    expect(dlg()!.textContent).toContain('se le quitará');
    document.querySelector<HTMLElement>('[data-action="confirm"]')!.click();
    await tick();
    expect(rem.prods()[0].category).toEqual([]);
    expect(rem.prods()[1].category).toEqual(['Hogar']);
  });

  it('subir/bajar reordena y los filtros siguen el orden del árbol', () => {
    const { root, store } = setup({ data: { categoryTree: [{ name: 'A' }, { name: 'B' }], filters: ['A', 'B'] } });
    nodeEl(root, 'B').querySelector<HTMLElement>('[aria-label="Subir"]')!.click();
    expect((store.get('categoryTree') as any[]).map((n) => n.name)).toEqual(['B', 'A']);
    expect(store.get('filters')).toEqual(['B', 'A']);
  });

  it('anidar (mover a otro padre) saca la raíz de los filtros y limpia subcategories vacías', async () => {
    const { root, store } = setup();
    const btn = nodeEl(root, 'Hogar').querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!;
    btn.click();
    const opt = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((o) => o.textContent?.includes('Muebles') === true)!;
    opt.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await tick();
    const tree = store.get('categoryTree') as any[];
    expect(tree.map((n) => n.name)).toEqual(['Muebles']);
    expect(tree[0].subcategories.map((n: any) => n.name)).toEqual(['Sillas', 'Hogar']);
  });

  describe('arrastrar para reordenar', () => {
    const evt = (type: string, types: string[] = ['text/plain']) => {
      const e = new Event(type, { bubbles: true, cancelable: true }) as any;
      e.dataTransfer = { types, setData() {}, setDragImage() {}, effectAllowed: '', dropEffect: '' };
      return e as DragEvent;
    };
    const handle = (root: HTMLElement, name: string) => nodeEl(root, name).querySelector<HTMLElement>(':scope > div [data-action="drag"]')!;
    const drag = (root: HTMLElement, from: string, to: string, types?: string[]) => {
      handle(root, from).dispatchEvent(evt('dragstart'));
      const over = evt('dragover', types);
      nodeEl(root, to).dispatchEvent(over);
      const drop = evt('drop', types);
      nodeEl(root, to).dispatchEvent(drop);
      return over;
    };
    const names = (list: any) => (list as any[]).map((n) => n.name);

    it('reordena raíces con splice (no swap) y los filtros siguen el orden', () => {
      const { root, store } = setup({ data: { categoryTree: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], filters: ['A', 'C'] } });
      drag(root, 'A', 'C');
      expect(names(store.get('categoryTree'))).toEqual(['B', 'C', 'A']);
      expect(store.get('filters')).toEqual(['C', 'A']);
      expect(root.querySelector('.ring-2')).toBeNull();
    });

    it('marca la fila destino mientras se arrastra y la limpia al terminar', () => {
      const { root } = setup({ data: { categoryTree: [{ name: 'A' }, { name: 'B' }], filters: [] } });
      handle(root, 'A').dispatchEvent(evt('dragstart'));
      const over = evt('dragover');
      nodeEl(root, 'B').dispatchEvent(over);
      expect(over.defaultPrevented).toBe(true);
      expect(nodeEl(root, 'B').classList.contains('ring-cms-accent')).toBe(true);
      expect(nodeEl(root, 'A').classList.contains('opacity-50')).toBe(true);
      handle(root, 'A').dispatchEvent(evt('dragend'));
      expect(nodeEl(root, 'B').classList.contains('ring-cms-accent')).toBe(false);
      expect(nodeEl(root, 'A').classList.contains('opacity-50')).toBe(false);
    });

    it('reordena subcategorías entre hermanas', () => {
      const { root, store } = setup({
        data: { categoryTree: [{ name: 'P', subcategories: [{ name: 'x' }, { name: 'y' }, { name: 'z' }] }], filters: ['P'] },
      });
      q(root, '[data-action="expand-all"]').click();
      drag(root, 'z', 'x');
      expect(names((store.get('categoryTree') as any[])[0].subcategories)).toEqual(['z', 'x', 'y']);
      expect(store.get('filters')).toEqual(['P']);
    });

    it('ignora drops entre padres distintos y de archivos', () => {
      const { root, store } = setup({
        data: { categoryTree: [{ name: 'P', subcategories: [{ name: 'x' }] }, { name: 'Q', subcategories: [{ name: 'y' }] }], filters: [] },
      });
      q(root, '[data-action="expand-all"]').click();
      const over = drag(root, 'x', 'y');
      expect(over.defaultPrevented).toBe(false);
      drag(root, 'x', 'Q');
      const tree = store.get('categoryTree') as any[];
      expect(names(tree)).toEqual(['P', 'Q']);
      expect(names(tree[0].subcategories)).toEqual(['x']);
      expect(names(tree[1].subcategories)).toEqual(['y']);
      const { root: r2, store: s2 } = setup({ data: { categoryTree: [{ name: 'A' }, { name: 'B' }], filters: [] } });
      drag(r2, 'A', 'B', ['Files']);
      expect(names(s2.get('categoryTree'))).toEqual(['A', 'B']);
    });

    it('no ofrece la manija mientras se renombra', () => {
      const { root } = setup({ data: { categoryTree: [{ name: 'A' }], filters: [] } });
      nodeEl(root, 'A').querySelector<HTMLElement>('[data-action="rename"]')!.click();
      expect(nodeEl(root, 'A').querySelector('[data-action="drag"]')).toBeNull();
    });
  });

  it('con abort se desmonta', () => {
    const { root, ac } = setup();
    ac.abort();
    expect(root.querySelector('[data-cms-category-tree]')).toBeNull();
  });
});
