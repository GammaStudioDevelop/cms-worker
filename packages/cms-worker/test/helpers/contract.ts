/**
 * Helpers de los tests de contrato: crean el worker con la config de cada variante,
 * arman requests autenticados (bypass de dev), siembran R2 y falsean el deploy hook.
 * No dependen de los helpers de seguridad (JWT, JWKS).
 */
import { env as baseEnv } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { vi } from 'vitest';
import { createCmsWorker } from '../../src/index';
import type { CmsConfig, CmsEnv, CmsWorker } from '../../src/index';

import dataA from '../fixtures/variante-a/data.json?raw';
import productsA from '../fixtures/variante-a/products.json?raw';
import dataB from '../fixtures/variante-b/data.json?raw';
import productsB from '../fixtures/variante-b/products.json?raw';
import accessoriesB from '../fixtures/variante-b/accessories.json?raw';
import dataC from '../fixtures/variante-c/data.json?raw';
import productsC from '../fixtures/variante-c/products.json?raw';

export type Json = Record<string, any>;

// ---------------------------------------------------------------- variantes

export interface Variant {
  name: 'a' | 'b' | 'c';
  /** Prefijo público de imágenes. */
  prefix: '/images/' | '/media/';
  /** Prefijo de keys en R2 (sin barra inicial). */
  keyPrefix: 'images/' | 'media/';
  collections: string[];
  config: CmsConfig;
  data: Json;
  products: Json;
  accessories?: Json;
}

const parse = (s: string): Json => JSON.parse(s) as Json;

export const VARIANTS: Record<Variant['name'], Variant> = {
  a: {
    name: 'a',
    prefix: '/images/',
    keyPrefix: 'images/',
    collections: ['products'],
    config: {
      site: { url: 'https://a.example.test' },
      storage: { kind: 'r2-json', collections: ['products'] },
      access: { serviceTokens: 'reject' },
      images: { prefix: '/images/', avifForHero: true },
      deploy: { allowedHosts: ['hooks.example.test'] },
    },
    data: parse(dataA),
    products: parse(productsA),
  },
  b: {
    name: 'b',
    prefix: '/images/',
    keyPrefix: 'images/',
    collections: ['products', 'accessories'],
    config: {
      site: { url: 'https://b.example.test' },
      storage: { kind: 'r2-json', collections: ['products', 'accessories'] },
      access: { serviceTokens: 'reject' },
      images: { prefix: '/images/', removeBackground: true },
      deploy: { allowedHosts: ['hooks.example.test'] },
    },
    data: parse(dataB),
    products: parse(productsB),
    accessories: parse(accessoriesB),
  },
  c: {
    name: 'c',
    prefix: '/media/',
    keyPrefix: 'media/',
    collections: ['products'],
    config: {
      site: { url: 'https://c.example.test' },
      storage: { kind: 'r2-json', collections: ['products'] },
      access: { serviceTokens: 'reject' },
      images: { prefix: '/media/', absoluteUrls: false },
      deploy: { allowedHosts: ['hooks.example.test'] },
    },
    data: parse(dataC),
    products: parse(productsC),
  },
};

export const ALL_VARIANTS: Variant[] = [VARIANTS.a, VARIANTS.b, VARIANTS.c];

/** Deep clone para que un test no contamine el fixture compartido. */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// ---------------------------------------------------------------- R2

export const R2_KEYS = {
  data: 'data/data.json',
  products: 'data/products.json',
  accessories: 'data/accessories.json',
  settings: 'private/settings.json',
} as const;

export async function clearBucket(): Promise<void> {
  const bucket = baseEnv.BUCKET;
  for (;;) {
    const page = await bucket.list({ limit: 500 });
    if (page.objects.length === 0) break;
    await bucket.delete(page.objects.map((o) => o.key));
    if (!page.truncated) break;
  }
}

