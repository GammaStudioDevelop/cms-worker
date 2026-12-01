// v0.3.0: rutas admin desactivadas (adminRoutes) y rutas propias bajo /api/admin/*: auth, CSRF,
// identity validada y siteAdminCsrf 'strict'.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CmsConfig, CmsRouteHelpers } from '../../src/config';
import { checkCsrf } from '../../src/core/csrf';
import { resetJwksCacheForTests } from '../../src/core/auth';
import {
  bodyJson,
  callWorker,
  generateTestKey,
  installFakeJwks,
  makeConfig,
  makeDevEnv,
  makeEnv,
  serviceTokenClaims,
  signJwt,
  userClaims,
  type FakeJwks,
  type TestKey,
} from '../helpers/security';

const ALL_OFF = { data: false, save: false, deploy: false, images: false, upload: false } as const;
const DISABLED_PATHS = ['/api/admin/data', '/api/admin/save', '/api/admin/deploy', '/api/admin/images', '/api/admin/upload'];

let key: TestKey;
let jwks: FakeJwks;
let calls: { path: string; identity: CmsRouteHelpers['identity'] }[];

function cfg(overrides: Partial<CmsConfig> = {}): CmsConfig {
  return makeConfig({
    site: { url: 'https://site.example' },
    adminRoutes: ALL_OFF,
    routes: async (request, _env, _ctx, h) => {
      calls.push({ path: new URL(request.url).pathname, identity: h.identity });
      return h.jsonOk({ site: true });
    },
    ...overrides,
  });
}

beforeAll(async () => {
  key = await generateTestKey('kid-a');
});
beforeEach(() => {
  calls = [];
  jwks = installFakeJwks([key]);
  resetJwksCacheForTests();
});
afterEach(() => jwks.restore());

