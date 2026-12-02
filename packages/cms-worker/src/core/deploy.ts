import type { CmsConfig, CmsEnv } from '../config';
import type { CmsStorage, Settings } from '../storage/types';

const DEFAULT_ALLOWED_HOSTS = ['api.cloudflare.com'];
const DEFAULT_USER_AGENT = 'GammaStudio-CMS';
const DEFAULT_TIMEOUT_MS = 10_000;

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } as const;

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function jsonError(status: number, error: string, code?: string, extra: Record<string, unknown> = {}): Response {
  return json({ success: false, error, ...(code ? { code } : {}), ...extra }, status);
}

/** Req. 6: valida que la URL del hook sea https y de un host permitido (comparación exacta de hostname). */
export function validateHookUrl(url: string, allowedHosts: readonly string[]): boolean {
  if (typeof url !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return allowedHosts.some((h) => h.toLowerCase() === host);
}

interface ResolvedHook {
  url: string;
  source: 'env' | 'r2';
}

/**
 * El secret DEPLOY_HOOK_URL gana; el guardado en settings solo vale con allowPanelHook y se revalida.
 * Con storage d1 el hook sale SOLO del secret (nunca se leen settings para el hook).
 */
async function resolveHook(env: CmsEnv, config: CmsConfig, storage: CmsStorage): Promise<ResolvedHook | null> {
  const fromEnv = typeof env.DEPLOY_HOOK_URL === 'string' ? env.DEPLOY_HOOK_URL.trim() : '';
  if (fromEnv) return { url: fromEnv, source: 'env' };
  if (config.storage.kind === 'd1' || !config.deploy?.allowPanelHook) return null;
  const stored = (await storage.getSettings()).deployHookUrl;
  if (typeof stored !== 'string' || !stored.trim()) return null;
  if (!validateHookUrl(stored, config.deploy.allowedHosts ?? DEFAULT_ALLOWED_HOSTS)) return null;
  return { url: stored.trim(), source: 'r2' };
}

/**
 * Req. 6: GET => { success, configured, lastDeploy? } sin exponer nunca la URL;
 * POST {trigger:true} dispara el hook; deployHookUrl en el body solo con `deploy.allowPanelHook`.
 */
export async function handleDeploy(
  request: Request,
  env: CmsEnv,
  config: CmsConfig,
  storage: CmsStorage,
): Promise<Response> {
  if (config.storage.kind === 'd1') return handleDeployD1(request, env, config, storage);
  if (request.method === 'GET' || request.method === 'HEAD') {
    const hook = await resolveHook(env, config, storage);
    const settings = await storage.getSettings();
    return json({
      success: true,
      configured: Boolean(hook),
      hasDeployHook: Boolean(hook),
      source: hook?.source ?? 'none',
      ...(settings.lastDeploy ? { lastDeploy: settings.lastDeploy } : {}),
    });
  }
  if (request.method !== 'POST') return jsonError(405, 'Method not allowed', 'method_not_allowed');

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'JSON inválido', 'bad_request');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return jsonError(400, 'JSON inválido', 'bad_request');
  }
  const { deployHookUrl, trigger } = body as { deployHookUrl?: unknown; trigger?: unknown };

  if (deployHookUrl !== undefined && deployHookUrl !== null) {
    if (typeof deployHookUrl !== 'string') return jsonError(400, 'deployHookUrl inválida', 'bad_request');
    if (!config.deploy?.allowPanelHook) {
      return jsonError(403, 'El deploy hook solo se configura como secret del Worker.', 'panel_hook_disabled');
    }
    const trimmed = deployHookUrl.trim();
    if (trimmed === '') {
      await storage.saveSettings({ deployHookUrl: undefined });
    } else if (validateHookUrl(trimmed, config.deploy.allowedHosts ?? DEFAULT_ALLOWED_HOSTS)) {
      await storage.saveSettings({ deployHookUrl: trimmed });
    } else {
      return jsonError(400, 'La URL del hook debe ser https y de un host permitido.', 'invalid_hook_url');
    }
  }

  const hook = await resolveHook(env, config, storage);
  // Solo se dispara con trigger:true explícito (guardar la URL no despliega).
  if (trigger !== true) {
    return json({ success: true, configured: Boolean(hook), hasDeployHook: Boolean(hook), source: hook?.source ?? 'none' });
  }
  if (!hook) {
    return jsonError(400, 'No hay deploy hook configurado.', 'not_configured', { configured: false, hasDeployHook: false });
  }
  const result = await triggerDeploy(env, config, storage);
  if (!result.triggered) {
    return jsonError(502, result.error ?? 'No se pudo disparar el deploy.', 'deploy_failed', {
      configured: true,
      redeployTriggered: false,
      deploy: { triggered: false, error: result.error },
    });
  }
  return json({
    success: true,
    configured: true,
    redeployTriggered: true,
    deploy: { triggered: true },
    message: 'Despliegue iniciado correctamente',
  });
}

