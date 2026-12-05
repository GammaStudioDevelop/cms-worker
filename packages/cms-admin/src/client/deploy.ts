/**
 * Despliegue desde el panel (diseño § 1). El cliente NUNCA conoce la URL del deploy hook: solo pide
 * `GET /deploy` (estado) y `POST /deploy {trigger:true}` al backend, que usa el secret del Worker.
 * `createDeploy` es la lógica (testeable sin DOM); `bindDeployUi` conecta botones, punto de estado y modal.
 */
import { setBusyIcon } from './dom';
import { enter } from './motion';
import { adminFetch, CmsAccessError, CmsHttpError, CmsNetworkError, describeError } from './http';
import type { SaveResponse } from './sync';
import { formatRelative } from './format';
import { showToast, type ToastType } from './ui/toast';

export interface DeployStatus {
  /** Hay un hook utilizable en el servidor. */
  configured: boolean;
  /** El servidor ya respondió el estado (en esta página o en la anterior de la sesión). */
  loaded: boolean;
  /** Último despliegue (ISO) si el servidor lo informa. */
  lastAt: string | null;
  lastStatus: string | number | null;
  /** Hay un POST en curso. */
  busy: boolean;
}

export type TriggerOutcome = 'triggered' | 'not_configured' | 'error' | 'offline' | 'busy';
export interface TriggerResult {
  outcome: TriggerOutcome;
  message?: string;
}

export interface DeployOptions {
  /** Se registra el trabajo en curso (session.ts espera las escrituras antes de navegar). */
  track?: <T>(promise: Promise<T>, opts?: { write?: boolean }) => Promise<T>;
  toast?: (message: string, type?: ToastType) => void;
  /** Estado heredado de la página anterior (`exportState`). */
  initial?: Partial<DeployStatus> | null;
}

