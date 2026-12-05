// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_GLOBAL,
  createSession,
  createWorkTracker,
  installSessionHandoff,
  peekSession,
  putSession,
  takeSession,
} from '../../src/client/session';
import { createStore } from '../../src/client/store';

const SITE = 'demo';
const origin = () => location.origin;
const makeStore = () => {
  const store = createStore({ doc: { data: { website: { name: 'Demo' } }, collections: { products: { products: [{ id: 'p1', _rev: 'r1' }] } } } });
  store.setMeta({
    mode: 'd1',
    syncedSnapshot: store.snapshot(),
    syncedBase: { rev: null, dataRev: 'd', items: { p1: 'r1' } },
    draftBase: { rev: null, dataRev: 'd', items: { p1: 'r1' } },
  });
  return store;
};

/** Simula los eventos del ClientRouter de Astro. */
async function navigate(to: string, opts: { loader?: () => Promise<void>; formData?: FormData } = {}) {
  const url = new URL(to, origin());
  const loader = opts.loader ?? vi.fn(async () => {});
  const prep = Object.assign(new Event('astro:before-preparation', { cancelable: true }), {
    to: url,
    from: new URL(location.href),
    loader,
    formData: opts.formData,
    newDocument: document,
  });
  document.dispatchEvent(prep);
  await prep.loader();
  const newDocument = document.implementation.createHTMLDocument('next');
  document.dispatchEvent(Object.assign(new Event('astro:before-swap'), { to: url, newDocument: prep.newDocument ?? newDocument }));
  document.dispatchEvent(new Event('astro:after-swap'));
  return { prep, loader };
}

afterEach(() => putSession(null));

describe('WorkTracker', () => {
  it('espera escrituras siempre y lecturas hasta el tope', async () => {
    const work = createWorkTracker();
    let resolveWrite!: () => void;
    const write = work.track(new Promise<void>((r) => (resolveWrite = r)), { write: true });
    work.track(new Promise(() => {})); // lectura colgada
    expect(work.pending).toBe(2);
    expect(work.pendingWrites).toBe(1);
    setTimeout(resolveWrite, 5);
    const t0 = Date.now();
    await work.waitForPending(30);
    await write;
    expect(work.pendingWrites).toBe(0);
    expect(work.pending).toBe(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25);
  });
});

describe('createSession / takeSession', () => {
  it('copia profunda; unsettled descarta lo sincronizado; take la consume una vez; otro sitio = null', () => {
    const store = makeStore();
    const s = createSession(store, { siteId: SITE, unsettled: true, extra: { deploy: { ok: true } } });
    store.set('website.name', 'después');
    expect((s.state.doc.data.website as { name: string }).name).toBe('Demo');
    expect(s.state.meta.syncedSnapshot).toBeNull();
    expect(s.state.meta.syncedBase).toBeNull();
    expect(s.state.meta.draftBase).toEqual({ rev: null, dataRev: 'd', items: { p1: 'r1' } });
    putSession(s);
    expect((window as unknown as Record<string, unknown>)[SESSION_GLOBAL]).toBe(s);
    expect(takeSession('otro')).toBeNull();
    putSession(s);
    expect(takeSession(SITE)?.extra).toEqual({ deploy: { ok: true } });
    expect(takeSession(SITE)).toBeNull();
  });
});

