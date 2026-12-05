/**
 * Extensiones: pestañas propias del sitio que el panel monta (`type: "extension"`).
 *
 * Un sitio registra cada extensión en dos lugares:
 *
 * 1. Servidor (build): `defineExtensions({ nombre: { component } })` con el componente Astro que dibuja el marcado.
 *    Se pasa a `<CmsPage extensions={...} />`; `assertExtensions` falla el build si una pestaña del JSON no existe.
 * 2. Cliente: el componente incluye un `<script>` que importa su módulo y llama `registerExtension('nombre', mount)`.
 *    Como el script vive en el componente, solo se carga en la página de esa pestaña.
 *
 * `mount(root, ctx)` recibe el contenedor y un contexto con la API segura del panel (`CmsExtensionContext`) y
 * puede devolver una función de limpieza: el shell la llama al navegar (`astro:before-swap`).
 * Este módulo no toca el DOM al importarse: sirve en el servidor y en el navegador.
 */
import type { CmsConfig, ExtensionTab } from './config/types.ts';
import type { adminFetch, describeError } from './client/http';
import type { cmsAlert, cmsConfirm, cmsPrompt } from './client/ui/confirm';
import type { showToast } from './client/ui/toast';
import type * as dom from './client/dom';
import type { formatCurrency, formatDate, formatDateTime, todayISO } from './client/format';

/** Componente Astro (o cualquier función de renderizado) de la extensión. */
export type ExtensionComponent = (...args: never[]) => unknown;

export interface ExtensionDefinition {
  /** Marcado de la pestaña. Recibe `tab` (la pestaña del JSON) y `options` (su `options`). */
  component: ExtensionComponent;
}

export type ExtensionDefinitions = Readonly<Record<string, ExtensionDefinition>>;

const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** Valida y congela el registro de extensiones del sitio. Un nombre o componente inválido falla con un mensaje claro. */
export function defineExtensions<T extends Record<string, ExtensionDefinition>>(definitions: T): Readonly<T> {
  for (const [name, def] of Object.entries(definitions)) {
    if (!NAME.test(name)) throw new Error(`cms-admin: nombre de extensión inválido "${name}" (letras, números, "-" y "_"; empieza con letra).`);
    if (!def || typeof def.component !== 'function') throw new Error(`cms-admin: la extensión "${name}" necesita un \`component\` (componente Astro).`);
  }
  return Object.freeze({ ...definitions });
}

/** Nombres de extensión que el JSON pide y el registro no tiene. */
export function missingExtensions(config: Pick<CmsConfig, 'tabs'>, definitions: ExtensionDefinitions | undefined): string[] {
  const missing = new Set<string>();
  for (const tab of config.tabs) {
    if (tab.type === 'extension' && !definitions?.[tab.extension]) missing.add(tab.extension);
  }
  return [...missing];
}

/** Lanza si alguna pestaña `extension` no está registrada con `defineExtensions`. */
export function assertExtensions(config: Pick<CmsConfig, 'tabs'>, definitions: ExtensionDefinitions | undefined): void {
  const missing = missingExtensions(config, definitions);
  if (!missing.length) return;
  const known = Object.keys(definitions ?? {});
  throw new Error(
    `cms-admin: la config usa ${missing.length === 1 ? 'la extensión' : 'las extensiones'} ${missing.map((m) => `"${m}"`).join(', ')} ` +
      `que no ${missing.length === 1 ? 'está registrada' : 'están registradas'} con defineExtensions (registradas: ${known.length ? known.join(', ') : 'ninguna'}). ` +
      'Pasá el registro a <CmsPage extensions={...} />.',
  );
}

// --- Contexto que recibe la extensión -------------------------------------------------------------

/**
 * API recomendada que el panel entrega a una extensión (objeto congelado con solo lo de abajo; el store completo, la
 * sincronización y los globals internos del shell no se exponen). No es un límite de seguridad: la extensión es código
 * de confianza del sitio y corre en la misma página.
 */