/** Contrato 7: dispara el hook con timeout (10 s) y User-Agent configurable; nunca lanza (devuelve error). */
export async function triggerDeploy(
  env: CmsEnv,
  config: CmsConfig,
  storage: CmsStorage,
): Promise<{ triggered: boolean; error?: string }> {
  const result = await runDeploy(env, config, storage);
  return result.error ? { triggered: result.triggered, error: result.error } : { triggered: result.triggered };
}

/** Resultado interno de un disparo: `status` = HTTP del hook (ausente si no hubo respuesta). */
export interface DeployRun {
  triggered: boolean;
  error?: string;
  status?: number;
  /** ISO del intento (el mismo que se registra en settings). */
  at: string;
  /** false si no había hook (no se registra nada). */
  attempted: boolean;
}

/** Como `triggerDeploy`, con el status HTTP y la hora del intento (para los campos legacy de d1). */
export async function runDeploy(env: CmsEnv, config: CmsConfig, storage: CmsStorage): Promise<DeployRun> {
  let result: { triggered: boolean; error?: string; status?: number };
  try {
    const hook = await resolveHook(env, config, storage);
    if (!hook) return { triggered: false, error: 'No hay deploy hook configurado.', at: new Date().toISOString(), attempted: false };

    const timeoutMs = config.deploy?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('timeout'));
      }, timeoutMs);
    });
    try {
      const res = await Promise.race([
        fetch(hook.url, {
          method: 'POST',
          headers: { 'User-Agent': config.deploy?.userAgent ?? DEFAULT_USER_AGENT },
          redirect: 'manual',
          signal: controller.signal,
        }),
        timeout,
      ]);
      // Se descarta el body: no hace falta y evita retener la conexión.
      void res.body?.cancel().catch(() => {});
      result = res.ok
        ? { triggered: true, status: res.status }
        : { triggered: false, status: res.status, error: `El hook respondió HTTP ${res.status}` };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    // Nunca se incluye err.message: podría contener la URL del hook.
    const timedOut = err instanceof Error && err.message === 'timeout';
    result = { triggered: false, error: timedOut ? 'El hook no respondió a tiempo (timeout).' : 'No se pudo conectar con el hook.' };
  }

  const at = new Date().toISOString();
  try {
    await storage.saveSettings({
      lastDeploy: { at, ok: result.triggered, ...(result.status !== undefined ? { status: result.status } : {}) },
    });
  } catch (err) {
    console.warn('No se pudo registrar el último deploy', err instanceof Error ? err.name : 'error');
  }
  return { ...result, at, attempted: true };
}