export async function listKeys(prefix?: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await baseEnv.BUCKET.list({ prefix, cursor });
    out.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function putJson(key: string, value: unknown): Promise<void> {
  await baseEnv.BUCKET.put(key, JSON.stringify(value, null, 2), {
    httpMetadata: { contentType: 'application/json' },
  });
}

export async function readJson(key: string): Promise<Json | null> {
  const obj = await baseEnv.BUCKET.get(key);
  return obj ? ((await obj.json()) as Json) : null;
}

/** Siembra data/products(/accessories) de la variante tal como los guardaría el CMS. */
export async function seedSite(v: Variant, overrides: { data?: Json; products?: Json; accessories?: Json } = {}) {
  await putJson(R2_KEYS.data, overrides.data ?? v.data);
  await putJson(R2_KEYS.products, overrides.products ?? v.products);
  if (v.accessories || overrides.accessories) {
    await putJson(R2_KEYS.accessories, overrides.accessories ?? v.accessories);
  }
}

export async function seedImage(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
  await baseEnv.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
}

// ---------------------------------------------------------------- bytes de imagen mínimos

const b64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const IMG = {
  /** PNG 1x1. */
  png: b64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  /** JPEG 1x1. */
  jpeg: b64(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  ),
  /** WebP 1x1 (lossless). */
  webp: b64('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='),
  /** Cabecera ISO-BMFF `ftyp avif` mínima: la detección es por magic bytes. */
  avif: Uint8Array.from([
    0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00, 0x61, 0x76, 0x69,
    0x66, 0x6d, 0x69, 0x66, 0x31, 0x6d, 0x69, 0x61, 0x66, 0x00, 0x00, 0x00, 0x00,
  ]),
} as const;

export const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif' } as const;

// ---------------------------------------------------------------- site (worker + requests)

export interface SiteOptions {
  /** Pisa partes de la config de la variante. */
  config?: (c: CmsConfig) => CmsConfig;
  /** Vars/secrets extra (p. ej. DEPLOY_HOOK_URL). */
  env?: Record<string, unknown>;
}

export interface CallInit {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  /** false: sin bypass y en un host público (para probar 401). Default true. */
  auth?: boolean;
  /** Origin explícito; default el del request en métodos no seguros. null = sin Origin. */
  origin?: string | null;
}

const LOCAL = 'http://localhost';
const PUBLIC_HOST = 'https://site.example.test';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function envWith(extra: Record<string, unknown>): CmsEnv {
  return new Proxy(baseEnv as unknown as Record<string | symbol, unknown>, {
    get: (t, k) => (typeof k === 'string' && k in extra ? extra[k] : t[k]),
    has: (t, k) => (typeof k === 'string' && k in extra) || k in t,
  }) as unknown as CmsEnv;
}

export class Site {
  private _worker?: CmsWorker;
  readonly config: CmsConfig;
  readonly env: CmsEnv;

  constructor(
    readonly variant: Variant,
    opts: SiteOptions = {},
  ) {
    this.config = opts.config ? opts.config(clone(variant.config)) : variant.config;
    this.env = envWith({ ACCESS_DEV_BYPASS: 'true', ...(opts.env ?? {}) });
  }

  /** Se crea al primer uso: mientras la librería sea un stub, cada test falla con "not implemented". */
  get worker(): CmsWorker {
    return (this._worker ??= createCmsWorker(this.config));
  }

  async call(path: string, init: CallInit = {}): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase();
    const auth = init.auth !== false;
    const base = auth ? LOCAL : PUBLIC_HOST;
    const headers = new Headers(init.headers);
    if (!SAFE.has(method) && init.origin !== null) headers.set('Origin', init.origin ?? base);
    const req = new Request(base + path, { method, headers, body: init.body ?? null });
    const env = auth ? this.env : envWith({ ACCESS_DEV_BYPASS: undefined });
    const ctx = createExecutionContext();
    const res = await this.worker.fetch(req, env, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }

  get(path: string, init: CallInit = {}) {
    return this.call(path, { ...init, method: 'GET' });
  }

  /** POST con body JSON (string crudo o valor serializable). */
  postJson(path: string, body: unknown, init: CallInit = {}) {
    return this.call(path, {
      ...init,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...init.headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  postForm(path: string, form: FormData, init: CallInit = {}) {
    return this.call(path, { ...init, method: 'POST', body: form });
  }

  async adminData(): Promise<Json> {
    return (await (await this.get('/api/admin/data')).json()) as Json;
  }

  save(body: unknown) {
    return this.postJson('/api/admin/save', body);
  }

  upload(opts: UploadOpts) {
    return this.postForm('/api/admin/upload', uploadForm(opts));
  }
}

export const createSite = (v: Variant, opts?: SiteOptions) => new Site(v, opts);

// ---------------------------------------------------------------- urls de imagen (C6)

/** Origin de los requests autenticados de los tests. */
export const TEST_ORIGIN = 'http://localhost';

/** url esperada para un nombre final: absoluta (A, B) o relativa (C), con la key codificada. */
export function expectedImageUrl(v: Variant, name: string): string {
  const path = `${v.prefix}${encodeURIComponent(name)}`;
  return v.config.images?.absoluteUrls === false ? path : `${TEST_ORIGIN}${path}`;
}

/** Path (sin origin) de una url de imagen, absoluta o relativa, para hacer GET. */
export const urlPath = (url: string): string => new URL(url, TEST_ORIGIN).pathname;

// ---------------------------------------------------------------- upload

export interface UploadOpts {
  bytes: Uint8Array;
  /** Nombre del archivo del File (y fallback de filename). */
  fileName?: string;
  type?: string;
  /** Campo `filename` del form; undefined = no se manda. */
  filename?: string;
  avif?: '0' | '1';
  optimize?: '0' | '1';
}

export function uploadForm(o: UploadOpts): FormData {
  const form = new FormData();
  form.set('file', new File([o.bytes], o.fileName ?? 'upload.bin', { type: o.type ?? 'application/octet-stream' }));
  if (o.filename !== undefined) form.set('filename', o.filename);
  if (o.avif !== undefined) form.set('avif', o.avif);
  if (o.optimize !== undefined) form.set('optimize', o.optimize);
  return form;
}

// ---------------------------------------------------------------- deploy hook falso

export const HOOK_URL = 'https://hooks.example.test/deploy/secret-token-0123456789';
export const HOOK_SECRET_PART = 'secret-token-0123456789';

export interface HookCall {
  url: string;
  method: string;
  headers: Headers;
}

/**
 * Reemplaza globalThis.fetch: atiende solo al host del hook falso; cualquier otra
 * salida lanza (no hay requests reales). `mode`: 'ok' | 'fail' (500) | 'hang' (solo termina al abortar).
 */
export function mockHook(mode: 'ok' | 'fail' | 'hang' = 'ok') {
  const calls: HookCall[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const url = req.url;
    if (new URL(url).hostname !== 'hooks.example.test') throw new Error(`unexpected outbound request: ${url}`);
    calls.push({ url, method: req.method, headers: new Headers(req.headers) });
    if (mode === 'hang') {
      const signal = init?.signal ?? req.signal;
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')));
      });
    }
    return new Response('{}', { status: mode === 'ok' ? 200 : 500 });
  });
  return { calls, spy };
}

// ---------------------------------------------------------------- aserciones de forma

/** Error JSON del contrato: { success:false, error:string, code?:string }. */
export async function expectJsonError(res: Response, status: number, code?: string): Promise<Json> {
  const { expect } = await import('vitest');
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type') ?? '').toMatch(/application\/json/i);
  const body = (await res.json()) as Json;
  expect(body.success).toBe(false);
  expect(typeof body.error).toBe('string');
  if (code !== undefined) expect(body.code).toBe(code);
  return body;
}