export interface CmsExtensionContext {
  /** Pestaña del JSON (copia de solo lectura). */
  readonly tab: Readonly<ExtensionTab>;
  /** `tab.options` (copia). */
  readonly options: Readonly<Record<string, unknown>>;
  /** Se aborta al dejar la página: úsalo en `addEventListener(..., { signal })` y `fetch`. */
  readonly signal: AbortSignal;
  /** Pedido JSON a la API del sitio (`site.apiBase`: Access y Origin los pone el worker). Antes de navegar el panel espera los pedidos en curso. */
  readonly api: typeof adminFetch;
  readonly describeError: typeof describeError;
  readonly toast: typeof showToast;
  readonly confirm: typeof cmsConfirm;
  readonly alert: typeof cmsAlert;
  readonly prompt: typeof cmsPrompt;
  readonly dom: {
    readonly h: typeof dom.h;
    readonly escapeHtml: typeof dom.escapeHtml;
    readonly safeUrl: typeof dom.safeUrl;
    readonly setText: typeof dom.setText;
    readonly clearChildren: typeof dom.clearChildren;
    readonly replaceChildren: typeof dom.replaceChildren;
  };
  readonly format: {
    readonly date: typeof formatDate;
    readonly dateTime: typeof formatDateTime;
    readonly currency: typeof formatCurrency;
    readonly today: () => ReturnType<typeof todayISO>;
  };
  /** Datos del documento: lectura por ruta (devuelve copias). `set` existe solo si la pestaña declara `usesSave: true`. */
  readonly store: {
    get(path: string, fallback?: unknown): unknown;
    subscribe(listener: () => void): () => void;
    set?(path: string, value: unknown): void;
  };
  /**
   * Número del menú lateral para esta pestaña (`null` lo deja como está). Queda guardado: no desaparece al cambiar de
   * pestaña. Si la pestaña declara `count: { endpoint, path? }` el panel lo pide solo y esto sirve para ajustarlo al instante.
   */
  readonly setCount: (count: number | null) => void;
  /**
   * Vuelve a traer los datos del servidor y reemplaza el documento del panel (catálogo, ajustes...) SOLO si no hay
   * cambios sin guardar. Con cambios pendientes devuelve `'dirty'` sin tocar nada: la extensión decide qué decirle a la
   * persona (p. ej. "Restaurado. Guardá o descartá tus cambios para verlo en el catálogo"). `'error'` = no se pudo traer.
   * No muestra aviso propio. Usalo después de que la extensión cambie datos en el servidor (restaurar, importar...).
   */
  readonly refreshData: () => Promise<'synced' | 'dirty' | 'error'>;
  /** Vuelve a pedir los números del menú que salen del sitio (`count` de las pestañas). Errores de red: silenciosos. */
  readonly refreshCounts: () => Promise<void>;
  /**
   * Buscador de la barra superior. Solo se muestra si la pestaña declara `searchable: true`; si no, `value()` es siempre
   * `''`. `subscribe` avisa en cada cambio del texto (también al limpiar) y se corta con `signal` o con lo que devuelve.
   */
  readonly search: {
    value(): string;
    subscribe(listener: () => void): () => void;
  };
}

export type CmsExtensionCleanup = () => void;
export type CmsExtensionMount = (root: HTMLElement, ctx: CmsExtensionContext) => void | CmsExtensionCleanup | Promise<void | CmsExtensionCleanup>;

// --- Registro del cliente -------------------------------------------------------------------------

const mounts = new Map<string, CmsExtensionMount>();
const waiters = new Map<string, Set<(mount: CmsExtensionMount) => void>>();

/** Registra (o reemplaza) el montaje de una extensión. Lo llama el módulo de cliente de la extensión al importarse. */
export function registerExtension(name: string, mount: CmsExtensionMount): void {
  mounts.set(name, mount);
  const pending = waiters.get(name);
  if (pending) {
    waiters.delete(name);
    for (const resolve of pending) resolve(mount);
  }
}

export function getExtensionMount(name: string): CmsExtensionMount | undefined {
  return mounts.get(name);
}

/**
 * Espera a que la extensión se registre (su `<script>` puede ejecutarse después del shell). Devuelve null si
 * pasa `timeoutMs` o se aborta `signal` sin que aparezca.
 */
export function waitForExtension(name: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<CmsExtensionMount | null> {
  const hit = mounts.get(name);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined; // eslint-disable-line prefer-const -- se asigna después de `finish`
    const finish = (mount: CmsExtensionMount | null) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      set.delete(onMount);
      resolve(mount);
    };
    const onMount = (mount: CmsExtensionMount) => finish(mount);
    const onAbort = () => finish(null);
    const set = waiters.get(name) ?? new Set();
    waiters.set(name, set);
    set.add(onMount);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.signal?.aborted) return onAbort();
    timer = setTimeout(() => finish(null), opts.timeoutMs ?? 8000);
  });
}

/** Solo tests. */
export function clearExtensions(): void {
  mounts.clear();
  waiters.clear();
}
