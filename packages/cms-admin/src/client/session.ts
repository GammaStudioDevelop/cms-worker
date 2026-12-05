/**
 * Sesión compartida entre páginas del panel con el ClientRouter de Astro (View Transitions).
 *
 * Cada pestaña del panel es una página. Al cambiar de pestaña:
 * 1. `astro:before-preparation`: se espera el trabajo en curso con el servidor (las escrituras siempre;
 *    las lecturas hasta un tope) y, si se pidió, la página nueva se pide con el header de traspaso
 *    (`X-Gamma-Cms-Handoff: 1`: en SSR el servidor no vuelve a leer la base). Sin parchear window.fetch.
 * 2. `astro:before-swap`: se deja el estado completo en `window.__GAMMA_CMS_SESSION__` (solo si el destino
 *    es el panel; fuera del panel no queda sesión y al volver se arranca de cero con datos frescos).
 * 3. `astro:after-swap`: la página nueva retoma la sesión (`onArrive`).
 */
import type { CmsStore, StoreState } from './store';

export const SESSION_GLOBAL = '__GAMMA_CMS_SESSION__';
export const DEFAULT_HANDOFF_HEADER = 'X-Gamma-Cms-Handoff';

export interface CmsSession {
  v: 1;
  siteId: string;
  state: StoreState;
  /**
   * true si quedó trabajo sin terminar al irse (pasó el tope de espera): la página nueva no confía en
   * `syncedSnapshot`/`syncedBase` (vienen en null) y vuelve a pedir `/data`.
   */
  unsettled: boolean;
  /** Datos de otras partes del panel (estado del deploy, caché de imágenes, editor abierto...). */
  extra: Record<string, unknown>;
  createdAt: number;
}

type SessionWindow = { [SESSION_GLOBAL]?: CmsSession | null };
const win = (): SessionWindow => (typeof window === 'undefined' ? ({} as SessionWindow) : (window as unknown as SessionWindow));

// --- Trabajo en curso ---------------------------------------------------------------------------

export interface WorkTracker {
  /** Registra una promesa; `write` = cambia algo en el servidor (se espera siempre antes de navegar). */
  track<T>(promise: Promise<T>, opts?: { write?: boolean }): Promise<T>;
  /** Espera las escrituras y, hasta `timeoutMs`, las lecturas. */
  waitForPending(timeoutMs?: number): Promise<void>;
  readonly pending: number;
  readonly pendingWrites: number;
}

export function createWorkTracker(): WorkTracker {
  const work = new Set<Promise<unknown>>();
  const writes = new Set<Promise<unknown>>();
  return {
    track(promise, opts = {}) {
      work.add(promise);
      if (opts.write) writes.add(promise);
      const done = () => {
        work.delete(promise);
        writes.delete(promise);
      };
      promise.then(done, done);
      return promise;
    },
    async waitForPending(timeoutMs = 30000) {
      while (writes.size) await Promise.allSettled([...writes]);
      const deadline = Date.now() + timeoutMs;
      while (work.size && Date.now() < deadline) {
        let t: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.allSettled([...work]),
          new Promise<void>((resolve) => {
            t = setTimeout(resolve, Math.max(0, deadline - Date.now()));
          }),
        ]);
        clearTimeout(t);
      }
    },
    get pending() {
      return work.size;
    },
    get pendingWrites() {
      return writes.size;
    },
  };
}

// --- Sesión -----------------------------------------------------------------------------------

export function createSession(
  store: CmsStore,
  opts: { siteId: string; unsettled?: boolean; extra?: Record<string, unknown> },
): CmsSession {
  const state = store.exportState();
  const unsettled = opts.unsettled === true;
  if (unsettled) {
    state.meta.syncedSnapshot = null;
    state.meta.syncedBase = null;
  }
  const extra = opts.extra ? (JSON.parse(JSON.stringify(opts.extra)) as Record<string, unknown>) : {};
  return { v: 1, siteId: opts.siteId, state, unsettled, extra, createdAt: Date.now() };
}

/** Deja la sesión para la página siguiente (null = borrar). */
export function putSession(session: CmsSession | null): void {
  win()[SESSION_GLOBAL] = session;
}

/** Toma (y borra) la sesión dejada por la página anterior. Ignora la de otro sitio o de otra versión. */
export function takeSession(siteId: string): CmsSession | null {
  const w = win();
  const s = w[SESSION_GLOBAL] ?? null;
  w[SESSION_GLOBAL] = null;
  if (!s || s.v !== 1 || s.siteId !== siteId || !s.state || !s.state.doc) return null;
  return s;
}

