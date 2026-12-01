// Autenticación del admin con Cloudflare Access (Zero Trust).
//
// Access agrega a cada request autorizado un JWT RS256 en el header `Cf-Access-Jwt-Assertion`
// (y en la cookie `CF_Authorization`). Acá se VALIDA ese JWT contra el JWKS del equipo: firma,
// emisor (https://<team domain>), audiencia (uno o varios AUD), exp y nbf. Nunca se confía en
// headers como `Cf-Access-Authenticated-User-Email`.
//
// Solo se aceptan personas (JWT con email). Los Service Tokens (common_name, sin email) se
// rechazan siempre en admin, sin importar `config.access.serviceTokens`.
import type { CmsConfig, CmsEnv } from '../config';

export type AuthResult =
  | { ok: true; email?: string; devBypass?: boolean }
  | { ok: false; status: 401 | 403 | 500; code: string; error: string };

/** TTL normal del JWKS en memoria del isolate. */
const JWKS_TTL_MS = 60 * 60 * 1000;
/** Req. 8: como mucho una descarga forzada (kid desconocido / reintento) cada 60 s. */
const JWKS_REFRESH_COOLDOWN_MS = 60 * 1000;
/** Tolerancia de reloj para nbf (exp se aplica estricto, como en un sitio existente). */
const CLOCK_SKEW_SEC = 60;
/** Un JWT de Access ronda 1-2 KB; algo mucho mayor es basura o abuso. */
const MAX_TOKEN_LENGTH = 8192;

interface AccessJwk extends JsonWebKey {
  kid: string;
}

interface JwksCache {
  domain: string;
  keys: AccessJwk[];
  fetchedAt: number;
}

let jwksCache: JwksCache | null = null;
/** Último intento de descarga (exitoso o no), por dominio: base del cooldown. */
let lastAttempt: { domain: string; at: number } | null = null;
/** Descarga en curso, para no duplicar fetches concurrentes. */
let inflight: { domain: string; promise: Promise<AccessJwk[]> } | null = null;
/** CryptoKeys importadas, por dominio + kid. */
const importedKeys = new Map<string, Promise<CryptoKey>>();

/** Req. 8: limpia el estado del JWKS (solo tests). */
export function resetJwksCacheForTests(): void {
  jwksCache = null;
  lastAttempt = null;
  inflight = null;
  importedKeys.clear();
}

class AuthFailure extends Error {
  constructor(
    readonly status: 401 | 403 | 500,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const fail = (status: 401 | 403 | 500, code: string, error: string): AuthResult => ({ ok: false, status, code, error });

/* ---------- configuración ---------- */

function teamDomain(env: CmsEnv): string {
  const raw = typeof env.ACCESS_TEAM_DOMAIN === 'string' ? env.ACCESS_TEAM_DOMAIN : '';
  const domain = raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  // Solo un hostname: nada de paths, puertos, credenciales ni query que alteren la URL del JWKS.
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain) ? domain : '';
}

function allowedAudiences(env: CmsEnv): string[] {
  const raw = typeof env.ACCESS_AUD === 'string' ? env.ACCESS_AUD : '';
  return raw
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);
}

/**
 * Bypass solo para desarrollo local (wrangler dev), donde Access no está delante del Worker.
 * Requiere ACCESS_DEV_BYPASS === 'true' exacto y hostname localhost / 127.0.0.1 / [::1].
 */
function isLocalDevBypass(request: Request, env: CmsEnv): boolean {
  if (env.ACCESS_DEV_BYPASS !== 'true') return false;
  let hostname: string;
  try {
    hostname = new URL(request.url).hostname;
  } catch {
    return false;
  }
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

/* ---------- token ---------- */

/** JWT de Access: header que inyecta Access o, como respaldo, la cookie de sesión de Access. */
function accessToken(request: Request): string | null {
  const header = request.headers.get('cf-access-jwt-assertion');
  if (header) return header.trim();
  const cookie = request.headers.get('cookie') ?? '';
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
}

// Uint8Array<ArrayBuffer> (no ArrayBufferLike): con TS 6 crypto.subtle.verify exige BufferSource de ArrayBuffer.
function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new AuthFailure(401, 'invalid_token', 'JWT mal formado');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function decodeJsonPart(part: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)));
  } catch {
    throw new AuthFailure(401, 'invalid_token', 'JWT mal formado');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AuthFailure(401, 'invalid_token', 'JWT mal formado');
  }
  return parsed as Record<string, unknown>;
}

