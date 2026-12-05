/**
 * Cliente HTTP del admin. NO parchea window.fetch. Mismo origen, sin caché, errores tipados.
 * El backend (@gammastudio/cms-worker) responde errores como `{ error, code, ...extra }`.
 */

export interface AdminFetchConfig {
  /** Base de la API (default `/api/admin`). */
  base: string;
  /** Header de traspaso entre secciones del panel. */
  handoffHeader: string;
  /** Se invoca (sin esperar) cuando se detecta que la sesión de Access venció. */
  onAccessExpired?: (error: CmsAccessError) => void;
  /** Inyectable para tests; default `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
}

const config: AdminFetchConfig = { base: '/api/admin', handoffHeader: 'X-Gamma-Cms-Handoff' };
let handoffPath: string | null = null;

export function configureAdminFetch(next: Partial<AdminFetchConfig>): void {
  Object.assign(config, next);
  config.base = config.base.replace(/\/+$/, '');
}

/** Marca la ruta (relativa a la base, p. ej. `/data`) cuyo próximo pedido lleva el header de traspaso. */
export function setHandoffPath(path: string | null): void {
  handoffPath = path;
}

/** La sesión de Cloudflare Access venció (login HTML, redirect o 401). */
export class CmsAccessError extends Error {
  readonly kind = 'access' as const;
  constructor(
    readonly status: number,
    message = 'La sesión venció.',
  ) {
    super(message);
    this.name = 'CmsAccessError';
  }
}

/** Sin conexión o pedido fallido antes de recibir respuesta. */
export class CmsNetworkError extends Error {
  readonly kind = 'network' as const;
  /** true si el navegador dice estar online: típico de un redirect de Access bloqueado por CORS. */
  readonly likelyAccessExpired: boolean;
  constructor(
    readonly cause: unknown,
    online = typeof navigator === 'undefined' ? true : navigator.onLine,
  ) {
    super('No se pudo conectar.');
    this.name = 'CmsNetworkError';
    this.likelyAccessExpired = online;
  }
}

/** Respuesta no exitosa del backend. */
export class CmsHttpError extends Error {
  readonly kind = 'http' as const;
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | undefined,
    /** Cuerpo JSON completo (p. ej. conflictos 409 con datos extra). */
    readonly body: Record<string, unknown> | null,
  ) {
    super(message);
    this.name = 'CmsHttpError';
  }
  get isConflict(): boolean {
    return this.status === 409;
  }
}

export type AdminError = CmsAccessError | CmsNetworkError | CmsHttpError;

export interface AdminRequestInit extends Omit<RequestInit, 'body'> {
  /** Objeto que se serializa como JSON con Content-Type. */
  json?: unknown;
  body?: BodyInit | null;
  query?: Record<string, string | number | boolean | null | undefined>;
}

function buildUrl(path: string, query?: AdminRequestInit['query']): string {
  const base = config.base;
  let url = path === base || path.startsWith(`${base}/`) ? path : `${base}${path.startsWith('/') ? '' : '/'}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined) qs.set(k, String(v));
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }
  return url;
}

function accessExpired(status: number): never {
  const err = new CmsAccessError(status);
  config.onAccessExpired?.(err);
  throw err;
}

/** Pedido crudo: devuelve la Response ya validada contra Access. Lanza CmsAccessError/CmsNetworkError. */
export async function adminRequest(path: string, init: AdminRequestInit = {}): Promise<Response> {
  const { json, query, headers: rawHeaders, ...rest } = init;
  const headers = new Headers(rawHeaders);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  let body = rest.body;
  if (json !== undefined) {
    body = JSON.stringify(json);
    headers.set('Content-Type', 'application/json');
  }
  const url = buildUrl(path, query);
  if (handoffPath !== null) {
    const relative = url.startsWith(config.base) ? url.slice(config.base.length).split('?')[0] : null;
    if (relative === handoffPath) headers.set(config.handoffHeader, '1');
  }
  const doFetch = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let res: Response;
  try {
    res = await doFetch(url, { ...rest, body, headers, credentials: 'same-origin', cache: 'no-store' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    const netErr = new CmsNetworkError(err);
    if (netErr.likelyAccessExpired && (await accessRedirects(doFetch, url, rest.signal))) config.onAccessExpired?.(new CmsAccessError(0));
    throw netErr;
  }
  const type = res.headers.get('content-type') ?? '';
  const isJson = /json/i.test(type);
  if (res.type === 'opaqueredirect' || res.redirected) accessExpired(res.status);
  if (res.status === 401) accessExpired(401);
  if (res.status === 403 && !isJson) accessExpired(403);
  if (res.ok && /text\/html/i.test(type)) accessExpired(res.status);
  return res;
}

/**
 * Un pedido que falla con el navegador online puede ser Access vencido (redirect a otro dominio que CORS corta)
 * o un corte real. Se repite sin seguir redirects: si redirige es Access; si vuelve a fallar, es la red.
 */
async function accessRedirects(doFetch: typeof fetch, url: string, signal?: AbortSignal | null): Promise<boolean> {
  try {
    const probe = await doFetch(url, { method: 'GET', redirect: 'manual', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal });
    return probe.type === 'opaqueredirect' || probe.redirected || probe.status === 401 || (probe.status >= 300 && probe.status < 400);
  } catch {
    return false;
  }
}

async function readBody(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = await res.json();
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Pedido JSON: devuelve el cuerpo parseado o lanza CmsHttpError / CmsAccessError / CmsNetworkError. */
export async function adminFetch<T = unknown>(path: string, init: AdminRequestInit = {}): Promise<T> {
  const res = await adminRequest(path, init);
  if (!res.ok) {
    const body = await readBody(res);
    const message = typeof body?.error === 'string' ? body.error : `Error ${res.status}`; // solo diagnóstico: `describeError` no lo muestra tal cual
    const code = typeof body?.code === 'string' ? body.code : undefined;
    throw new CmsHttpError(res.status, message, code, body);
  }
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    return undefined as T;
  }
}

/**
 * Frase humana para mostrar en un toast: sin códigos ni jerga. El detalle técnico (estado, código) queda en
 * `err` para quien lo registre en la consola. Con 4xx se usa el mensaje del servidor si trae uno propio.
 */
export function describeError(err: unknown): string {
  if (err instanceof CmsAccessError) return 'Tu sesión venció. Volvé a ingresar.';
  if (err instanceof CmsNetworkError) return 'Sin conexión: revisá internet y probá de nuevo.';
  if (err instanceof CmsHttpError) {
    if (err.status === 409) return 'Alguien más cambió esto desde otro lugar.';
    if (err.status === 413) return 'El archivo es demasiado grande.';
    if (err.status === 429) return 'Demasiados intentos seguidos. Esperá un momento y probá de nuevo.';
    if (err.status >= 500) return 'Hubo un problema en el sitio. Probá de nuevo en unos minutos.';
    return err.message && !/^Error \d+$/.test(err.message) ? err.message : 'No se pudo completar la acción.';
  }
  if (err instanceof Error) return err.message;
  return 'Ocurrió algo inesperado. Probá de nuevo.';
}
