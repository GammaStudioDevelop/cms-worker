/**
 * Helpers de los tests de seguridad (req. 1-11). Todo se genera en el test:
 * ninguna clave ni secreto reales.
 */
import { env as workerEnv } from 'cloudflare:workers';
import { vi } from 'vitest';
import type { CmsConfig, CmsEnv } from '../../src/config';
import { createCmsWorker } from '../../src/index';

export const TEAM_DOMAIN = 'test-team.cloudflareaccess.com';
export const TEST_AUD = 'test-aud-0000';
export const ISSUER = `https://${TEAM_DOMAIN}`;
export const JWKS_URL = `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`;

/* ---------- base64url ---------- */

function b64url(input: ArrayBuffer | Uint8Array | string): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input as ArrayBuffer);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* ---------- JWT de Access (RS256) ---------- */

export interface TestKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey & { kid: string; alg: string; use: string };
}

export async function generateTestKey(kid: string): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  return { kid, privateKey: pair.privateKey, publicJwk: { ...jwk, kid, alg: 'RS256', use: 'sig' } };
}

export type Claims = Record<string, unknown>;

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** Claims válidos de un usuario. Poner un campo en `undefined` lo omite. */
export function userClaims(overrides: Claims = {}): Claims {
  const now = nowSec();
  return {
    iss: ISSUER,
    aud: [TEST_AUD],
    sub: 'user-1',
    email: 'admin@example.com',
    iat: now,
    nbf: now - 10,
    exp: now + 300,
    ...overrides,
  };
}

/** Variante Service Token: common_name y sin email. */
export function serviceTokenClaims(overrides: Claims = {}): Claims {
  return userClaims({ email: undefined, sub: '', common_name: 'ci-service-token.access', ...overrides });
}

export async function signJwt(key: TestKey, claims: Claims, headerOverrides: Claims = {}): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT', kid: key.kid, ...headerOverrides };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(sig)}`;
}

/* ---------- JWKS falso por fetch global ---------- */

export interface FakeJwks {
  /** Cantidad de descargas del JWKS. */
  readonly downloads: number;
  setKeys(keys: TestKey[]): void;
  restore(): void;
}

/**
 * Reemplaza globalThis.fetch: la URL del JWKS devuelve las claves publicas de prueba y cuenta
 * descargas; cualquier otro fetch pasa al fetch original. (La firma de `authenticate` no permite
 * inyectar fetch.)
 */
export function installFakeJwks(keys: TestKey[]): FakeJwks {
  let current = keys;
  let downloads = 0;
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    if (url.startsWith(JWKS_URL)) {
      downloads++;
      return new Response(JSON.stringify({ keys: current.map((k) => k.publicJwk), public_cert: {}, public_certs: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return original(input as RequestInfo, init);
  });
  return {
    get downloads() {
      return downloads;
    },
    setKeys(k) {
      current = k;
    },
    restore() {
      vi.unstubAllGlobals();
    },
  };
}

/* ---------- Entorno, config y worker ---------- */

export function makeEnv(overrides: Record<string, unknown> = {}): CmsEnv {
  const base: Record<string, unknown> = {
    BUCKET: workerEnv.BUCKET,
    DB: workerEnv.DB,
    CACHE: workerEnv.CACHE,
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: TEST_AUD,
  };
  const merged = { ...base, ...overrides };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return merged as unknown as CmsEnv;
}

/** Entorno con bypass de desarrollo: sirve para llegar a CSRF/rutas sin firmar JWT (usar URL localhost). */
export function makeDevEnv(overrides: Record<string, unknown> = {}): CmsEnv {
  return makeEnv({ ACCESS_DEV_BYPASS: 'true', ...overrides });
}

export function makeConfig(overrides: Partial<CmsConfig> = {}): CmsConfig {
  return {
    site: { url: 'http://localhost' },
    storage: { kind: 'r2-json' },
    access: { serviceTokens: 'reject' },
    ...overrides,
  };
}

export function fakeCtx(): ExecutionContext {
  return { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
}

/** Ejecuta una request contra createCmsWorker(config).fetch. */
export async function callWorker(request: Request, env: CmsEnv, config: CmsConfig = makeConfig()): Promise<Response> {
  return createCmsWorker(config).fetch(request, env, fakeCtx());
}

/* ---------- Datos de prueba ---------- */

/** Bytes con firma PNG valida (no hace falta que decodifique). */
export function pngBytes(extra = 32, fill = 0): Uint8Array {
  const out = new Uint8Array(8 + extra).fill(fill);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return out;
}

export function multipart(file: { bytes: Uint8Array | string; type: string; name?: string }, fields: Record<string, string> = {}): FormData {
  const form = new FormData();
  const part = file.bytes as unknown as string;
  form.set('file', new Blob([part], { type: file.type }), file.name ?? 'upload.bin');
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
}

export async function clearBucket(bucket: R2Bucket): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor });
    if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function listKeys(bucket: R2Bucket, prefix?: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    out.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function bodyJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { __notJson: text };
  }
}