/* ---------- JWKS ---------- */

async function downloadKeys(domain: string): Promise<AccessJwk[]> {
  if (inflight && inflight.domain === domain) return inflight.promise;
  lastAttempt = { domain, at: Date.now() };
  const promise = (async () => {
    let res: Response;
    try {
      res = await fetch(`https://${domain}/cdn-cgi/access/certs`, { headers: { accept: 'application/json' } });
    } catch {
      throw new AuthFailure(500, 'jwks_unavailable', 'No se pudieron obtener las claves de Access');
    }
    if (!res.ok) throw new AuthFailure(500, 'jwks_unavailable', 'No se pudieron obtener las claves de Access');
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new AuthFailure(500, 'jwks_unavailable', 'Respuesta de claves de Access inválida');
    }
    const keys = (body as { keys?: unknown })?.keys;
    const valid = Array.isArray(keys)
      ? keys.filter(
          (k): k is AccessJwk =>
            !!k && typeof k === 'object' && typeof (k as AccessJwk).kid === 'string' && (k as AccessJwk).kty === 'RSA',
        )
      : [];
    if (valid.length === 0) throw new AuthFailure(500, 'jwks_unavailable', 'Respuesta de claves de Access inválida');
    if (jwksCache?.domain !== domain) importedKeys.clear();
    jwksCache = { domain, keys: valid, fetchedAt: Date.now() };
    return valid;
  })();
  inflight = { domain, promise };
  try {
    return await promise;
  } finally {
    if (inflight?.promise === promise) inflight = null;
  }
}

function cooldownElapsed(domain: string): boolean {
  if (!lastAttempt || lastAttempt.domain !== domain) return true;
  return Date.now() - lastAttempt.at >= JWKS_REFRESH_COOLDOWN_MS;
}

/** Devuelve la JWK del kid. Descarga si no hay cache válida; kid desconocido => re-descarga con cooldown. */
async function findKey(domain: string, kid: string): Promise<AccessJwk | undefined> {
  // Si hay una descarga en curso para este dominio, esperarla en vez de decidir con estado a medias.
  if (inflight && inflight.domain === domain) {
    try {
      await inflight.promise;
    } catch {
      /* el error se maneja abajo según el cooldown */
    }
  }
  const now = Date.now();
  const cached = jwksCache && jwksCache.domain === domain ? jwksCache : null;
  let keys: AccessJwk[];
  if (cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    keys = cached.keys;
  } else if (cached && !cooldownElapsed(domain)) {
    // Cache vencida pero el último intento fue hace < 60 s (falló): usar las claves viejas.
    keys = cached.keys;
  } else if (!cached && !cooldownElapsed(domain)) {
    // Sin cache y un intento reciente falló: no martillar el endpoint.
    throw new AuthFailure(500, 'jwks_unavailable', 'No se pudieron obtener las claves de Access');
  } else {
    keys = await downloadKeys(domain);
  }
  let jwk = keys.find((k) => k.kid === kid);
  if (!jwk && cooldownElapsed(domain)) {
    keys = await downloadKeys(domain);
    jwk = keys.find((k) => k.kid === kid);
  }
  return jwk;
}

function importKey(domain: string, jwk: AccessJwk): Promise<CryptoKey> {
  const id = `${domain}\n${jwk.kid}\n${jwk.n ?? ''}`;
  let p = importedKeys.get(id);
  if (!p) {
    const { kty, n, e } = jwk;
    p = crypto.subtle.importKey('jwk', { kty, n, e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
      'verify',
    ]);
    p.catch(() => importedKeys.delete(id));
    importedKeys.set(id, p);
  }
  return p;
}

/* ---------- verificación ---------- */

