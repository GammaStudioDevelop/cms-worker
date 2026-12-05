// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backupDraft,
  clearDraft,
  createDraftAutosaver,
  draftKeys,
  migrateLegacyDraft,
  readDraft,
  readEntry,
  restoreDraft,
  writeDraft,
  writeEntry,
} from '../../src/client/draft';
import { createStore, type CollectionRef } from '../../src/client/store';

const SITE = 'demo';
const REFS: CollectionRef[] = [
  { name: 'products', listKey: 'products', idStrategy: 'uuid' },
  { name: 'accessories', listKey: 'accessories', idStrategy: 'uuid' },
];
const serverDoc = () => ({
  data: { website: { name: 'Demo' } },
  collections: { products: { products: [{ id: 'p1', name: 'Uno' }] }, accessories: { accessories: [] } },
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

describe('lectura/escritura', () => {
  it('prefijo cms:<id>: y forma { v, doc, base, dirty, savedAt }', () => {
    expect(draftKeys(SITE)).toEqual({ draft: 'cms:demo:draft', entry: 'cms:demo:entry', backup: 'cms:demo:backup', migrated: 'cms:demo:migrated' });
    expect(writeDraft(SITE, { doc: serverDoc(), base: { rev: 'r', dataRev: '', items: {} }, dirty: true })).toBe(true);
    const raw = JSON.parse(localStorage.getItem('cms:demo:draft')!);
    expect(raw).toMatchObject({ v: 1, dirty: true, base: { rev: 'r' } });
    expect(readDraft(SITE)?.doc.data).toEqual({ website: { name: 'Demo' } });
    expect(readDraft('otro')).toBeNull();
  });

  it('JSON roto o forma inválida → null; storage lleno → false', () => {
    localStorage.setItem('cms:demo:draft', '{roto');
    expect(readDraft(SITE)).toBeNull();
    const full = { getItem: () => null, setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); }, removeItem() {}, key: () => null, length: 0, clear() {} } as unknown as Storage;
    expect(writeDraft(SITE, { doc: serverDoc(), base: null, dirty: false }, full)).toBe(false);
  });

  it('clearDraft borra borrador y editor; backupDraft copia el borrador', () => {
    writeDraft(SITE, { doc: serverDoc(), base: null, dirty: true });
    localStorage.setItem('cms:demo:entry', '{"x":1}');
    expect(backupDraft(SITE)).toBe(true);
    clearDraft(SITE);
    expect(localStorage.getItem('cms:demo:draft')).toBeNull();
    expect(localStorage.getItem('cms:demo:entry')).toBeNull();
    expect(JSON.parse(localStorage.getItem('cms:demo:backup')!).dirty).toBe(true);
  });
});

describe('restoreDraft', () => {
  it('retoma cada parte válida, base y sucio; ignora colecciones con forma rota', () => {
    const local = serverDoc();
    local.data.website.name = 'Editado';
    writeDraft(SITE, {
      doc: { data: local.data, collections: { products: { products: 'roto' } as never, accessories: { accessories: [{ id: 'a1' }] } } },
      base: { rev: null, dataRev: 'd1', items: { p1: 'r1' } },
      dirty: true,
    });
    const store = createStore({ doc: serverDoc() });
    const listener = vi.fn();
    store.subscribe(listener);
    const r = restoreDraft(store, { siteId: SITE, collections: REFS });
    expect(r.restored).toBe(true);
    expect(store.get('website.name')).toBe('Editado');
    expect(store.doc.collections.products).toEqual({ products: [{ id: 'p1', name: 'Uno' }] });
    expect(store.doc.collections.accessories).toEqual({ accessories: [{ id: 'a1' }] });
    expect(store.meta.dirty).toBe(true);
    expect(store.meta.draftBase).toEqual({ rev: null, dataRev: 'd1', items: { p1: 'r1' } });
    expect(store.meta.startupSnapshot).toBe(store.snapshot());
    expect(listener).toHaveBeenCalledWith(store, 'draft');
  });

  it('sin borrador: no toca nada pero fija el arranque', () => {
    const store = createStore({ doc: serverDoc() });
    expect(restoreDraft(store, { siteId: SITE, collections: REFS }).restored).toBe(false);
    expect(store.meta.startupSnapshot).toBe(store.snapshot());
  });
});