describe('req. 13: auth en rutas desactivadas', () => {
  it.each(DISABLED_PATHS)('sin token => 401 JSON y routes no se ejecuta (%s)', async (path) => {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      const res = await callWorker(
        new Request(`https://site.example${path}`, { method, headers: { Origin: 'https://site.example' }, body: method === 'GET' ? null : '{}' }),
        makeEnv(),
        cfg(),
      );
      expect(res.status).toBe(401);
      expect((await bodyJson(res)).success).toBe(false);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect(calls).toEqual([]);
  });

  it('Service Token => rechazado (401/403) y routes no se ejecuta', async () => {
    const jwt = await signJwt(key, serviceTokenClaims());
    const res = await callWorker(
      new Request('https://site.example/api/admin/save', {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': jwt, Origin: 'https://site.example', 'Content-Type': 'application/json' },
        body: '{}',
      }),
      makeEnv(),
      cfg(),
    );
    expect([401, 403]).toContain(res.status);
    expect(calls).toEqual([]);
  });

  it('headers CF-Access-Client-Id/Secret solos no autentican', async () => {
    const res = await callWorker(
      new Request('https://site.example/api/admin/data', { headers: { 'CF-Access-Client-Id': 'x.access', 'CF-Access-Client-Secret': 'y' } }),
      makeEnv(),
      cfg(),
    );
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('bypass fuera de localhost no aplica (401)', async () => {
    const res = await callWorker(new Request('https://site.example/api/admin/data'), makeDevEnv(), cfg());
    expect(res.status).toBe(401);
  });
});

describe('req. 13: identity validada', () => {
  it('JWT de persona => identity.email, sin devBypass', async () => {
    const jwt = await signJwt(key, userClaims({ email: 'ana@example.com' }));
    const res = await callWorker(new Request('https://site.example/api/admin/data', { headers: { 'Cf-Access-Jwt-Assertion': jwt } }), makeEnv(), cfg());
    expect(res.status).toBe(200);
    expect(calls[0]!.identity).toEqual({ email: 'ana@example.com' });
  });

  it('el email viene del JWT, no de Cf-Access-Authenticated-User-Email', async () => {
    const jwt = await signJwt(key, userClaims({ email: 'ana@example.com' }));
    await callWorker(
      new Request('https://site.example/api/admin/propia', {
        headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Cf-Access-Authenticated-User-Email': 'evil@example.com' },
      }),
      makeEnv(),
      cfg(),
    );
    expect(calls[0]!.identity).toEqual({ email: 'ana@example.com' });
  });
});

describe('req. 13: Origin en rutas desactivadas y propias', () => {
  const dev = (path: string, init: RequestInit) => callWorker(new Request(`http://localhost${path}`, init), makeDevEnv(), cfg());

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s sin Origin => 403', async (method) => {
    for (const path of [...DISABLED_PATHS, '/api/admin/propia']) {
      const res = await dev(path, { method, headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(res.status).toBe(403);
      expect((await bodyJson(res)).code).toBe('forbidden_origin');
    }
    expect(calls).toEqual([]);
  });

  it('Origin ajeno => 403', async () => {
    const res = await dev('/api/admin/save', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("siteAdminCsrf default ('origin'): Content-Type no se valida (contrato v0.2.x)", async () => {
    const res = await dev('/api/admin/save', { method: 'POST', headers: { Origin: 'http://localhost', 'Content-Type': 'text/plain' }, body: '{}' });
    expect(res.status).toBe(200);
  });
});

describe("req. 13: siteAdminCsrf 'strict'", () => {
  const strict = (path: string, init: RequestInit) =>
    callWorker(new Request(`http://localhost${path}`, init), makeDevEnv(), cfg({ siteAdminCsrf: 'strict' }));
  const O = { Origin: 'http://localhost' };

  it.each(['text/plain', 'application/x-www-form-urlencoded', ''])('body con Content-Type "%s" => 415', async (type) => {
    const headers: Record<string, string> = { ...O };
    if (type) headers['Content-Type'] = type;
    const res = await strict('/api/admin/save', { method: 'POST', headers, body: 'a=1' });
    expect(res.status).toBe(415);
    expect((await bodyJson(res)).code).toBe('unsupported_media_type');
    expect(calls).toEqual([]);
  });

  it('application/json (con charset) y multipart pasan', async () => {
    expect((await strict('/api/admin/save', { method: 'POST', headers: { ...O, 'Content-Type': 'application/json; charset=utf-8' }, body: '{}' })).status).toBe(200);
    const form = new FormData();
    form.set('x', '1');
    expect((await strict('/api/admin/upload', { method: 'POST', headers: O, body: form })).status).toBe(200);
  });

  it('sin body (DELETE, POST vacío) no exige Content-Type', async () => {
    expect((await strict('/api/admin/propia/1', { method: 'DELETE', headers: O })).status).toBe(200);
    expect((await strict('/api/admin/propia', { method: 'POST', headers: O })).status).toBe(200);
  });

  it('GET no exige nada', async () => {
    expect((await strict('/api/admin/data', {})).status).toBe(200);
  });

  it('strict no afecta rutas internas activas (siguen con su propio CSRF)', async () => {
    const res = await callWorker(
      new Request('http://localhost/api/admin/save', { method: 'POST', headers: { ...O, 'Content-Type': 'text/plain' }, body: '{}' }),
      makeDevEnv(),
      makeConfig({ siteAdminCsrf: 'strict' }),
    );
    expect(res.status).toBe(415);
  });
});

describe("checkCsrf expect 'json-or-multipart' (helper para el sitio)", () => {
  const req = (init: RequestInit) => new Request('http://localhost/x', { method: 'POST', ...init, headers: { Origin: 'http://localhost', ...(init.headers as object) } });
  it('sin body pasa; con body text/plain => 415; json pasa', () => {
    expect(checkCsrf(req({}), { expect: 'json-or-multipart' })).toBeNull();
    expect(checkCsrf(req({ body: 'x', headers: { 'Content-Type': 'text/plain' } }), { expect: 'json-or-multipart' })?.status).toBe(415);
    expect(checkCsrf(req({ body: '{}', headers: { 'Content-Type': 'application/json' } }), { expect: 'json-or-multipart' })).toBeNull();
  });
  it('sigue exigiendo Origin', () => {
    const r = new Request('http://localhost/x', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    expect(checkCsrf(r, { expect: 'json-or-multipart' })?.status).toBe(403);
  });
});

// Body que manda un byte y nunca cierra (cliente lento / slowloris).
function neverEnding(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('x'));
    },
  });
}
const raceTimeout = (ms: number) => new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms));
const streamReq = (url: string, body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body, duplex: 'half' } as RequestInit);

