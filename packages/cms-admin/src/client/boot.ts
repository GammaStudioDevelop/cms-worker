/**
 * Arranque del cliente del panel. CmsLayout lo ejecuta una sola vez (script bundleado); como el sitio usa el
 * ClientRouter de Astro, cada pestaña es una página que se monta en `astro:page-load`:
 *
 * 1. lee los datos de la página (`#cms-boot-data`) y redirige hashes viejos (`#guestLists` -> página);
 * 2. crea store + sync + borrador + deploy (o retoma la sesión que dejó la página anterior);
 * 3. conecta la barra superior, el menú, los contadores y la modal de deploy;
 * 4. monta la vista registrada para `tab.type` (`registerView`, client/api.ts).
 * Al irse (`astro:before-swap`) escribe el borrador, desmonta la vista y deja la sesión para la siguiente.
 */
import { setBusyIcon } from './dom';
import type { CmsConfig, TabConfig } from '../config/types.ts';
import { matchesFilter, matchesViewFilter } from './collections';
import { createEmptyState, getView, label, registerView, tabHref, type CmsToolbarRefs, type CmsViewContext } from './api';
import { bindDeployUi, createDeploy, type CmsDeploy } from './deploy';
import { clearAllLocal, createDraftAutosaver } from './draft';
import { getEditingItemId } from './editor';
import { adminFetch, configureAdminFetch } from './http';
import { enter, pulse, revealWords } from './motion';
import { getPath } from './paths';
import { createImageServices } from './images';
import { todayISO } from './format';
import { createWorkTracker, DEFAULT_HANDOFF_HEADER, installSessionHandoff, type CmsSession, type WorkTracker } from './session';
import { createStore, type CmsStore } from './store';
import { createSync, type CmsSync } from './sync';
import { cmsConfirm } from './ui/confirm';
import { showToast } from './ui/toast';
import { createWidgetContext } from './viewKit';

export { registerView, getView };

// Cada módulo de `views/` se registra solo al importarse: agregar una vista no toca el shell.
import.meta.glob('./views/*.ts', { eager: true });

export interface BootData {
  v: 1;
  /** Slug de la pestaña de esta página. */
  tab: string;
  config: Omit<CmsConfig, 'theme'> & { theme?: CmsConfig['theme'] };
  /** `{ data, collections }` del adaptador (SSR) o null (se pide `GET /data`). */
  initial: unknown;
}

/** Lee `<script type="application/json" id="cms-boot-data">`; null si la página no es del panel. */
export function readBootData(doc: Document = document): BootData | null {
  const el = doc.getElementById('cms-boot-data');
  if (!el?.textContent) return null;
  try {
    const data = JSON.parse(el.textContent) as BootData;
    return data && data.v === 1 && data.config && Array.isArray(data.config.tabs) ? data : null;
  } catch {
    return null;
  }
}

// --- Hash heredado ------------------------------------------------------------------------------

/**
 * `#guestLists` -> `/admin/cms/guestLists` (decisión P8: los favoritos viejos no se rompen).
 * Devuelve la URL de destino, o null si el hash no es el de otra pestaña.
 */