describe('migrateLegacyDraft', () => {
  it('panel D1: gamma_cms_<x>_*_v3 + draft_{dirty,base,entry}_v1 → cms:<id>:, sin pérdida, una sola vez', () => {
    const data = { website: { name: 'Tienda' } };
    const products = { products: [{ id: 'p1', name: 'Editado', _rev: 'r1' }] };
    localStorage.setItem('gamma_cms_sitioa_data_v3', JSON.stringify(data));
    localStorage.setItem('gamma_cms_sitioa_products_v3', JSON.stringify(products));
    localStorage.setItem('gamma_cms_draft_dirty_v1', '1');
    localStorage.setItem('gamma_cms_draft_base_v1', JSON.stringify({ products: { p1: 'r1' }, dataRev: 'drev' }));
    localStorage.setItem('gamma_cms_draft_entry_v1', JSON.stringify({ collectionIndex: 0, entryIndex: 0, data: { name: 'x' } }));
    localStorage.setItem('otra_app_clave', 'no se toca');

    const r = migrateLegacyDraft({ siteId: 'tienda', collections: REFS });
    expect(r).toMatchObject({ migrated: true, reason: 'migrated' });
    const d = readDraft('tienda')!;
    expect(d.doc.data).toEqual(data);
    expect(d.doc.collections.products).toEqual(products);
    expect(d.dirty).toBe(true);
    expect(d.base).toEqual({ rev: null, dataRev: 'drev', items: { p1: 'r1' } });
    expect(readEntry('tienda')).toEqual({ legacy: true, value: { collectionIndex: 0, entryIndex: 0, data: { name: 'x' } } });
    for (const k of ['gamma_cms_sitioa_data_v3', 'gamma_cms_sitioa_products_v3', 'gamma_cms_draft_dirty_v1', 'gamma_cms_draft_base_v1', 'gamma_cms_draft_entry_v1']) {
      expect(localStorage.getItem(k)).toBeNull();
    }
    expect(localStorage.getItem('otra_app_clave')).toBe('no se toca');
    expect(migrateLegacyDraft({ siteId: 'tienda', collections: REFS }).reason).toBe('already');
  });

  it('R2 con accesorios (sin flag de sucio → cuenta como sucio); gana la versión más alta', () => {
    localStorage.setItem('gamma_cms_sitiob_data_v2', JSON.stringify({ a: 2 }));
    localStorage.setItem('gamma_cms_sitiob_products_v2', JSON.stringify({ products: [{ id: 1 }] }));
    localStorage.setItem('gamma_cms_sitiob_accessories_v2', JSON.stringify({ accessories: [{ id: 'x' }] }));
    localStorage.setItem('gamma_cms_viejo_data_v1', JSON.stringify({ a: 1 }));
    const r = migrateLegacyDraft({ siteId: 'sitiob', collections: REFS });
    expect(r.migrated).toBe(true);
    const d = readDraft('sitiob')!;
    expect(d.doc.data).toEqual({ a: 2 });
    expect(d.doc.collections.accessories).toEqual({ accessories: [{ id: 'x' }] });
    expect(d.dirty).toBe(true);
    expect(d.base).toBeNull();
    // El grupo que no se migró queda intacto.
    expect(localStorage.getItem('gamma_cms_viejo_data_v1')).not.toBeNull();
  });

  it('site.legacyDraftKeys limita las claves candidatas', () => {
    localStorage.setItem('gamma_cms_a_data_v3', JSON.stringify({ from: 'a' }));
    localStorage.setItem('gamma_cms_b_data_v1', JSON.stringify({ from: 'b' }));
    migrateLegacyDraft({ siteId: 's', collections: REFS, legacyKeys: ['gamma_cms_b_data_v1'] });
    expect(readDraft('s')!.doc.data).toEqual({ from: 'b' });
    expect(localStorage.getItem('gamma_cms_a_data_v3')).not.toBeNull();
  });

  it('si ya hay borrador nuevo no lo pisa ni borra las claves viejas', () => {
    writeDraft(SITE, { doc: serverDoc(), base: null, dirty: false });
    localStorage.setItem('gamma_cms_x_data_v3', JSON.stringify({ old: true }));
    const r = migrateLegacyDraft({ siteId: SITE, collections: REFS });
    expect(r.reason).toBe('existing-draft');
    expect(readDraft(SITE)!.doc.data).toEqual(serverDoc().data);
    expect(localStorage.getItem('gamma_cms_x_data_v3')).not.toBeNull();
  });

  it('si no puede escribir la clave nueva no borra las viejas', () => {
    localStorage.setItem('gamma_cms_x_data_v3', JSON.stringify({ old: true }));
    const real = localStorage;
    const failing = {
      get length() { return real.length; },
      key: (i: number) => real.key(i),
      getItem: (k: string) => real.getItem(k),
      setItem: (k: string, v: string) => { if (k === 'cms:demo:draft') throw new Error('quota'); real.setItem(k, v); },
      removeItem: (k: string) => real.removeItem(k),
      clear: () => real.clear(),
    } as Storage;
    const r = migrateLegacyDraft({ siteId: SITE, collections: REFS, storage: failing });
    expect(r.reason).toBe('write-failed');
    expect(real.getItem('gamma_cms_x_data_v3')).not.toBeNull();
    expect(real.getItem('cms:demo:migrated')).toBeNull();
  });

  it('nada que migrar → none (y no vuelve a buscar)', () => {
    expect(migrateLegacyDraft({ siteId: SITE, collections: REFS }).reason).toBe('none');
    expect(localStorage.getItem('cms:demo:migrated')).toBe('1');
  });
});