async function verifyToken(token: string, domain: string, audiences: string[]): Promise<string> {
  if (token.length > MAX_TOKEN_LENGTH) throw new AuthFailure(401, 'invalid_token', 'JWT mal formado');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    throw new AuthFailure(401, 'invalid_token', 'JWT mal formado');
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJsonPart(headerPart);
  if (header.alg !== 'RS256') throw new AuthFailure(401, 'invalid_token', 'Algoritmo de JWT no permitido');
  if (typeof header.kid !== 'string' || !header.kid) throw new AuthFailure(401, 'invalid_token', 'JWT sin kid');
  if (header.crit !== undefined) throw new AuthFailure(401, 'invalid_token', 'JWT con extensiones no soportadas');

  const jwk = await findKey(domain, header.kid);
  if (!jwk) throw new AuthFailure(401, 'invalid_token', 'Clave del JWT desconocida');
  if (jwk.alg !== undefined && jwk.alg !== 'RS256') throw new AuthFailure(401, 'invalid_token', 'Clave del JWT no apta');
  if (jwk.use !== undefined && jwk.use !== 'sig') throw new AuthFailure(401, 'invalid_token', 'Clave del JWT no apta');

  let valid = false;
  try {
    const key = await importKey(domain, jwk);
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64UrlToBytes(signaturePart),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
  } catch (err) {
    if (err instanceof AuthFailure) throw err;
    valid = false;
  }
  if (!valid) throw new AuthFailure(401, 'invalid_token', 'Firma del JWT inválida');

  const payload = decodeJsonPart(payloadPart);
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== `https://${domain}`) throw new AuthFailure(401, 'invalid_token', 'Emisor del JWT inválido');
  const tokenAud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!tokenAud.some((a) => typeof a === 'string' && audiences.includes(a))) {
    throw new AuthFailure(401, 'invalid_token', 'Audiencia del JWT inválida');
  }
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= now) {
    throw new AuthFailure(401, 'token_expired', 'JWT vencido');
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf > now + CLOCK_SKEW_SEC)) {
    throw new AuthFailure(401, 'invalid_token', 'JWT todavía no válido');
  }

  // Service Token: common_name (client id) y sin email. Siempre rechazado en admin.
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  const isServiceToken = typeof payload.common_name === 'string' && payload.common_name !== '';
  if (isServiceToken || !email) {
    throw new AuthFailure(403, 'service_token_forbidden', 'Los Service Tokens no pueden usar el admin');
  }
  return email;
}

/**
 * Verifica el JWT de Access (RS256, iss/aud/exp/nbf, multi-AUD). Service Tokens siempre
 * rechazados en admin. Req. 8: JWKS con como mucho una descarga forzada cada 60 s.
 * Bypass solo con ACCESS_DEV_BYPASS === 'true' Y hostname localhost/127.0.0.1/[::1].
 * Falta de ACCESS_AUD/ACCESS_TEAM_DOMAIN sin bypass => 500 de configuración.
 */
export async function authenticate(request: Request, env: CmsEnv, _config: CmsConfig): Promise<AuthResult> {
  // `_config.access.serviceTokens` se ignora a propósito: decisión de contrato = rechazar siempre.
  if (isLocalDevBypass(request, env)) return { ok: true, devBypass: true };

  const domain = teamDomain(env);
  const audiences = allowedAudiences(env);
  if (!domain || audiences.length === 0) {
    console.error('[auth] ACCESS_TEAM_DOMAIN o ACCESS_AUD no configurados (o inválidos): admin cerrado');
    return fail(500, 'access_not_configured', 'Cloudflare Access no está configurado en el servidor');
  }

  const token = accessToken(request);
  if (!token) return fail(401, 'unauthenticated', 'No autenticado');

  try {
    const email = await verifyToken(token, domain, audiences);
    return { ok: true, email };
  } catch (err) {
    if (err instanceof AuthFailure) {
      if (err.status !== 401) console.warn(`[auth] ${err.code}: ${err.message}`);
      return fail(err.status, err.code, err.status === 401 ? 'No autenticado' : err.message);
    }
    console.error('[auth] error inesperado validando el JWT');
    return fail(401, 'invalid_token', 'No autenticado');
  }
}
