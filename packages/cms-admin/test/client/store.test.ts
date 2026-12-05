// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { cloneBase, createStore, snapshotOf } from '../../src/client/store';

const doc = () => ({ data: { website: { name: 'Demo' } }, collections: { products: { products: [{ id: 1, name: 'A' }] } } });

describe('store', () => {
  it('copia el documento inicial y lo toma como snapshot inicial del servidor', () => {
    const initial = doc();
    const store = createStore({ doc: initial });
    initial.data.website.name = 'Cambiado afuera';
    expect(store.get('website.name')).toBe('Demo');
    expect(store.meta.initialServerSnapshot).toBe(snapshotOf(doc()));
  });

  it('get/set con rutas, collection/list crean lo que falta, update y subscribe', () => {
    const store = createStore({ doc: doc() });
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.set('website.social.instagram', 'demo');
    expect(store.get('website.social.instagram')).toBe('demo');
    expect(listener).toHaveBeenLastCalledWith(store, 'edit');
    expect(store.list('accessories')).toEqual([]);
    expect(store.doc.collections.accessories).toEqual({ accessories: [] });
    store.update((d) => d.collections.products!.products = [], 'remote');
    expect(listener).toHaveBeenLastCalledWith(store, 'remote');
    off();
    store.notify();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('un suscriptor que falla no corta a los demás', () => {
    const store = createStore({ doc: doc() });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ok = vi.fn();
    store.subscribe(() => {
      throw new Error('x');
    });
    store.subscribe(ok);
    store.notify();
    expect(ok).toHaveBeenCalled();
    err.mockRestore();
  });

  it('refreshDirty: sin servidor compara con el arranque; con servidor, con lo sincronizado', () => {
    const store = createStore({ doc: doc() });
    store.markStartup();
    expect(store.refreshDirty()).toBe(false);
    store.set('website.name', 'Otro');
    expect(store.refreshDirty()).toBe(true);
    // Volver al valor de arranque no limpia "sucio" mientras no se sepa qué tiene el servidor.
    store.set('website.name', 'Demo');
    expect(store.refreshDirty()).toBe(true);
    store.setMeta({ syncedSnapshot: store.snapshot() });
    expect(store.refreshDirty()).toBe(false);
  });

  it('exportState es copia profunda; hydrate la retoma y notifica "session"', () => {
    const a = createStore({ doc: doc() });
    a.setMeta({ mode: 'd1', draftBase: { rev: null, dataRev: 'd', items: { 1: 'r' } } });
    const state = a.exportState();
    a.set('website.name', 'Cambio posterior');
    const b = createStore();
    const listener = vi.fn();
    b.subscribe(listener);
    b.hydrate(state);
    expect(b.get('website.name')).toBe('Demo');
    expect(b.meta.mode).toBe('d1');
    expect(b.meta.draftBase?.items).toEqual({ 1: 'r' });
    expect(listener).toHaveBeenCalledWith(b, 'session');
  });

  it('cloneBase copia items y tolera null', () => {
    const base = { rev: 'x', dataRev: '', items: { a: '1' } };
    const c = cloneBase(base)!;
    c.items.a = '2';
    expect(base.items.a).toBe('1');
    expect(cloneBase(null)).toBeNull();
  });
});
