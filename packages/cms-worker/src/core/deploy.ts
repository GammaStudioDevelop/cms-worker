import type { CmsConfig, CmsEnv } from '../config';
import type { CmsStorage } from '../storage/types';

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

/** El secret DEPLOY_HOOK_URL gana; el guardado en settings solo vale con allowPanelHook y se revalida. */
async function resolveHook(env: CmsEnv, config: CmsConfig, storage: CmsStorage): Promise<ResolvedHook | null> {
  const fromEnv = typeof env.DEPLOY_HOOK_URL === 'string' ? env.DEPLOY_HOOK_URL.trim() : '';
  if (fromEnv) return { url: fromEnv, source: 'env' };
  if (!config.deploy?.allowPanelHook) return null;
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
  let result: { triggered: boolean; error?: string; status?: number };
  try {
    const hook = await resolveHook(env, config, storage);
    if (!hook) return { triggered: false, error: 'No hay deploy hook configurado.' };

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

  try {
    await storage.saveSettings({
      lastDeploy: { at: new Date().toISOString(), ok: result.triggered, ...(result.status !== undefined ? { status: result.status } : {}) },
    });
  } catch (err) {
    console.warn('No se pudo registrar el último deploy', err instanceof Error ? err.name : 'error');
  }
  return result.error ? { triggered: result.triggered, error: result.error } : { triggered: result.triggered };
}
