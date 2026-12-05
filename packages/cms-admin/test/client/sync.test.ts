// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseConfig } from '../../src/config';
import { readDraft, writeDraft } from '../../src/client/draft';
import { configureAdminFetch } from '../../src/client/http';
import { createWorkTracker } from '../../src/client/session';
import { createStore } from '../../src/client/store';
import { collectionRefs, createSync, detectMode, nextId, repairDuplicateIds, type SyncConfig } from '../../src/client/sync';

const fixture = (name: string) => JSON.parse(readFileSync(resolve(process.cwd(), 'test/fixtures/data', name), 'utf8'));
const config = (name: string) => parseConfig(JSON.parse(readFileSync(resolve(process.cwd(), 'fixtures', `${name}.v2.json`), 'utf8'))).config;

const R2_CONFIG = config('motos-accesorios'); // products + accessories, site.id tienda-motos
const D1_CONFIG = config('antiguedades-d1'); // products, site.id tienda-antiguedades

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call { url: string; method: string; body: Record<string, unknown> | null }
function fakeBackend(handler: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(url), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : null };
    calls.push(call);
    return handler(call, calls.length);
  });
  configureAdminFetch({ base: '/api/admin', fetchImpl: fn as unknown as typeof fetch, onAccessExpired: () => {} });
  return calls;
}

/** Documento que el sitio inyecta al abrir (build R2 o SSR D1), a partir de una respuesta de /data. */
function initialDoc(resp: Record<string, any>) {
  const collections: Record<string, unknown> = {};
  for (const k of ['products', 'accessories']) if (resp[k]) collections[k] = structuredClone(resp[k]);
  return { data: structuredClone(resp.data), collections } as never;
}

function setup(cfg: SyncConfig, resp: Record<string, any>, opts: { announce?: boolean } = {}) {
  const store = createStore({ doc: initialDoc(resp) });
  const toast = vi.fn();
  const work = createWorkTracker();
  const sync = createSync({ store, config: cfg, toast, work, announce: opts.announce });
  return { store, toast, work, sync };
}

/**
 * Responde la modal real del panel (cmsConfirm de ui/confirm.ts): sync.ts la usa por defecto.
 * `answers[i]` = true → "Aceptar"; false → "Cancelar". Registra título, mensaje y botón principal.
 */
interface SeenDialog { title: string; message: string; confirmLabel: string; destructive: boolean }
const observers: MutationObserver[] = [];
function answerDialogs(...answers: boolean[]) {
  const seen: SeenDialog[] = [];
  const obs = new MutationObserver(() => {
    const overlay = document.querySelector('[data-cms-dialog]:not([data-answered])') as HTMLElement | null;
    if (!overlay) return;
    overlay.setAttribute('data-answered', '1');
    const ok = overlay.querySelector('[data-action="confirm"]') as HTMLButtonElement;
    seen.push({
      title: overlay.querySelector('h2')?.textContent ?? '',
      message: overlay.querySelector('p')?.textContent ?? '',
      confirmLabel: ok.textContent ?? '',
      destructive: overlay.querySelector('[role="alertdialog"]') !== null,
    });
    const answer = answers.shift() ?? false;
    setTimeout(() => (overlay.querySelector(`[data-action="${answer ? 'confirm' : 'cancel'}"]`) as HTMLButtonElement).click(), 0);
  });
  obs.observe(document.body, { childList: true, subtree: true });
  observers.push(obs);
  return seen;
}

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});
afterEach(() => {
  for (const o of observers.splice(0)) o.disconnect();
});