export function peekSession(): CmsSession | null {
  return win()[SESSION_GLOBAL] ?? null;
}

// --- Eventos de Astro -----------------------------------------------------------------------

/** Lo que usamos de `TransitionBeforePreparationEvent` (tipado mínimo, sin depender de astro). */
interface BeforePreparationLike extends Event {
  to: URL;
  formData?: FormData;
  loader: () => Promise<void>;
  newDocument: Document;
}
interface BeforeSwapLike extends Event {
  to: URL;
  newDocument: Document;
}

export interface SessionHandoffOptions {
  store: CmsStore;
  siteId: string;
  work: WorkTracker;
  /** Prefijo de las páginas del panel (default `/admin/cms`). */
  basePath?: string;
  /**
   * Header de traspaso al pedir otra página del panel (SSR, p. ej. sitios D1). `false` (default) = el loader de
   * Astro sin cambios (sitios estáticos: no hace falta).
   */
  handoffHeader?: string | false;
  /** Tope para esperar lecturas en curso antes de navegar (default 30 s). */
  waitTimeoutMs?: number;
  /** Datos extra para la sesión (deploy, imágenes, editor abierto...). */
  extra?: () => Record<string, unknown>;
  /** Se va a esperar un guardado antes de navegar (p. ej. toast "Esperando a que termine de guardar…"). */
  onWaitingForSave?: () => void;
  /** Justo antes de dejar la página (antes de crear la sesión): escribir el borrador, desmontar vistas. */
  onLeave?: (info: { toCms: boolean; event: Event }) => void;
  /** La página nueva del panel ya está en el DOM. Default: `store.hydrate(session.state)`. */
  onArrive?: (session: CmsSession | null) => void;
  /** fetch para el loader con header (tests). */
  fetchImpl?: typeof fetch;
}

/** Instala los listeners de navegación. Devuelve la función que los quita. */
export function installSessionHandoff(opts: SessionHandoffOptions): () => void {
  const basePath = (opts.basePath ?? '/admin/cms').replace(/\/+$/, '') || '/';
  const controller = new AbortController();
  const { signal } = controller;
  let installed = true;

  const isCmsUrl = (url: URL) =>
    typeof location !== 'undefined' &&
    url.origin === location.origin &&
    (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`));

  const loadWithHandoff = async (e: BeforePreparationLike, header: string): Promise<boolean> => {
    const doFetch = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    try {
      const res = await doFetch(e.to.href, {
        headers: { [header]: '1', Accept: 'text/html' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || res.redirected || !/text\/html/i.test(type)) return false;
      e.newDocument = new DOMParser().parseFromString(await res.text(), 'text/html');
      return true;
    } catch {
      return false;
    }
  };

  document.addEventListener(
    'astro:before-preparation',
    (ev) => {
      const e = ev as BeforePreparationLike;
      const toCms = isCmsUrl(e.to);
      const load = e.loader;
      e.loader = async () => {
        if (opts.work.pending) {
          if (opts.work.pendingWrites) opts.onWaitingForSave?.();
          await opts.work.waitForPending(opts.waitTimeoutMs);
        }
        if (toCms && opts.handoffHeader && !e.formData && (await loadWithHandoff(e, opts.handoffHeader))) return;
        await load();
      };
    },
    { signal },
  );

  document.addEventListener(
    'astro:before-swap',
    (ev) => {
      const e = ev as BeforeSwapLike;
      const toCms = isCmsUrl(e.to);
      const unsettled = opts.work.pending > 0;
      opts.onLeave?.({ toCms, event: e });
      putSession(toCms ? createSession(opts.store, { siteId: opts.siteId, unsettled, extra: opts.extra?.() }) : null);
      // Fuera del panel no se escucha más: al volver, el boot instala todo de nuevo.
      if (!toCms) teardown();
    },
    { signal },
  );

  document.addEventListener(
    'astro:after-swap',
    () => {
      const session = takeSession(opts.siteId);
      if (opts.onArrive) opts.onArrive(session);
      else if (session) opts.store.hydrate(session.state);
    },
    { signal },
  );

  function teardown() {
    if (!installed) return;
    installed = false;
    controller.abort();
  }
  return teardown;
}
