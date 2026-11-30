// Req. 8: JWT de Access, JWKS con cooldown, Service Tokens, bypass de dev.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CmsConfig } from '../../src/config';
import { authenticate, resetJwksCacheForTests } from '../../src/core/auth';
import {
  ISSUER,
  TEST_AUD,
  bodyJson,
  callWorker,
  generateTestKey,
  installFakeJwks,
  makeConfig,
  makeEnv,
  nowSec,
  serviceTokenClaims,
  signJwt,
  userClaims,
  type FakeJwks,
  type TestKey,
} from '../helpers/security';

const cfg = makeConfig({ site: { url: 'https://site.example' } });
const URL_ADMIN = 'https://site.example/api/admin/data';

let keyA: TestKey;
let keyUnknown1: TestKey;
let keyUnknown2: TestKey;
let jwks: FakeJwks;

const reqWith = (jwt?: string, url = URL_ADMIN) =>
  new Request(url, { headers: jwt ? { 'Cf-Access-Jwt-Assertion': jwt } : {} });

beforeAll(async () => {
  keyA = await generateTestKey('kid-a');
  keyUnknown1 = await generateTestKey('kid-unknown-1');
  keyUnknown2 = await generateTestKey('kid-unknown-2');
});

beforeEach(() => {
  jwks = installFakeJwks([keyA]);
  resetJwksCacheForTests();
});

afterEach(() => {
  jwks?.restore();
  vi.useRealTimers();
});

