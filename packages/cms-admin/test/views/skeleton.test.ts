// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { mountCollectionGrid } from '../../src/client/views/collection';
import { loadFixture, setup, tick, type Harness } from './helpers';

let h: Harness | null = null;
afterEach(() => {
  h?.cleanup();
  h = null;
  document.body.replaceChildren();
});

const mk = () =>
  setup(loadFixture('rugby-catalogo'), 'products', {
    data: { filters: [] },
    collections: { products: { products: [{ id: 'a', name: 'Camiseta', price: 1, category: [], images: [] }] } },
  });

describe('esqueletos de carga', () => {
  it('aparecen sin datos, se van al llegar y dan paso a las tarjetas', async () => {
    h = mk();
    let done!: () => void;
    h.ctx.pending = new Promise<void>((r) => (done = r));
    mountCollectionGrid(h.ctx);
    const grid = h.root.querySelector('[data-cms-grid]')!;
    expect(grid.querySelectorAll('[data-cms-skeleton="card"]').length).toBe(6);
    expect(grid.querySelector('article:not([data-cms-skeleton])')).toBeNull();
    done();
    await tick();
    await tick();
    expect(grid.querySelector('[data-cms-skeleton]')).toBeNull();
    expect(grid.querySelectorAll('article').length).toBe(1);
  });

  it('no aparecen si los datos ya estaban (initial / sesión)', () => {
    h = mk();
    h.ctx.pending = null;
    mountCollectionGrid(h.ctx);
    expect(h.root.querySelector('[data-cms-skeleton]')).toBeNull();
    expect(h.root.querySelectorAll('article').length).toBe(1);
  });
});
