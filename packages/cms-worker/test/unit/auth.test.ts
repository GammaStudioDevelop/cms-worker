// Tests unitarios de core/auth.ts (complementan test/security/req08-jwks-auth.test.ts).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticate, resetJwksCacheForTests } from '../../src/core/auth';
import {
  JWKS_URL,
  generateTestKey,
  installFakeJwks,
  makeConfig,
  makeEnv,
  nowSec,
  signJwt,
  userClaims,
  type FakeJwks,
  type TestKey,
} from '../helpers/security';

const cfg = makeConfig({ site: { url: 'https://site.example' } });
const URL_ADMIN = 'https://site.example/api/admin/data';

let keyA: TestKey;
let keyB: TestKey;
let jwks: FakeJwks;

const withHeader = (jwt: string) => new Request(URL_ADMIN, { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
const withCookie = (cookie: string) => new Request(URL_ADMIN, { headers: { cookie } });

function b64url(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

beforeAll(async () => {
  keyA = await generateTestKey('kid-a');
  keyB = await generateTestKey('kid-b');
});

beforeEach(() => {
  jwks = installFakeJwks([keyA]);
  resetJwksCacheForTests();
});

afterEach(() => {
  jwks?.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('auth: origen del token', () => {
  it('acepta la cookie CF_Authorization si no hay header', async () => {
    const t = await signJwt(keyA, userClaims());
    const r = await authenticate(withCookie(`foo=1; CF_Authorization=${t}; bar=2`), makeEnv(), cfg);
    expect(r).toMatchObject({ ok: true, email: 'admin@example.com' });
  });

  it('el header tiene prioridad sobre la cookie', async () => {
    const good = await signJwt(keyA, userClaims());
    const req = new Request(URL_ADMIN, {
      headers: { 'Cf-Access-Jwt-Assertion': 'basura', cookie: `CF_Authorization=${good}` },
    });
    expect(await authenticate(req, makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });

  it('ignora Cf-Access-Authenticated-User-Email sin JWT', async () => {
    const req = new Request(URL_ADMIN, { headers: { 'Cf-Access-Authenticated-User-Email': 'admin@example.com' } });
    expect(await authenticate(req, makeEnv(), cfg)).toMatchObject({ ok: false, status: 401, code: 'unauthenticated' });
  });
});

describe('auth: tokens mal formados -> 401 sin descargar el JWKS', () => {
  it.each([
    ['vacío de partes', 'a.b'],
    ['cuatro partes', 'a.b.c.d'],
    ['parte vacía', 'a..c'],
    ['header no JSON', `${b64url('nojson')}.${b64url('{}')}.sig`],
    ['header array', `${b64url('[]')}.${b64url('{}')}.sig`],
    ['caracteres inválidos', 'a$b.c.d'],
  ])('%s', async (_n, token) => {
    expect(await authenticate(withHeader(token), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
    expect(jwks.downloads).toBe(0);
  });

  it('token gigante', async () => {
    expect(await authenticate(withHeader('a'.repeat(9000)), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });

  it.each(['none', 'HS256', 'RS512', 'PS256'])('alg %s -> 401', async (alg) => {
    const t = await signJwt(keyA, userClaims(), { alg });
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
    expect(jwks.downloads).toBe(0);
  });

  it('sin kid -> 401', async () => {
    const t = await signJwt(keyA, userClaims(), { kid: undefined });
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });

  it('payload alterado tras firmar -> 401', async () => {
    const t = await signJwt(keyA, userClaims());
    const [h, , s] = t.split('.');
    const forged = `${h}.${b64url(JSON.stringify(userClaims({ email: 'otro@example.com' })))}.${s}`;
    expect(await authenticate(withHeader(forged), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });
});

describe('auth: claims', () => {
  it('sin exp -> 401', async () => {
    const t = await signJwt(keyA, userClaims({ exp: undefined }));
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });

  it('nbf dentro de la tolerancia de 60 s pasa', async () => {
    const t = await signJwt(keyA, userClaims({ nbf: nowSec() + 30 }));
    expect((await authenticate(withHeader(t), makeEnv(), cfg)).ok).toBe(true);
  });

  it('aud no string no se acepta', async () => {
    const t = await signJwt(keyA, userClaims({ aud: [{ x: 1 }] }));
    expect((await authenticate(withHeader(t), makeEnv(), cfg)).ok).toBe(false);
  });

  it('ACCESS_TEAM_DOMAIN con https:// y barra final se normaliza', async () => {
    const env = makeEnv({ ACCESS_TEAM_DOMAIN: 'https://test-team.cloudflareaccess.com/' });
    expect((await authenticate(withHeader(await signJwt(keyA, userClaims())), env, cfg)).ok).toBe(true);
  });

  it('ACCESS_TEAM_DOMAIN con path -> 500 de configuración', async () => {
    const env = makeEnv({ ACCESS_TEAM_DOMAIN: 'evil.example/x?' });
    expect(await authenticate(withHeader('a.b.c'), env, cfg)).toMatchObject({ ok: false, status: 500 });
  });

  it('ACCESS_AUD solo con comas/espacios -> 500', async () => {
    expect(await authenticate(withHeader('a.b.c'), makeEnv({ ACCESS_AUD: ' , ' }), cfg)).toMatchObject({
      ok: false,
      status: 500,
      code: 'access_not_configured',
    });
  });
});

describe('auth: Service Tokens', () => {
  it('common_name con email igual se rechaza (403)', async () => {
    const t = await signJwt(keyA, userClaims({ common_name: 'svc.access' }));
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 403 });
  });

  it('sin email ni common_name se rechaza', async () => {
    const t = await signJwt(keyA, userClaims({ email: undefined }));
    expect((await authenticate(withHeader(t), makeEnv(), cfg)).ok).toBe(false);
  });
});

describe('auth: bypass de dev', () => {
  it('devuelve devBypass sin email y sin pedir ACCESS_*', async () => {
    const env = makeEnv({ ACCESS_DEV_BYPASS: 'true', ACCESS_AUD: undefined, ACCESS_TEAM_DOMAIN: undefined });
    expect(await authenticate(new Request('http://localhost:8787/api/admin/data'), env, cfg)).toEqual({
      ok: true,
      devBypass: true,
    });
  });

  it('localhost sin la variable no bypassea', async () => {
    expect((await authenticate(new Request('http://localhost/api/admin/data'), makeEnv(), cfg)).ok).toBe(false);
  });
});

describe('auth: JWKS', () => {
  it('requests concurrentes comparten una sola descarga', async () => {
    const t = await signJwt(keyA, userClaims());
    const rs = await Promise.all([1, 2, 3, 4].map(() => authenticate(withHeader(t), makeEnv(), cfg)));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(jwks.downloads).toBe(1);
  });

  it('vencido el TTL de 1 h se vuelve a descargar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    await authenticate(withHeader(await signJwt(keyA, userClaims())), makeEnv(), cfg);
    vi.setSystemTime(new Date('2026-11-27T13:00:01Z'));
    expect((await authenticate(withHeader(await signJwt(keyA, userClaims())), makeEnv(), cfg)).ok).toBe(true);
    expect(jwks.downloads).toBe(2);
  });

  it('kid nuevo tras el cooldown se encuentra (rotación)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    await authenticate(withHeader(await signJwt(keyA, userClaims())), makeEnv(), cfg);
    jwks.setKeys([keyB]);
    vi.setSystemTime(new Date('2026-11-27T12:01:00Z'));
    expect((await authenticate(withHeader(await signJwt(keyB, userClaims())), makeEnv(), cfg)).ok).toBe(true);
    expect(jwks.downloads).toBe(2);
  });

  it('JWKS caído -> 500 y no se reintenta antes de 60 s', async () => {
    jwks.restore();
    let calls = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
      if (url.startsWith(JWKS_URL)) calls++;
      return new Response('down', { status: 503 });
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = await signJwt(keyA, userClaims());
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 500, code: 'jwks_unavailable' });
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 500 });
    expect(calls).toBe(1);
  });

  it('JWKS sin claves RSA válidas -> 500', async () => {
    jwks.restore();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ keys: [{ kty: 'EC', kid: 'x' }] }), { status: 200 }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = await signJwt(keyA, userClaims());
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 500 });
  });

  it('JWK publicada con alg distinto de RS256 no se usa', async () => {
    jwks.setKeys([{ ...keyA, publicJwk: { ...keyA.publicJwk, alg: 'RS512' } }]);
    const t = await signJwt(keyA, userClaims());
    expect(await authenticate(withHeader(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });
});