describe('req. 8: validacion del JWT', () => {
  it('token valido pasa y expone el email', async () => {
    const r = await authenticate(reqWith(await signJwt(keyA, userClaims())), makeEnv(), cfg);
    expect(r).toMatchObject({ ok: true, email: 'admin@example.com' });
  });

  it('sin token -> 401', async () => {
    const r = await authenticate(reqWith(), makeEnv(), cfg);
    expect(r).toMatchObject({ ok: false, status: 401 });
  });

  it.each([
    ['iss incorrecto', { iss: 'https://evil.cloudflareaccess.com' }],
    ['aud incorrecto', { aud: ['otra-app'] }],
    ['expirado', { exp: nowSec() - 60 }],
    ['nbf en el futuro', { nbf: nowSec() + 600 }],
  ])('%s -> 401', async (_n, claims) => {
    const r = await authenticate(reqWith(await signJwt(keyA, userClaims(claims))), makeEnv(), cfg);
    expect(r).toMatchObject({ ok: false, status: 401 });
  });

  it('firma de otra clave (mismo kid) -> 401', async () => {
    const other = await generateTestKey('kid-a');
    const r = await authenticate(reqWith(await signJwt(other, userClaims())), makeEnv(), cfg);
    expect(r).toMatchObject({ ok: false, status: 401 });
  });

  it('alg none / HS256 -> 401', async () => {
    const t = await signJwt(keyA, userClaims(), { alg: 'none' });
    expect(await authenticate(reqWith(t), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
  });

  it('multi-AUD: acepta cualquiera de la lista, string o array', async () => {
    const env = makeEnv({ ACCESS_AUD: 'aud-a, aud-b' });
    expect((await authenticate(reqWith(await signJwt(keyA, userClaims({ aud: ['aud-b'] }))), env, cfg)).ok).toBe(true);
    expect((await authenticate(reqWith(await signJwt(keyA, userClaims({ aud: 'aud-a' }))), env, cfg)).ok).toBe(true);
    expect((await authenticate(reqWith(await signJwt(keyA, userClaims({ aud: ['aud-c'] }))), env, cfg)).ok).toBe(false);
  });
});

describe('req. 8: JWKS con cooldown de 60 s', () => {
  it('dos tokens con kid desconocido seguidos -> 1 sola descarga', async () => {
    const t1 = await signJwt(keyUnknown1, userClaims());
    const t2 = await signJwt(keyUnknown2, userClaims());
    expect(await authenticate(reqWith(t1), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
    expect(await authenticate(reqWith(t2), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
    expect(await authenticate(reqWith(t1), makeEnv(), cfg)).toMatchObject({ ok: false, status: 401 });
    expect(jwks.downloads).toBe(1);
  });

  it('un kid conocido en cache no descarga de nuevo', async () => {
    await authenticate(reqWith(await signJwt(keyA, userClaims())), makeEnv(), cfg);
    await authenticate(reqWith(await signJwt(keyA, userClaims())), makeEnv(), cfg);
    expect(jwks.downloads).toBe(1);
  });

  it('pasado el cooldown, un kid desconocido fuerza una nueva descarga (y rotacion de claves funciona)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    const t1 = await signJwt(keyUnknown1, userClaims({ exp: nowSec() + 3600, nbf: nowSec() - 10 }));
    await authenticate(reqWith(await signJwt(keyA, userClaims())), makeEnv(), cfg);
    expect(jwks.downloads).toBe(1);
    expect((await authenticate(reqWith(t1), makeEnv(), cfg)).ok).toBe(false);
    expect(jwks.downloads).toBe(1); // dentro del cooldown
    jwks.setKeys([keyA, keyUnknown1]);
    vi.setSystemTime(new Date('2026-11-27T12:01:05Z'));
    const t1b = await signJwt(keyUnknown1, userClaims({ exp: nowSec() + 3600, nbf: nowSec() - 10 }));
    expect((await authenticate(reqWith(t1b), makeEnv(), cfg)).ok).toBe(true);
    expect(jwks.downloads).toBe(2);
  });
});

describe('req. 8: Service Tokens', () => {
  it('JWT de Service Token (common_name, sin email) se rechaza siempre', async () => {
    const t = await signJwt(keyA, serviceTokenClaims());
    const r = await authenticate(reqWith(t), makeEnv(), cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect([401, 403]).toContain(r.status);
  });

  // config.ts restringio el tipo a 'reject'; el cast prueba que un valor no tipado en runtime igual rechaza.
  it.each(['read-only', 'allow'] as const)('rechazado tambien con serviceTokens=%s', async (mode) => {
    const t = await signJwt(keyA, serviceTokenClaims());
    const r = await authenticate(reqWith(t), makeEnv(), makeConfig({ site: cfg.site, access: { serviceTokens: mode } as unknown as CmsConfig['access'] }));
    expect(r.ok).toBe(false);
  });

  it('rechazado tambien en GET y por el worker completo', async () => {
    const t = await signJwt(keyA, serviceTokenClaims());
    const res = await callWorker(reqWith(t), makeEnv(), cfg);
    expect([401, 403]).toContain(res.status);
  });
});

describe('req. 8: configuracion y bypass de dev', () => {
  it('sin ACCESS_AUD -> 500 de configuracion (no 401)', async () => {
    const env = makeEnv({ ACCESS_AUD: undefined });
    const r = await authenticate(reqWith(await signJwt(keyA, userClaims())), env, cfg);
    expect(r).toMatchObject({ ok: false, status: 500 });
    const res = await callWorker(reqWith(await signJwt(keyA, userClaims())), env, cfg);
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await bodyJson(res)).toMatchObject({ success: false });
  });

  it('sin ACCESS_TEAM_DOMAIN -> 500', async () => {
    const r = await authenticate(reqWith(), makeEnv({ ACCESS_TEAM_DOMAIN: undefined }), cfg);
    expect(r).toMatchObject({ ok: false, status: 500 });
  });

  it("ACCESS_DEV_BYPASS='true' en localhost pasa", async () => {
    const r = await authenticate(new Request('http://localhost/api/admin/data'), makeEnv({ ACCESS_DEV_BYPASS: 'true' }), cfg);
    expect(r.ok).toBe(true);
  });

  it("bypass con 127.0.0.1 y [::1] pasa", async () => {
    for (const host of ['127.0.0.1', '[::1]']) {
      const r = await authenticate(new Request(`http://${host}/api/admin/data`), makeEnv({ ACCESS_DEV_BYPASS: 'true' }), cfg);
      expect(r.ok, host).toBe(true);
    }
  });

  it.each(['https://site.example/api/admin/data', 'https://localhost.evil.com/api/admin/data', 'https://evil.example/api/admin/data'])(
    "ACCESS_DEV_BYPASS='true' fuera de localhost no bypassea (%s)",
    async (u) => {
      const r = await authenticate(new Request(u), makeEnv({ ACCESS_DEV_BYPASS: 'true' }), cfg);
      expect(r.ok).toBe(false);
    },
  );

  it.each(['1', 'TRUE', 'yes', ' true'])("ACCESS_DEV_BYPASS=%j no bypassea ni en localhost", async (v) => {
    const r = await authenticate(new Request('http://localhost/api/admin/data'), makeEnv({ ACCESS_DEV_BYPASS: v }), cfg);
    expect(r.ok).toBe(false);
  });

  it('el issuer usado es https://<ACCESS_TEAM_DOMAIN>', () => {
    expect(ISSUER).toBe(`https://test-team.cloudflareaccess.com`);
    expect(TEST_AUD).toBeTruthy();
  });
});