describe('installSessionHandoff (eventos astro:*)', () => {
  it('entre pestañas del panel: espera el guardado, deja la sesión y la página nueva la retoma', async () => {
    const store = makeStore();
    const work = createWorkTracker();
    const onLeave = vi.fn();
    const onWaitingForSave = vi.fn();
    const arrived = vi.fn();
    const teardown = installSessionHandoff({ store, siteId: SITE, work, onLeave, onWaitingForSave, onArrive: arrived, extra: () => ({ entryWasOpen: true }) });

    let finishSave!: () => void;
    let saved = false;
    work.track(new Promise<void>((r) => (finishSave = r)).then(() => { saved = true; }), { write: true });
    store.set('website.name', 'Editado en la pestaña 1');
    const loader = vi.fn(async () => {
      expect(saved).toBe(true); // la página nueva se pide después del guardado
    });
    setTimeout(finishSave, 5);
    await navigate('/admin/cms/genInfo', { loader });

    expect(onWaitingForSave).toHaveBeenCalled();
    expect(loader).toHaveBeenCalled();
    expect(onLeave).toHaveBeenCalledWith(expect.objectContaining({ toCms: true }));
    const session = arrived.mock.calls[0]![0];
    expect(session.siteId).toBe(SITE);
    expect(session.unsettled).toBe(false);
    expect(session.extra).toEqual({ entryWasOpen: true });
    expect((session.state.doc.data.website as { name: string }).name).toBe('Editado en la pestaña 1');
    expect(peekSession()).toBeNull(); // consumida
    teardown();
  });

  it('sin onArrive hidrata el store; navegar dos veces seguidas conserva el estado', async () => {
    const store = makeStore();
    const work = createWorkTracker();
    const teardown = installSessionHandoff({ store, siteId: SITE, work });
    store.set('website.name', 'v1');
    const hydrate = vi.spyOn(store, 'hydrate');
    await navigate('/admin/cms/a');
    await navigate('/admin/cms');
    expect(hydrate).toHaveBeenCalledTimes(2);
    expect(store.get('website.name')).toBe('v1');
    expect(store.meta.draftBase?.items).toEqual({ p1: 'r1' });
    teardown();
  });

  it('salir del panel: no deja sesión y deja de escuchar (se limpia)', async () => {
    const store = makeStore();
    const work = createWorkTracker();
    const onLeave = vi.fn();
    const onArrive = vi.fn();
    installSessionHandoff({ store, siteId: SITE, work, onLeave, onArrive });
    await navigate('/');
    expect(onLeave).toHaveBeenCalledWith(expect.objectContaining({ toCms: false }));
    expect(peekSession()).toBeNull();
    onLeave.mockClear();
    onArrive.mockClear();
    await navigate('/admin/cms/a');
    expect(onLeave).not.toHaveBeenCalled();
    expect(onArrive).not.toHaveBeenCalled();
  });

  it('lectura colgada al irse → sesión unsettled (la página nueva vuelve a pedir /data)', async () => {
    const store = makeStore();
    const work = createWorkTracker();
    const onArrive = vi.fn();
    const teardown = installSessionHandoff({ store, siteId: SITE, work, onArrive, waitTimeoutMs: 5 });
    work.track(new Promise(() => {}));
    await navigate('/admin/cms/x');
    const s = onArrive.mock.calls[0]![0];
    expect(s.unsettled).toBe(true);
    expect(s.state.meta.syncedSnapshot).toBeNull();
    teardown();
  });

  it('handoffHeader: pide la página con X-Gamma-Cms-Handoff sin usar el loader de Astro; si no es HTML, cae al loader', async () => {
    const store = makeStore();
    const work = createWorkTracker();
    const fetchImpl = vi.fn(async () => new Response('<html><body><main id="next">ok</main></body></html>', { headers: { 'content-type': 'text/html' } }));
    const teardown = installSessionHandoff({ store, siteId: SITE, work, handoffHeader: 'X-Gamma-Cms-Handoff', fetchImpl: fetchImpl as unknown as typeof fetch, onArrive: () => {} });
    const { prep, loader } = await navigate('/admin/cms/genInfo');
    expect(loader).not.toHaveBeenCalled();
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect(new Headers(init.headers).get('X-Gamma-Cms-Handoff')).toBe('1');
    expect(prep.newDocument.getElementById('next')?.textContent).toBe('ok');

    fetchImpl.mockImplementationOnce(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
    const second = await navigate('/admin/cms/otra');
    expect(second.loader).toHaveBeenCalled();
    // Fuera del panel nunca lleva el header.
    fetchImpl.mockClear();
    const out = await navigate('/');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(out.loader).toHaveBeenCalled();
    teardown();
  });
});