describe('detección de modo', () => {
  it('auto: dataRev string → d1; si no → r2; capabilities.storage lo fuerza', () => {
    expect(detectMode({ dataRev: 'x' })).toBe('d1');
    expect(detectMode({ rev: 'x' })).toBe('r2');
    expect(detectMode({ dataRev: 5 })).toBe('r2');
    expect(detectMode({ rev: 'x' }, 'd1')).toBe('d1');
    expect(detectMode({ dataRev: 'x' }, 'r2-json')).toBe('r2');
  });

  it('collectionRefs: colecciones del JSON en orden; products siempre presente', () => {
    expect(collectionRefs(R2_CONFIG).map((r) => r.name)).toEqual(['products', 'accessories']);
    expect(collectionRefs({ tabs: [] })).toEqual([{ name: 'products', listKey: 'products', idStrategy: 'uuid' }]);
  });
});

describe('load', () => {
  it('r2: autodetecta por /data, guarda rev y sincroniza', async () => {
    const resp = fixture('r2-data-response.json');
    const calls = fakeBackend(() => json(resp));
    const { store, sync, toast } = setup(R2_CONFIG, resp);
    store.markStartup();
    const r = await sync.load();
    expect(calls[0]!.url).toBe('/api/admin/data');
    expect(r).toMatchObject({ status: 'synced', mode: 'r2' });
    expect(store.meta.syncedBase).toEqual({ rev: 'r2-rev-1', dataRev: '', items: {} });
    expect(store.meta.draftBase).toEqual(store.meta.syncedBase);
    expect(store.doc.collections.accessories).toEqual(resp.accessories);
    expect(store.meta.dirty).toBe(false);
    expect(toast).toHaveBeenCalledWith('Datos al día', 'success');
  });

  it('d1: autodetecta por dataRev y arma la base { id: _rev }', async () => {
    const resp = fixture('d1-data-response.json');
    fakeBackend(() => json(resp));
    const { store, sync } = setup(D1_CONFIG, resp, { announce: false });
    expect((await sync.load()).mode).toBe('d1');
    expect(store.meta.syncedBase).toEqual({ rev: null, dataRev: 'drev-1', items: { p1: 'r1', p2: 'r2' } });
  });

  it('merge: borrador sucio distinto del servidor se conserva (avisa); limpio se reemplaza', async () => {
    const resp = fixture('d1-data-response.json');
    fakeBackend(() => json(resp));
    const site = D1_CONFIG.site.id;
    const local = initialDoc(resp) as any;
    local.collections.products.products[0].price = 999;
    writeDraft(site, { doc: local, base: { rev: null, dataRev: 'drev-0', items: { p1: 'r0' } }, dirty: true });

    const { store, sync, toast } = setup(D1_CONFIG, resp);
    sync.restoreLocal();
    expect((store.doc.collections.products as any).products[0].price).toBe(999);
    expect((await sync.load()).status).toBe('kept-draft');
    expect((store.doc.collections.products as any).products[0].price).toBe(999);
    expect(store.meta.syncedBase!.items).toEqual({ p1: 'r1', p2: 'r2' });
    expect(store.meta.draftBase!.items).toEqual({ p1: 'r0' }); // la base del borrador manda
    expect(store.meta.dirty).toBe(true);
    expect(toast.mock.calls.some(([m]) => String(m).includes('Se recuperaron cambios'))).toBe(true);

    // Borrador no sucio: gana el servidor.
    localStorage.clear();
    writeDraft(site, { doc: local, base: null, dirty: false });
    const b = setup(D1_CONFIG, resp, { announce: false });
    b.sync.restoreLocal();
    expect((await b.sync.load()).status).toBe('synced');
    expect((b.store.doc.collections.products as any).products[0].price).toBe(100);
  });

  it('borrador sucio sin base (versión vieja): base desconocida (d1 versiones vacías)', async () => {
    const resp = fixture('d1-data-response.json');
    fakeBackend(() => json(resp));
    const { store, sync } = setup(D1_CONFIG, resp, { announce: false });
    store.markStartup();
    store.update((d) => ((d.collections.products as any).products[0].name = 'Editado'));
    await sync.load();
    expect(store.meta.draftBase).toEqual({ rev: null, dataRev: '', items: { p1: '', p2: '' } });
  });

  it('migración de claves viejas + recuperación + reparación de duplicados al abrir', () => {
    const resp = fixture('r2-data-response.json');
    const products = structuredClone(resp.products);
    products.products.push(structuredClone(products.products[0])); // doble "Aplicar"
    localStorage.setItem('gamma_cms_sitiob_data_v2', JSON.stringify(resp.data));
    localStorage.setItem('gamma_cms_sitiob_products_v2', JSON.stringify(products));
    const { store, sync, toast } = setup(R2_CONFIG, resp);
    const r = sync.restoreLocal();
    expect(r.migration.migrated).toBe(true);
    expect(r.restored).toBe(true);
    expect(r.repaired).toEqual({ removed: 1, renamed: 0 });
    expect((store.doc.collections.products as any).products).toHaveLength(2);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Había elementos repetidos'), 'warning');
    expect(readDraft(R2_CONFIG.site.id)).not.toBeNull();
  });

  it('sin conexión: sigue con lo local', async () => {
    fakeBackend(() => { throw new TypeError('Failed to fetch'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sync } = setup(R2_CONFIG, fixture('r2-data-response.json'));
    expect((await sync.load()).status).toBe('offline');
    warn.mockRestore();
  });

  it('backend vacío (source empty): conserva el documento local', async () => {
    const resp = fixture('r2-data-response.json');
    fakeBackend(() => json({ success: true, data: null, products: null, source: 'empty' }));
    const { store, sync } = setup(R2_CONFIG, resp);
    expect((await sync.load()).status).toBe('empty');
    expect(store.doc.data).toEqual(resp.data);
  });
});

describe('save', () => {
  it('r2: manda el documento + rev; actualiza rev con la respuesta', async () => {
    const resp = fixture('r2-data-response.json');
    const calls = fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: true, rev: 'r2-rev-2', hasDeployHook: true, redeployTriggered: true, deletedImages: [] })));
    const onSaved = vi.fn();
    const { store, sync, toast } = createSyncWith(R2_CONFIG, resp, { onSaved });
    await sync.load();
    store.update((d) => ((d.collections.products as any).products[0].name = 'Nuevo'));
    const r = await sync.save();
    expect(r.status).toBe('saved');
    const sent = calls.find((c) => c.method === 'POST')!;
    expect(sent.url).toBe('/api/admin/save');
    expect(Object.keys(sent.body!)).toEqual(['data', 'products', 'accessories', 'rev']);
    expect(sent.body!.rev).toBe('r2-rev-1');
    expect(store.meta.syncedBase!.rev).toBe('r2-rev-2');
    expect(store.meta.draftBase!.rev).toBe('r2-rev-2');
    expect(store.meta.dirty).toBe(false);
    expect(toast).toHaveBeenCalledWith('Guardado. Se está publicando en la web (tarda 1 o 2 minutos).', 'success');
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ rev: 'r2-rev-2' }), 'r2');
  });

  it('d1: manda knownProducts/dataRev de la base y la actualiza con revs/dataRev', async () => {
    const resp = fixture('d1-data-response.json');
    const calls = fakeBackend((c) =>
      c.method === 'GET'
        ? json(resp)
        : json({ success: true, revs: { p1: 'r1b' }, dataRev: 'drev-2', dataSkipped: false, siteChanged: false, stats: { created: 0, updated: 1, deleted: 1 } }),
    );
    const { store, sync, toast } = setup(D1_CONFIG, resp, { announce: false });
    await sync.load();
    store.update((d) => {
      const list = (d.collections.products as any).products;
      list[0].price = 150;
      list.splice(1, 1);
    });
    expect((await sync.save()).status).toBe('saved');
    const body = calls.find((c) => c.method === 'POST')!.body!;
    expect(body.knownProducts).toEqual({ p1: 'r1', p2: 'r2' });
    expect(body.dataRev).toBe('drev-1');
    expect(body.force).toBe(false);
    expect(store.meta.syncedBase).toEqual({ rev: null, dataRev: 'drev-2', items: { p1: 'r1b' } });
    expect(toast).toHaveBeenCalledWith('Guardado y publicado al instante (0 nuevos, 1 editados, 1 a la papelera)', 'success');
  });

  it('d1: dataSkipped conserva el dataRev anterior y resincroniza', async () => {
    const resp = fixture('d1-data-response.json');
    const calls = fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: true, revs: {}, dataRev: 'otro', dataSkipped: true, stats: null })));
    const { store, sync, toast, work } = setup(D1_CONFIG, resp, { announce: false });
    await sync.load();
    store.set('website.name', 'x');
    await sync.save();
    await work.waitForPending();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
    expect(toast.mock.calls.some(([m]) => String(m).includes('se conservó'))).toBe(true);
  });

  it('modo desconocido al guardar: lo detecta con /data sin pisar el borrador', async () => {
    const resp = fixture('d1-data-response.json');
    const calls = fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: true, revs: {}, dataRev: 'd2', siteChanged: false })));
    const { store, sync } = setup(D1_CONFIG, resp, { announce: false });
    store.set('website.name', 'Sin cargar');
    await sync.save();
    const body = calls.find((c) => c.method === 'POST')!.body!;
    expect((body.data as any).website.name).toBe('Sin cargar');
    expect(body.knownProducts).toEqual({ p1: '', p2: '' }); // base desconocida, como el panel D1 actual
    expect(body.dataRev).toBe('');
  });

  describe('conflicto 409', () => {
    it('r2: pregunta con cmsConfirm; "Guardar mi versión" reenvía con force', async () => {
      const resp = fixture('r2-data-response.json');
      const calls = fakeBackend((c, n) => {
        if (c.method === 'GET') return json(resp);
        return c.body!.force ? json({ success: true, rev: 'r3', hasDeployHook: false }) : json({ success: false, code: 'conflict', currentRev: 'r9', error: 'conflict' }, 409);
      });
      const seen = answerDialogs(true);
      const { sync, store } = setup(R2_CONFIG, resp, { announce: false });
      await sync.load();
      store.set('website.name', 'mío');
      expect((await sync.save()).status).toBe('saved');
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ destructive: true, confirmLabel: 'Guardar mi versión' });
      const posts = calls.filter((c) => c.method === 'POST');
      expect(posts.map((p) => p.body!.force)).toEqual([undefined, true]);
      expect(posts[1]!.body!.rev).toBe('r2-rev-1');
      expect(store.meta.syncedBase!.rev).toBe('r3');
    });

    it('r2: "No guardar" + "Conservar mis cambios" no pierde el borrador', async () => {
      const resp = fixture('r2-data-response.json');
      fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: false, code: 'conflict', currentRev: 'r9' }, 409)));
      const seen = answerDialogs(false, false);
      const { sync, store, toast } = setup(R2_CONFIG, resp, { announce: false });
      const saver = (await import('../../src/client/draft')).createDraftAutosaver({ store, siteId: R2_CONFIG.site.id, intervalMs: 0, listenWindow: false });
      await sync.load();
      store.set('website.name', 'mío');
      const r = await sync.save();
      expect(r).toMatchObject({ status: 'conflict', choice: 'keep' });
      expect(seen.map((d) => d.confirmLabel)).toEqual(['Guardar mi versión', 'Traer la última versión']);
      expect(store.get('website.name')).toBe('mío');
      expect(store.meta.dirty).toBe(true);
      saver.flush();
      expect((readDraft(R2_CONFIG.site.id)!.doc.data as any).website.name).toBe('mío');
      expect(toast).toHaveBeenCalledWith('No se guardó nada. Tus cambios siguen en este navegador.', 'warning');
      saver.dispose();
    });

    it('d1: lista los conflictos; "Traer la última versión" recarga y deja respaldo del borrador', async () => {
      const resp = fixture('d1-data-response.json');
      const remote2 = structuredClone(resp);
      remote2.products.products[0].name = 'Editado en otro lado';
      remote2.products.products[0]._rev = 'r1x';
      let gets = 0;
      fakeBackend((c) => {
        if (c.method === 'GET') return json(++gets === 1 ? resp : remote2);
        return json({ success: false, code: 'conflict', conflicts: [{ id: 'p1', name: 'Silla Thonet', reason: 'edited' }], dataConflict: true }, 409);
      });
      const seen = answerDialogs(false, true);
      const site = D1_CONFIG.site.id;
      const { sync, store } = setup(D1_CONFIG, resp, { announce: false });
      const { createDraftAutosaver } = await import('../../src/client/draft');
      const saver = createDraftAutosaver({ store, siteId: site, intervalMs: 0, listenWindow: false });
      await sync.load();
      store.update((d) => ((d.collections.products as any).products[0].price = 1));
      saver.flush();
      const r = await sync.save();
      expect(r).toMatchObject({ status: 'conflict', choice: 'reload' });
      const msg = seen[0]!.message;
      expect(msg).toContain('• Silla Thonet (editado)');
      expect(msg).toContain('Configuración del sitio');
      expect((store.doc.collections.products as any).products[0].name).toBe('Editado en otro lado');
      expect(store.meta.draftBase!.items.p1).toBe('r1x');
      expect(store.meta.dirty).toBe(false);
      const backup = JSON.parse(localStorage.getItem(`cms:${site}:backup`)!);
      expect(backup.doc.collections.products.products[0].price).toBe(1);
      saver.dispose();
    });

    it('d1: pisar y que se cruce otro guardado (concurrent) → error, borrador intacto', async () => {
      const resp = fixture('d1-data-response.json');
      fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: false, code: 'conflict', conflicts: [], dataConflict: false, concurrent: true }, 409)));
      const seen = answerDialogs(true);
      const { sync, store, toast } = setup(D1_CONFIG, resp, { announce: false });
      await sync.load();
      store.set('website.name', 'mío');
      expect(await sync.save()).toMatchObject({ status: 'conflict', choice: 'overwrite-failed' });
      expect(seen[0]!.message).toContain('Otro guardado se cruzó');
      expect(store.get('website.name')).toBe('mío');
      expect(toast.mock.calls.at(-1)![1]).toBe('error');
    });
  });

  it('400 duplicate_id: avisa con los ids y no marca guardado', async () => {
    const resp = fixture('r2-data-response.json');
    fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: false, code: 'duplicate_id', error: 'IDs repetidos en products: m-1', ids: ['m-1'] }, 400)));
    const { sync, store, toast } = setup(R2_CONFIG, resp, { announce: false });
    await sync.load();
    store.set('website.name', 'x');
    expect(await sync.save()).toMatchObject({ status: 'error', code: 'duplicate_id' });
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('(m-1)'), 'error');
    expect(store.meta.dirty).toBe(true);
  });

  it('repara ids repetidos (doble "Aplicar") antes de mandar', async () => {
    const resp = fixture('d1-data-response.json');
    const calls = fakeBackend((c) => (c.method === 'GET' ? json(resp) : json({ success: true, revs: {}, dataRev: 'd', siteChanged: false })));
    const { sync, store } = setup(D1_CONFIG, resp, { announce: false });
    await sync.load();
    store.update((d) => {
      const list = (d.collections.products as any).products;
      list.push(structuredClone(list[0])); // copia idéntica
      list.push({ ...structuredClone(list[1]), name: 'Lámpara editada' }); // copia con cambios
    });
    const r = await sync.save();
    expect(r.repaired).toEqual({ removed: 1, renamed: 1 });
    const sent = (calls.find((c) => c.method === 'POST')!.body!.products as any).products;
    const ids = sent.map((p: any) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(sent.at(-1)).not.toHaveProperty('_rev');
    expect(sent.at(-1).name).toBe('Lámpara editada');
  });

  it('sin conexión: no pierde nada y avisa', async () => {
    const resp = fixture('r2-data-response.json');
    fakeBackend((c) => {
      if (c.method === 'GET') return json(resp);
      throw new TypeError('Failed to fetch');
    });
    const { sync, store, toast } = setup(R2_CONFIG, resp, { announce: false });
    await sync.load();
    store.set('website.name', 'offline');
    expect((await sync.save()).status).toBe('offline');
    expect(store.get('website.name')).toBe('offline');
    expect(toast.mock.calls.at(-1)![1]).toBe('warning');
  });

  it('el guardado se registra como escritura (la navegación lo espera) y no se pisa con uno simultáneo', async () => {
    const resp = fixture('r2-data-response.json');
    let release!: () => void;
    fakeBackend(async (c) => {
      if (c.method === 'GET') return json(resp);
      await new Promise<void>((r) => (release = r));
      return json({ success: true, rev: 'x', hasDeployHook: true, redeployTriggered: true });
    });
    const { sync, work } = setup(R2_CONFIG, resp, { announce: false });
    await sync.load();
    const p = sync.save();
    await Promise.resolve();
    expect(work.pendingWrites).toBe(1);
    expect((await sync.save()).status).toBe('busy');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    expect((await p).status).toBe('saved');
  });
});