/** true si hay un hook utilizable (nunca lanza). */
export async function hasDeployHook(env: CmsEnv, config: CmsConfig, storage: CmsStorage): Promise<boolean> {
  try {
    return Boolean(await resolveHook(env, config, storage));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- storage d1 (campos legacy del panel)

/** Lee el body como texto con tope de bytes; null si lo supera (se corta la lectura sin esperar). */
export async function readBodyLimited(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Tope del body de POST /api/admin/deploy con d1 (el panel manda `{ trigger:true }`). */
export const D1_DEPLOY_MAX_BODY_BYTES = 16 * 1024;

/** Nombres de campo con los que un panel podría intentar fijar el hook: con d1 siempre 403. */
const PANEL_HOOK_FIELDS = ['deployHookUrl', 'hookUrl', 'url', 'deploy_hook_url'] as const;

type LegacyStatus = number | 'network_error' | null;

/** `lastDeploy` de settings => `{ lastDeployAt, lastDeployStatus }` (forma de la fila `deploy_status`). */
function legacyLastDeploy(last: Settings['lastDeploy'] | undefined): { lastDeployAt: string | null; lastDeployStatus: LegacyStatus } {
  if (!last || typeof last !== 'object') return { lastDeployAt: null, lastDeployStatus: null };
  const at = typeof last.at === 'string' ? last.at : null;
  const status: LegacyStatus = typeof last.status === 'number' ? last.status : last.ok ? null : 'network_error';
  return { lastDeployAt: at, lastDeployStatus: status };
}

async function readLastDeploy(storage: CmsStorage): Promise<{ lastDeployAt: string | null; lastDeployStatus: LegacyStatus }> {
  try {
    return legacyLastDeploy((await storage.getSettings()).lastDeploy);
  } catch (err) {
    console.warn('No se pudo leer el último deploy', err instanceof Error ? err.name : 'error');
    return { lastDeployAt: null, lastDeployStatus: null };
  }
}

/**
 * /api/admin/deploy con storage d1: hook solo del secret; cualquier campo de hook en el body => 403
 * `panel_hook_disabled`; respuestas con los campos legacy `lastDeployAt`, `lastDeployStatus` y
 * `redeployStatus`. Nunca devuelve la URL ni `err.message`.
 */
async function handleDeployD1(request: Request, env: CmsEnv, config: CmsConfig, storage: CmsStorage): Promise<Response> {
  const state = async () => {
    const configured = await hasDeployHook(env, config, storage);
    return {
      success: true,
      configured,
      hasDeployHook: configured,
      source: configured ? 'env' : null,
      ...(await readLastDeploy(storage)),
    };
  };

  if (request.method === 'GET' || request.method === 'HEAD') return json(await state());
  if (request.method !== 'POST') return jsonError(405, 'Method not allowed', 'method_not_allowed');

  const text = await readBodyLimited(request, D1_DEPLOY_MAX_BODY_BYTES);
  if (text === null) return jsonError(413, 'El contenido supera el tamaño máximo permitido.', 'payload_too_large');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonError(400, 'JSON inválido', 'bad_request');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return jsonError(400, 'JSON inválido', 'bad_request');
  }
  const fields = body as Record<string, unknown>;
  if (PANEL_HOOK_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(fields, k))) {
    return jsonError(403, 'El deploy hook solo se configura como secret del Worker.', 'panel_hook_disabled');
  }

  if (fields.trigger !== true) return json(await state());

  if (!(await hasDeployHook(env, config, storage))) {
    return jsonError(400, 'No hay deploy hook configurado.', 'not_configured', {
      configured: false,
      hasDeployHook: false,
      ...(await readLastDeploy(storage)),
    });
  }
  const run = await runDeploy(env, config, storage);
  const redeployStatus: LegacyStatus = run.status ?? 'network_error';
  const last = { lastDeployAt: run.at, lastDeployStatus: redeployStatus };
  if (!run.triggered) {
    return jsonError(502, run.error ?? 'No se pudo disparar el deploy.', 'deploy_failed', {
      configured: true,
      redeployTriggered: false,
      redeployStatus,
      ...last,
      deploy: { triggered: false, error: run.error },
    });
  }
  return json({
    success: true,
    configured: true,
    redeployTriggered: true,
    redeployStatus,
    ...last,
    deploy: { triggered: true },
    message: 'Despliegue iniciado correctamente',
  });
}