export function legacyHashTarget(config: Pick<CmsConfig, 'site' | 'tabs'>, currentSlug: string, hash: string): string | null {
  const slug = hash.replace(/^#\/?/, '');
  if (!slug || slug === currentSlug) return null;
  const target = config.tabs.find((t) => t.slug === slug);
  return target ? tabHref(config, target) : null;
}

/** Aplica la redirección del hash. true = se está navegando (no montar esta página). */
export function redirectLegacyHash(
  config: Pick<CmsConfig, 'site' | 'tabs'>,
  currentSlug: string,
  loc: Pick<Location, 'hash' | 'replace'> = location,
): boolean {
  const target = legacyHashTarget(config, currentSlug, loc.hash);
  if (!target) return false;
  loc.replace(target);
  return true;
}

// --- Contadores ---------------------------------------------------------------------------------

/**
 * Cantidad de entradas de una pestaña (null si no aplica o todavía no hay datos). No crea nada en el documento.
 * Usa los mismos filtros que la grilla (`collections.ts`): un campo ausente cuenta como `false` en `equals: false`.
 * Las pestañas `view` necesitan `config` para ubicar la colección de origen.
 */
export function countFor(
  tab: TabConfig,
  store: CmsStore,
  config?: Pick<CmsConfig, 'site' | 'tabs'>,
  remote?: Readonly<Record<string, number>>,
): number | null {
  if (tab.type === 'extension') return remote && Number.isInteger(remote[tab.slug]) ? remote[tab.slug]! : null;
  if (tab.type === 'collection') {
    const list = store.doc.collections[tab.collection]?.[tab.listKey];
    if (!Array.isArray(list)) return null;
    const filter = tab.filter;
    return filter ? list.filter((item) => matchesFilter(item, filter)).length : list.length;
  }
  if (tab.type === 'view') {
    const source = config?.tabs.find((t) => t.slug === tab.of);
    if (!config || source?.type !== 'collection') return null;
    const list = store.doc.collections[source.collection]?.[source.listKey];
    if (!Array.isArray(list)) return null;
    const today = todayISO(config.site.timeZone);
    return list.filter((item) => matchesViewFilter(item, tab.filter, source, store.doc.data, today)).length;
  }
  if (tab.type === 'object_list') {
    const list = store.get(tab.rootKey);
    return Array.isArray(list) ? list.length : null;
  }
  return null;
}

/**
 * Número que sale de la respuesta de un pedido (`count.endpoint`): con `path` se toma ese valor ("trash", "stats.total"),
 * sin `path` la respuesta entera. Lista = su largo; entero >= 0 = ese número; otra cosa = null (sin número).
 */
export function readRemoteCount(body: unknown, path?: string): number | null {
  const value = path ? getPath(body, path) : body;
  if (Array.isArray(value)) return value.length;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

const cleanCounts = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    for (const [k, n] of Object.entries(v)) if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out[k] = n;
  }
  return out;
};

