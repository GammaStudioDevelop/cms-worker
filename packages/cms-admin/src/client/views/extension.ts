/**
 * Vista `extension`: monta la pestaña propia del sitio (`registerExtension`, extensions.ts) dentro del contenedor que
 * dibuja `CmsExtensionHost.astro`. Entrega a la extensión solo una API segura (`createExtensionContext`) y atrapa sus
 * errores (al montar y al limpiar): una extensión rota muestra un aviso en su pestaña, no rompe el panel.
 * Montar/limpiar sigue el ciclo del shell: `boot.ts` monta en `astro:page-load` y limpia en `astro:before-swap`.
 */
import type { CmsExtensionContext, CmsExtensionCleanup } from '../../extensions';
import { waitForExtension } from '../../extensions';
import { registerView, type CmsViewContext, type CmsViewCleanup } from '../api';
import { clearChildren, escapeHtml, h, replaceChildren, safeUrl, setText } from '../dom';
import { formatCurrency, formatDate, formatDateTime, todayISO } from '../format';
import { adminFetch, describeError } from '../http';
import { cmsAlert, cmsConfirm, cmsPrompt } from '../ui/confirm';
import { showToast } from '../ui/toast';
import { clone } from '../viewKit';

/** Cuánto espera el shell a que la extensión se registre antes de dar la pestaña por rota. */
const REGISTER_TIMEOUT_MS = 8000;

/** Buscador de la barra superior (solo cableado si la pestaña declara `searchable`). Los listeners mueren con la señal de la página. */
function createSearch(ctx: CmsViewContext): CmsExtensionContext['search'] {
  const { toolbar, signal, tab } = ctx;
  const input = tab.type === 'extension' && tab.searchable ? toolbar.searchInput : null;
  const clear = toolbar.clearSearch;
  const listeners = new Set<() => void>();
  const notify = () => {
    clear?.classList.toggle('hidden', !input?.value);
    for (const fn of [...listeners]) fn();
  };
  if (input) {
    input.addEventListener('input', notify, { signal });
    clear?.addEventListener(
      'click',
      () => {
        input.value = '';
        notify();
        input.focus();
      },
      { signal },
    );
  }
  return Object.freeze({
    value: () => input?.value ?? '',
    subscribe(fn: () => void) {
      listeners.add(fn);
      const off = () => void listeners.delete(fn);
      signal.addEventListener('abort', off, { once: true });
      return () => {
        signal.removeEventListener('abort', off);
        off();
      };
    },
  });
}

/** Arma el contexto (congelado) de una extensión a partir del contexto de la vista. */
export function createExtensionContext(ctx: CmsViewContext): CmsExtensionContext {
  const { store, tab, signal, work } = ctx;
  if (tab.type !== 'extension') throw new Error('cms-admin: createExtensionContext necesita una pestaña "extension".');

  const api: CmsExtensionContext['api'] = <T>(path: string, init?: Parameters<typeof adminFetch>[1]) => {
    const write = Boolean(init?.method && init.method.toUpperCase() !== 'GET');
    return work.track(adminFetch<T>(path, { signal, ...init }), { write });
  };
  const storeApi: CmsExtensionContext['store'] = {
    get: (path, fallback) => clone(store.get(path, fallback)),
    subscribe(listener) {
      const off = store.subscribe(() => listener());
      signal.addEventListener('abort', off, { once: true });
      return () => {
        signal.removeEventListener('abort', off);
        off();
      };
    },
    ...(tab.usesSave ? { set: (path: string, value: unknown) => store.set(path, clone(value)) } : {}),
  };
  const timeZone = ctx.config.site.timeZone;

  return Object.freeze({
    tab: Object.freeze(clone(tab)),
    options: Object.freeze(clone(tab.options ?? {})),
    signal,
    api,
    describeError,
    toast: showToast,
    confirm: cmsConfirm,
    alert: cmsAlert,
    prompt: cmsPrompt,
    dom: Object.freeze({ h, escapeHtml, safeUrl, setText, clearChildren, replaceChildren }),
    format: Object.freeze({ date: formatDate, dateTime: formatDateTime, currency: formatCurrency, today: () => todayISO(timeZone) }),
    store: Object.freeze(storeApi),
    setCount: (count: number | null) => ctx.setCount(count),
    refreshData: () => ctx.sync.refreshData(),
    refreshCounts: () => ctx.refreshCounts(),
    search: createSearch(ctx),
  });
}

function fail(host: HTMLElement, ctx: CmsViewContext, name: string, err: unknown, message: string): void {
  console.error(`cms-admin: falló la extensión "${name}"`, err);
  host.replaceChildren(ctx.createEmptyState('No se pudo mostrar esta pestaña', message));
  showToast('Esta sección tuvo un problema. Recargá la página.', 'error');
}

export async function mountExtension(ctx: CmsViewContext): Promise<CmsViewCleanup> {
  const { tab, root, signal } = ctx;
  if (tab.type !== 'extension') return () => {};
  const name = tab.extension;
  const host = root.querySelector<HTMLElement>('[data-cms-extension]') ?? root.appendChild(h('div', { 'data-cms-extension': name }));

  const mount = await waitForExtension(name, { signal, timeoutMs: REGISTER_TIMEOUT_MS });
  if (!mount) {
    if (!signal.aborted) fail(host, ctx, name, new Error('no registrada'), 'Esta sección no cargó. Recargá la página; si sigue igual, avisale a quien administra el sitio.');
    return () => {};
  }

  let cleanup: CmsExtensionCleanup | void;
  try {
    cleanup = await mount(host, createExtensionContext(ctx));
  } catch (err) {
    fail(host, ctx, name, err, 'Esta sección falló al iniciarse. Recargá la página.');
    return () => {};
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    try {
      if (typeof cleanup === 'function') cleanup();
    } catch (err) {
      console.error(`cms-admin: falló la limpieza de la extensión "${name}"`, err);
    }
  };
}

registerView('extension', mountExtension);