describe('req. 13: rechazos con body sin leer (M1: nunca retienen la respuesta)', () => {
  it('host de producción: body que nunca cierra => 401 inmediato (cancel, sin drenar)', async () => {
    const t0 = Date.now();
    const req = streamReq('https://site.example/api/admin/save', neverEnding(), { Origin: 'https://site.example' });
    const res = await Promise.race([callWorker(req, makeEnv(), cfg()), raceTimeout(1500)]);
    expect(res).not.toBe('timeout');
    expect((res as Response).status).toBe(401);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('host de producción: 403 por Origin y 404/405 también inmediatos', async () => {
    const jwt = await signJwt(key, userClaims());
    const req = streamReq('https://site.example/api/admin/propia', neverEnding(), { 'Cf-Access-Jwt-Assertion': jwt });
    const res = await Promise.race([callWorker(req, makeEnv(), cfg()), raceTimeout(1500)]);
    expect(res).not.toBe('timeout');
    expect((res as Response).status).toBe(403);
  });

  it('localhost: body que nunca cierra => 401 como máximo al tope de tiempo (~2 s)', async () => {
    const t0 = Date.now();
    const req = streamReq('http://localhost/api/admin/save', neverEnding(), { Origin: 'http://localhost' });
    const res = await Promise.race([callWorker(req, makeEnv(), cfg()), raceTimeout(4000)]);
    const ms = Date.now() - t0;
    expect(res).not.toBe('timeout');
    expect((res as Response).status).toBe(401);
    expect(ms).toBeLessThan(3500);
  });

  it('localhost: body chico se drena (queda consumido); producción: se cancela', async () => {
    const local = new Request('http://localhost/api/admin/save', { method: 'POST', headers: { Origin: 'http://localhost' }, body: 'x'.repeat(5000) });
    expect((await callWorker(local, makeEnv(), cfg())).status).toBe(401);
    expect(local.bodyUsed).toBe(true);
    const prod = new Request('https://site.example/api/admin/save', { method: 'POST', headers: { Origin: 'https://site.example' }, body: 'x'.repeat(5000) });
    expect((await callWorker(prod, makeEnv(), cfg())).status).toBe(401);
  });
});

describe('req. 13: respuestas exitosas no se drenan (L1)', () => {
  const echoCfg = (routes: CmsConfig['routes']) => makeConfig({ site: { url: 'https://site.example' }, routes });

  it.each([
    ['new Response(request.body)', (request: Request) => new Response(request.body, { headers: { 'content-type': 'application/json' } })],
    ['pipeThrough', (request: Request) => new Response(request.body!.pipeThrough(new TransformStream()))],
  ])('ruta propia que devuelve %s => 200 con el body (producción y localhost)', async (_n, handler) => {
    const jwt = await signJwt(key, userClaims());
    const cfgEcho = echoCfg(async (request) => handler(request));
    const prod = new Request('https://site.example/api/admin/echo', {
      method: 'POST',
      headers: { Origin: 'https://site.example', 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': jwt },
      body: '{"a":1}',
    });
    const r1 = await Promise.race([callWorker(prod, makeEnv(), cfgEcho), raceTimeout(1500)]);
    expect(r1).not.toBe('timeout');
    expect((r1 as Response).status).toBe(200);
    expect(await (r1 as Response).text()).toBe('{"a":1}');

    const local = new Request('http://localhost/api/admin/echo', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });
    const r2 = await callWorker(local, makeDevEnv(), cfgEcho);
    expect(r2.status).toBe(200);
    expect(await r2.text()).toBe('{"a":1}');
  });

  it('200 de una ruta propia que no leyó el body: el body no se toca', async () => {
    const own = new Request('http://localhost/api/admin/propia', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });
    const res = await callWorker(own, makeDevEnv(), cfg());
    expect(await bodyJson(res)).toEqual({ success: true, site: true });
    expect(own.bodyUsed).toBe(false);
  });

  it('>= 400 de una ruta propia que no leyó el body: en localhost se drena', async () => {
    const c = cfg({ routes: async (_r, _e, _x, h) => h.jsonError(404, 'no', 'not_found') });
    const own = new Request('http://localhost/api/admin/propia', {
      method: 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });
    expect((await callWorker(own, makeDevEnv(), c)).status).toBe(404);
    expect(own.bodyUsed).toBe(true);
  });
});