/** Escribe un número en el badge del menú lateral. null lo deja pendiente. */
export function setCountEl(slug: string, count: number | null, doc: Document = document): void {
  const safe = slug.replace(/["\\]/g, '');
  for (const el of doc.querySelectorAll<HTMLElement>(`[data-cms-count="${safe}"]`)) {
    if (count === null) continue;
    const next = String(count);
    // Pulso solo cuando el número CAMBIA (no la primera vez que aparece).
    const changed = !el.classList.contains('hidden') && el.textContent !== next;
    el.textContent = next;
    el.classList.remove('hidden');
    if (changed) enter(el, 'pop');
  }
}

// --- Página -------------------------------------------------------------------------------------

export interface PageController {
  readonly store: CmsStore;
  readonly sync: CmsSync;
  readonly deploy: CmsDeploy;
  readonly work: WorkTracker;
  /** Números del menú que salen del sitio (viajan a la página siguiente en la sesión). */
  exportCounts(): Record<string, number>;
  /** Vuelve a pedir los números remotos (todos, o solo los de `slugs`). */
  refreshCounts(slugs?: string[]): Promise<void>;
  dispose(): void;
}

export interface MountOptions {
  /** Sesión que dejó la página anterior (null = arranque desde cero). */
  session?: CmsSession | null;
  doc?: Document;
  storage?: Storage | null;
}

function toolbarRefs(doc: Document): CmsToolbarRefs {
  const q = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  return {
    title: q('cms-view-title'),
    searchWrap: q('cms-search-wrap'),
    searchInput: q<HTMLInputElement>('cms-search'),
    clearSearch: q<HTMLButtonElement>('cms-search-clear'),
    addButton: q<HTMLButtonElement>('cms-btn-add'),
  };
}

/** Monta una página del panel. Devuelve el controlador (`dispose` deshace todo). */
export function mountPage(data: BootData, opts: MountOptions = {}): PageController {
  const doc = opts.doc ?? document;
  const config = data.config as CmsConfig;
  const tab = config.tabs.find((t) => t.slug === data.tab) ?? config.tabs[0]!;
  const { site } = config;
  const session = opts.session ?? null;
  const ac = new AbortController();
  const { signal } = ac;
  let accessWarned = false;

  configureAdminFetch({
    base: site.apiBase,
    onAccessExpired: () => {
      if (accessWarned) return;
      accessWarned = true;
      showToast('Tu sesión venció. Recargá la página para volver a ingresar (tus cambios quedan en este navegador).', 'error', 0);
    },
  });

  // Números del menú que se piden al sitio (extensiones con `count`): se guardan para no pedirlos en cada página.
  const remoteCounts = cleanCounts(session?.extra.counts);
  const countTabs = config.tabs.filter((t) => t.type === 'extension' && t.count);
  const setRemoteCount = (slug: string, n: number) => {
    remoteCounts[slug] = n;
    setCountEl(slug, n, doc);
  };
  const refreshCounts = async (slugs?: string[]): Promise<void> => {
    await Promise.all(
      countTabs
        .filter((t) => !slugs || slugs.includes(t.slug))
        .map(async (t) => {
          if (t.type !== 'extension' || !t.count) return;
          try {
            const body = await adminFetch<unknown>(t.count.endpoint, { signal });
            const n = readRemoteCount(body, t.count.path);
            if (n !== null && !signal.aborted) setRemoteCount(t.slug, n);
          } catch (err) {
            // Silencioso: el número queda como estaba (o pendiente) y se reintenta en la próxima página.
            if (!signal.aborted) console.warn(`cms-admin: no se pudo obtener el número de "${t.slug}"`, err);
          }
        }),
    );
  };

  const work = createWorkTracker();
  const store = createStore(session ? {} : { doc: isDocLike(data.initial) ? data.initial : null });
  if (session) store.hydrate(session.state, 'session');
  const deploy = createDeploy({
    track: work.track,
    initial: (session?.extra.deploy as Record<string, unknown> | undefined) ?? null,
  });
  const sync = createSync({
    store,
    config,
    work,
    announce: !session,
    storage: opts.storage,
    // Guardar puede mandar ítems a la papelera u otras listas del sitio: se vuelven a pedir los números.
    onSaved: (json) => {
      deploy.noteSaved(json);
      void refreshCounts();
    },
  });

  const setIndicators = () => {
    const dirty = store.refreshDirty();
    const status = doc.getElementById('cms-draft-status');
    if (status) {
      status.classList.toggle('hidden', !dirty);
      status.classList.toggle('flex', dirty);
    }
  };
  const updateCounts = () => {
    for (const t of config.tabs) setCountEl(t.slug, countFor(t, store, config, remoteCounts), doc);
  };

  const autosaver = createDraftAutosaver({
    store,
    siteId: site.id,
    storage: opts.storage,
    onWritten: setIndicators,
    onQuotaError: () => showToast('No hay lugar en este navegador para guardar el borrador. Guardá los cambios cuanto antes.', 'warning', 6000),
    onOtherTab: () => showToast('Este panel está abierto en otra pestaña del navegador: los borradores pueden pisarse.', 'warning', 6000),
  });
  const unsubscribe = store.subscribe(() => {
    setIndicators();
    updateCounts();
  });

  // Arranque: sin sesión se retoma el borrador del navegador y se pide el estado del servidor.
  // Sin datos iniciales ni sesión previa la vista espera el primer GET /data (esqueletos); la promesa resuelve aunque falle.
  let pending: Promise<void> | null = null;
  if (!session) {
    sync.restoreLocal();
    const loading = sync.load().then(
      () => {},
      () => {},
    );
    if (!isDocLike(data.initial)) pending = loading;
  } else if (session.unsettled) {
    void sync.load();
  }
  setIndicators();
  updateCounts();
  void refreshCounts(countTabs.map((t) => t.slug).filter((slug) => remoteCounts[slug] === undefined));

  // --- Barra superior y menú ---
  const on = (el: Element | null, type: string, fn: (e: Event) => void) => el?.addEventListener(type, fn, { signal });
  const sidebar = doc.getElementById('cms-sidebar');
  const overlay = doc.getElementById('cms-sidebar-overlay');
  const menuButton = doc.getElementById('cms-btn-menu');
  const setMenu = (open: boolean) => {
    sidebar?.classList.toggle('-translate-x-full', !open);
    overlay?.classList.toggle('hidden', !open);
    menuButton?.setAttribute('aria-expanded', String(open));
  };
  on(menuButton, 'click', () => setMenu(sidebar?.classList.contains('-translate-x-full') ?? false));
  on(doc.getElementById('cms-btn-close-menu'), 'click', () => setMenu(false));
  on(overlay, 'click', () => setMenu(false));
  on(sidebar, 'click', (e) => {
    if ((e.target as Element | null)?.closest('a')) setMenu(false);
  });
  doc.addEventListener('keydown', (e) => e.key === 'Escape' && setMenu(false), { signal });

  const saveButton = doc.getElementById('cms-btn-save') as HTMLButtonElement | null;
  const saveLabel = doc.getElementById('cms-save-label');
  const saveText = saveLabel?.textContent ?? label(site.labels, 'save');
  on(saveButton, 'click', () => {
    if (saveButton) saveButton.disabled = true;
    setBusyIcon(saveButton, true);
    if (saveLabel) saveLabel.textContent = 'Guardando...';
    const saving = sync.save();
    void saving.then((result) => result.status === 'saved' && pulse(saveButton, { signal }), () => {});
    void saving.finally(() => {
      if (saveButton) saveButton.disabled = false;
      setBusyIcon(saveButton, false);
      if (saveLabel) saveLabel.textContent = saveText;
      setIndicators();
    });
  });
  on(doc.getElementById('cms-btn-reset'), 'click', () => {
    void cmsConfirm({
      title: label(site.labels, 'reset'),
      message: '¿Volver a lo último que se guardó? Perderás los cambios que todavía no guardaste.',
      confirmLabel: label(site.labels, 'reset'),
      destructive: true,
    }).then((ok) => {
      if (!ok) return;
      sync.discardDraft();
      showToast('Volviste a lo último guardado', 'info');
    });
  });
  // Escape limpia el buscador (el input es type="text" para no mostrar la X nativa además de la propia).
  const searchInput = doc.getElementById('cms-search') as HTMLInputElement | null;
  on(searchInput, 'keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Escape' || !searchInput?.value) return;
    e.preventDefault();
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  bindDeployUi({ deploy, signal, locale: site.locale });
  // "Salir": en una compu compartida no debe quedar el documento en el navegador.
  let leaving = false;
  const logout = doc.getElementById('cms-btn-logout');
  on(logout, 'click', (e) => {
    const href = logout?.getAttribute('href');
    if (leaving || !href) return;
    e.preventDefault();
    const go = () => {
      leaving = true;
      autosaver.dispose();
      clearAllLocal(site.id, opts.storage);
      location.assign(href);
    };
    if (!store.refreshDirty()) return go();
    void cmsConfirm({
      title: 'Salir sin guardar',
      message: 'Tenés cambios sin guardar. Si salís, se borran de este navegador.',
      confirmLabel: 'Salir y borrar',
      cancelLabel: 'Volver',
      destructive: true,
    }).then((ok) => ok && go());
  });
  if (site.unsavedWarning) {
    window.addEventListener('beforeunload', (e) => {
      if (!leaving && store.refreshDirty()) e.preventDefault();
    }, { signal });
  }

  // Título de la barra al entrar a la pestaña.
  const viewTitle = doc.getElementById('cms-view-title');
  revealWords(viewTitle?.querySelector<HTMLElement>('span') ?? null, { signal });
  enter(viewTitle?.querySelector('svg'), 'pop', { signal });

  // --- Vista del tipo de pestaña ---
  const root = doc.getElementById('cms-view-root');
  let viewCleanup: (() => void) | void;
  const mountView = getView(tab.type);
  if (root && mountView) {
    for (const el of root.querySelectorAll('[data-cms-placeholder]')) el.remove();
    const ctx: CmsViewContext = {
      config,
      tab,
      root,
      store,
      sync,
      work,
      toolbar: toolbarRefs(doc),
      signal,
      pending,
      setCount: (count, slug = tab.slug) => {
        // El número de una extensión se recuerda: no desaparece al volver a dibujar el menú ni al cambiar de página.
        if (count !== null && config.tabs.find((t) => t.slug === slug)?.type === 'extension') remoteCounts[slug] = count;
        setCountEl(slug, count, doc);
      },
      refreshCounts: () => refreshCounts(),
      fieldContext: createWidgetContext(config, store, createImageServices(config, { getItemId: getEditingItemId })),
      createEmptyState,
    };
    void Promise.resolve()
      .then(() => mountView(ctx))
      .then((cleanup) => {
        viewCleanup = cleanup;
        if (signal.aborted && typeof cleanup === 'function') cleanup();
      })
      .catch((err) => {
        console.error(`cms-admin: falló la vista "${tab.type}"`, err);
        showToast(`No se pudo mostrar la sección "${tab.title}".`, 'error');
      });
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    autosaver.flush();
    if (typeof viewCleanup === 'function') viewCleanup();
    ac.abort();
    unsubscribe();
    autosaver.dispose();
    sync.dispose();
  };

  return { store, sync, deploy, work, exportCounts: () => ({ ...remoteCounts }), refreshCounts, dispose };
}

function isDocLike(v: unknown): v is { data?: Record<string, unknown>; collections?: Record<string, Record<string, unknown>> } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// --- Ciclo de vida con el ClientRouter -----------------------------------------------------------

let current: { controller: PageController; marker: Element; teardownHandoff: () => void } | null = null;
let pendingSession: CmsSession | null = null;
let booted = false;

function startPage(): void {
  const doc = document;
  const marker = doc.getElementById('cms-boot-data');
  if (!marker || current?.marker === marker) return;
  const data = readBootData(doc);
  if (!data) return;
  if (redirectLegacyHash(data.config as CmsConfig, data.tab)) return;

  current?.teardownHandoff();
  current?.controller.dispose();
  const session = pendingSession;
  pendingSession = null;
  const controller = mountPage(data, { session });
  const config = data.config as CmsConfig;
  const teardownHandoff = installSessionHandoff({
    store: controller.store,
    siteId: config.site.id,
    work: controller.work,
    basePath: config.site.basePath,
    // SSR D1: el servidor no vuelve a leer la base si llega este header.
    get handoffHeader() {
      return controller.store.meta.mode === 'd1' ? DEFAULT_HANDOFF_HEADER : false;
    },
    extra: () => ({ deploy: controller.deploy.exportState(), counts: controller.exportCounts() }),
    onWaitingForSave: () => showToast('Esperando a que termine de guardar...', 'info'),
    onLeave: () => controller.dispose(),
    onArrive: (s) => {
      pendingSession = s;
    },
  });
  current = { controller, marker, teardownHandoff };
}

/** Instala el arranque (una vez por carga del documento). Seguro llamarlo de nuevo. */
export function bootCms(): void {
  if (booted) return;
  booted = true;
  document.addEventListener('astro:page-load', startPage);
  if (document.readyState === 'complete') startPage();
}

/** Solo tests. */
export function resetBootForTests(): void {
  current?.teardownHandoff();
  current?.controller.dispose();
  current = null;
  pendingSession = null;
  if (booted) document.removeEventListener('astro:page-load', startPage);
  booted = false;
}