export interface CmsDeploy {
  readonly status: Readonly<DeployStatus>;
  subscribe(listener: (status: Readonly<DeployStatus>) => void): () => void;
  fetchStatus(): Promise<DeployStatus>;
  trigger(): Promise<TriggerResult>;
  /** Un guardado informó del deploy automático (`redeployTriggered` / `hasDeployHook`). */
  noteSaved(json: Pick<SaveResponse, 'redeployTriggered' | 'hasDeployHook'> | Record<string, unknown>): void;
  exportState(): DeployStatus;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const scalar = (v: unknown): string | number | null => (typeof v === 'string' || typeof v === 'number' ? v : null);

/** Lee `lastDeploy {at, ok, status}` (R2) o `lastDeployAt/lastDeployStatus` (D1) de la respuesta. */
function readLast(body: Record<string, unknown>): { at: string | null; status: string | number | null } {
  const last = isRecord(body.lastDeploy) ? body.lastDeploy : null;
  if (last) return { at: typeof last.at === 'string' ? last.at : null, status: scalar(last.status) ?? (last.ok === false ? 'error' : null) };
  return { at: typeof body.lastDeployAt === 'string' ? body.lastDeployAt : null, status: scalar(body.lastDeployStatus) };
}

const NOT_ACTIVE = 'La publicación automática todavía no está activada. Avisale a quien administra el sitio.';
const PUBLISH_FAILED = 'No se pudo publicar en la web. Probá de nuevo en unos minutos.';

export function createDeploy(opts: DeployOptions = {}): CmsDeploy {
  const track = opts.track ?? (<T>(p: Promise<T>) => p);
  const toast = opts.toast ?? ((m: string, t?: ToastType) => void showToast(m, t, t === 'warning' || t === 'error' ? 5000 : 3500));
  const status: DeployStatus = { configured: false, loaded: false, lastAt: null, lastStatus: null, busy: false, ...(opts.initial ?? {}) };
  status.busy = false;
  const listeners = new Set<(s: Readonly<DeployStatus>) => void>();
  const emit = () => {
    for (const l of [...listeners]) l(status);
  };

  async function fetchStatusNow(): Promise<DeployStatus> {
    try {
      const body = await adminFetch<unknown>('/deploy');
      if (isRecord(body) && body.success !== false) {
        const last = readLast(body);
        status.configured = body.configured === true || body.hasDeployHook === true;
        status.loaded = true;
        if (last.at) status.lastAt = last.at;
        if (last.status !== null) status.lastStatus = last.status;
        emit();
      }
    } catch (err) {
      console.warn('cms-admin: no se pudo verificar el estado de la publicación', err instanceof Error ? err.name : err);
    }
    return status;
  }

  async function triggerNow(): Promise<TriggerResult> {
    if (status.busy) return { outcome: 'busy' };
    status.busy = true;
    emit();
    try {
      const body = await adminFetch<unknown>('/deploy', { method: 'POST', json: { trigger: true } });
      const ok = isRecord(body) && body.success !== false;
      if (!ok) {
        const message = isRecord(body) && typeof body.error === 'string' ? body.error : 'Error desconocido';
        console.error('cms-admin: no se pudo publicar:', message);
        toast(PUBLISH_FAILED, 'error');
        return { outcome: 'error', message };
      }
      const last = isRecord(body) ? readLast(body) : { at: null, status: null };
      status.configured = true;
      status.loaded = true;
      status.lastAt = last.at ?? new Date().toISOString();
      status.lastStatus = last.status ?? 200;
      toast('¡Listo! Se está publicando: la web se actualiza en 1 o 2 minutos.', 'success');
      return { outcome: 'triggered' };
    } catch (err) {
      if (err instanceof CmsHttpError && err.code === 'not_configured') {
        status.configured = false;
        status.loaded = true;
        toast(NOT_ACTIVE, 'warning');
        return { outcome: 'not_configured', message: err.message };
      }
      if (err instanceof CmsNetworkError) {
        toast('No se pudo publicar: no hay conexión. Probá de nuevo cuando vuelva internet.', 'error');
        return { outcome: 'offline' };
      }
      if (err instanceof CmsAccessError) return { outcome: 'error', message: describeError(err) };
      const message = describeError(err);
      console.error('cms-admin: no se pudo publicar:', err);
      toast(`No se pudo publicar. ${message}`, 'error');
      return { outcome: 'error', message };
    } finally {
      status.busy = false;
      emit();
    }
  }

  return {
    status,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    fetchStatus: () => track(fetchStatusNow()),
    trigger: () => track(triggerNow(), { write: true }),
    noteSaved(json) {
      const j = json as Record<string, unknown>;
      if (j.redeployTriggered === true) {
        status.configured = true;
        status.loaded = true;
        status.lastAt = new Date().toISOString();
      } else if (j.hasDeployHook === false) {
        status.configured = false;
        status.loaded = true;
      }
      emit();
    },
    exportState: () => ({ ...status, busy: false }),
  };
}

// --- Interfaz (NavBar + modal) ---------------------------------------------------------------

const DOT_BASE = 'w-2 h-2 rounded-full';
const DOT_OK = `${DOT_BASE} bg-cms-accent`;
const DOT_PENDING = `${DOT_BASE} bg-amber-400`;

const BANNER_OK = 'p-4 rounded-2xl border flex items-center gap-3 bg-cms-accent/10 border-cms-accent/30';
const BANNER_PENDING = 'p-4 rounded-2xl border flex items-center gap-3 bg-amber-500/10 border-amber-500/30';
const ICON_OK = 'w-3.5 h-3.5 rounded-full bg-cms-accent shrink-0';
const ICON_PENDING = 'w-3.5 h-3.5 rounded-full bg-amber-400 shrink-0';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;


export interface DeployUiOptions {
  deploy: CmsDeploy;
  signal: AbortSignal;
  locale?: string;
}

/** Conecta el botón "Publicar", el punto de estado y la modal. Se limpia con `signal`. */
export function bindDeployUi({ deploy, signal, locale = 'es' }: DeployUiOptions): { open(): void; close(): void } {
  const modal = byId('cms-deploy-modal');
  const dot = byId('cms-deploy-dot');
  const banner = byId('cms-deploy-banner');
  const icon = byId('cms-deploy-icon');
  const title = byId('cms-deploy-title');
  const last = byId('cms-deploy-last');
  const now = byId<HTMLButtonElement>('cms-deploy-now');
  const nowLabel = byId('cms-deploy-now-label');
  const idleLabel = nowLabel?.textContent ?? '';

  const render = (s: Readonly<DeployStatus>) => {
    if (dot) dot.className = s.configured ? DOT_OK : DOT_PENDING;
    if (banner) banner.className = s.configured ? BANNER_OK : BANNER_PENDING;
    if (icon) icon.className = s.configured ? ICON_OK : ICON_PENDING;
    if (title) title.textContent = !s.loaded ? 'Revisando...' : s.configured ? 'Todo listo para publicar.' : NOT_ACTIVE;
    if (last) {
      const when = formatRelative(s.lastAt, { locale });
      last.textContent = when ? `Última publicación: ${when}` : '';
      last.classList.toggle('hidden', !when);
    }
    if (now) now.disabled = s.busy || !s.configured;
    setBusyIcon(now, s.busy);
    if (nowLabel) nowLabel.textContent = s.busy ? 'Publicando...' : idleLabel;
  };

  const open = () => {
    if (!modal) return;
    modal.classList.replace('hidden', 'flex');
    enter(modal, 'fade');
    enter(modal.firstElementChild, 'pop');
    render(deploy.status);
    void deploy.fetchStatus();
    now?.focus({ preventScroll: true });
  };
  const close = () => {
    modal?.classList.replace('flex', 'hidden');
  };

  const unsubscribe = deploy.subscribe(render);
  signal.addEventListener('abort', unsubscribe, { once: true });
  render(deploy.status);

  const on = (el: Element | null, type: string, fn: (e: Event) => void) => el?.addEventListener(type, fn, { signal });
  on(byId('cms-btn-deploy'), 'click', open);
  on(byId('cms-deploy-close'), 'click', close);
  on(byId('cms-deploy-dismiss'), 'click', close);
  on(modal, 'click', (e) => {
    if (e.target === modal) close();
  });
  on(modal, 'keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape') close();
  });
  on(now, 'click', () => {
    void deploy.trigger().then((r) => {
      if (r.outcome === 'triggered') setTimeout(close, 1200);
    });
  });
  // Estado inicial del punto sin abrir la modal (si la sesión no lo traía).
  if (!deploy.status.loaded) void deploy.fetchStatus();
  return { open, close };
}