describe('Restablecer y cambios puntuales', () => {
  it('discardDraft vuelve a lo sincronizado y borra el borrador local', async () => {
    const resp = fixture('r2-data-response.json');
    fakeBackend(() => json(resp));
    const { store, sync } = setup(R2_CONFIG, resp, { announce: false });
    await sync.load();
    store.set('website.name', 'cambio');
    writeDraft(R2_CONFIG.site.id, { doc: store.doc, base: null, dirty: true });
    sync.discardDraft();
    expect(store.get('website.name')).toBe(resp.data.website.name);
    expect(readDraft(R2_CONFIG.site.id)).toBeNull();
    expect(store.meta.dirty).toBe(false);
  });

  it('applyServerChange y rememberServerItem actualizan snapshot y bases solo si corresponde', async () => {
    const resp = fixture('d1-data-response.json');
    fakeBackend(() => json(resp));
    const { store, sync } = setup(D1_CONFIG, resp, { announce: false });
    await sync.load();
    sync.applyServerChange(() => ((store.doc.collections.products as any).products[0].hidden = false));
    expect(store.meta.dirty).toBe(false);
    sync.rememberServerItem({ id: 'p1', _rev: 'r1-new' }, 'r1');
    expect(store.meta.draftBase!.items.p1).toBe('r1-new');
    sync.rememberServerItem({ id: 'p2', _rev: 'r2-new' }, 'otra');
    expect(store.meta.draftBase!.items.p2).toBe('r2');
  });
});

describe('repairDuplicateIds / nextId', () => {
  it('increment usa máximo + 1 (número si la lista usa números)', () => {
    expect(nextId([{ id: 3 }, { id: 7 }], 'increment')).toBe(8);
    expect(nextId([{ id: '3' }], 'increment')).toBe('4');
    expect(nextId([], 'uuid')).toMatch(/^[0-9a-f-]{36}$/);
    const doc = { data: {}, collections: { products: { products: [{ id: 1, a: 1 }, { id: 1, a: 2 }, { id: 2 }] } } };
    expect(repairDuplicateIds(doc, [{ name: 'products', listKey: 'products', idStrategy: 'increment' }])).toEqual({ removed: 0, renamed: 1 });
    expect(doc.collections.products.products.map((p) => p.id)).toEqual([1, 3, 2]);
  });
});

function createSyncWith(cfg: SyncConfig, resp: Record<string, any>, extra: { onSaved?: (...a: any[]) => void }) {
  const store = createStore({ doc: initialDoc(resp) });
  const toast = vi.fn();
  const sync = createSync({ store, config: cfg, toast, announce: false, onSaved: extra.onSaved });
  return { store, toast, sync };
}