describe('createDraftAutosaver', () => {
  it('debounce de 600 ms tras editar; remoto/guardado escriben al instante; sin escrituras repetidas', () => {
    vi.useFakeTimers();
    const store = createStore({ doc: serverDoc() });
    store.markStartup();
    const onWritten = vi.fn();
    const saver = createDraftAutosaver({ store, siteId: SITE, intervalMs: 0, onWritten });
    store.set('website.name', 'A');
    store.set('website.name', 'B');
    vi.advanceTimersByTime(599);
    expect(readDraft(SITE)).toBeNull();
    vi.advanceTimersByTime(1);
    expect(readDraft(SITE)!.doc.data).toEqual({ website: { name: 'B' } });
    expect(readDraft(SITE)!.dirty).toBe(true);
    expect(onWritten).toHaveBeenCalledTimes(1);
    expect(saver.flush()).toBe(false); // nada cambió
    store.setMeta({ syncedSnapshot: store.snapshot() });
    store.notify('saved');
    expect(readDraft(SITE)).toBeNull(); // sin cambios pendientes no queda copia del documento en el navegador
    saver.dispose();
    store.set('website.name', 'C');
    vi.advanceTimersByTime(1000);
    expect(readDraft(SITE)).toBeNull();
  });

  it('guarda el editor abierto, escribe en pagehide y avisa cuota y otra pestaña una sola vez', () => {
    const store = createStore({ doc: serverDoc() });
    store.markStartup();
    let entry: unknown = { slug: 'products', data: { name: 'sin aplicar' } };
    const onOtherTab = vi.fn();
    const saver = createDraftAutosaver({ store, siteId: SITE, intervalMs: 0, getEntry: () => entry, onOtherTab });
    window.dispatchEvent(new Event('pagehide'));
    expect(readEntry(SITE)).toEqual(entry);
    entry = null;
    saver.flush();
    expect(readEntry(SITE)).toBeNull();
    for (let i = 0; i < 2; i++) window.dispatchEvent(new StorageEvent('storage', { key: 'cms:demo:draft' }));
    expect(onOtherTab).toHaveBeenCalledTimes(1);
    saver.dispose();

    const onQuotaError = vi.fn();
    const full = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem() {}, key: () => null, length: 0, clear() {} } as unknown as Storage;
    const s2 = createDraftAutosaver({ store, siteId: SITE, intervalMs: 0, storage: full, onQuotaError, listenWindow: false });
    store.notify('remote');
    store.set('website.name', 'x');
    s2.flush();
    expect(onQuotaError).toHaveBeenCalledTimes(1);
    s2.dispose();
  });

  it('sin getEntry no pisa el borrador que escribe el editor abierto', () => {
    const store = createStore({ doc: serverDoc() });
    store.markStartup();
    const entry = { v: 1, scope: 'products', isNew: false, values: { name: 'tipeado' } };
    writeEntry(SITE, entry);
    const saver = createDraftAutosaver({ store, siteId: SITE, intervalMs: 0, listenWindow: false });
    saver.flush();
    expect(readEntry(SITE)).toEqual(entry);
    store.set('website.name', 'x');
    saver.flush();
    expect(readEntry(SITE)).toEqual(entry);
    saver.dispose();
  });

  it('intervalo periódico cubre cambios sin evento (p. ej. subidas)', () => {
    vi.useFakeTimers();
    const store = createStore({ doc: serverDoc() });
    store.markStartup();
    const saver = createDraftAutosaver({ store, siteId: SITE, intervalMs: 5000, listenWindow: false });
    (store.doc.data.website as Record<string, unknown>).name = 'mutado sin notify';
    vi.advanceTimersByTime(5000);
    expect(readDraft(SITE)!.doc.data).toEqual({ website: { name: 'mutado sin notify' } });
    saver.dispose();
  });
});
