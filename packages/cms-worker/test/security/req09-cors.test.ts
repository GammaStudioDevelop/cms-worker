// Req. 9: sin Access-Control-Allow-Origin en /api/admin/*; en /api/public/* solo con publicCors.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { withAdminHeaders } from '../../src/core/headers';
import { callWorker, clearBucket, makeConfig, makeDevEnv, makeEnv } from '../helpers/security';

const EVIL = 'https://evil.example';
const ORIGIN = 'http://localhost';

function expectNoCors(res: Response) {
  expect(res.headers.get('access-control-allow-origin')).toBeNull();
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
}

describe('req. 9: /api/admin/* sin ACAO', () => {
  beforeEach(async () => {
    await clearBucket(env.BUCKET);
  });
  const cfg = makeConfig({ publicCors: { allowOrigins: ['https://allowed.example'] } });

  it('withAdminHeaders quita ACAO y pone no-store', () => {
    const res = withAdminHeaders(new Response('{}', { headers: { 'access-control-allow-origin': '*' } }));
    expectNoCors(res);
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('GET autenticado', async () => {
    const res = await callWorker(new Request(`${ORIGIN}/api/admin/data`, { headers: { origin: EVIL } }), makeDevEnv(), cfg);
    expectNoCors(res);
  });

  it('OPTIONS (preflight) -> 405 o 204 sin ACAO', async () => {
    const res = await callWorker(
      new Request(`${ORIGIN}/api/admin/save`, {
        method: 'OPTIONS',
        headers: { origin: EVIL, 'access-control-request-method': 'POST' },
      }),
      makeDevEnv(),
      cfg,
    );
    expect([204, 405]).toContain(res.status);
    expectNoCors(res);
  });

  it('error 401 sin autenticacion', async () => {
    const res = await callWorker(new Request('https://site.example/api/admin/data', { headers: { origin: EVIL } }), makeEnv(), makeConfig({ site: { url: 'https://site.example' } }));
    expect(res.status).toBe(401);
    expectNoCors(res);
  });

  it('error 403 de CSRF', async () => {
    const res = await callWorker(
      new Request(`${ORIGIN}/api/admin/save`, { method: 'POST', headers: { origin: EVIL, 'content-type': 'application/json' }, body: '{}' }),
      makeDevEnv(),
      cfg,
    );
    expect(res.status).toBe(403);
    expectNoCors(res);
  });

  it('error 404 y 405 dentro de /api/admin/*', async () => {
    for (const req of [
      new Request(`${ORIGIN}/api/admin/no-existe`, { headers: { origin: EVIL } }),
      new Request(`${ORIGIN}/api/admin/data`, { method: 'PATCH', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' }),
    ]) {
      const res = await callWorker(req, makeDevEnv(), cfg);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expectNoCors(res);
    }
  });

  it('error 500 de configuracion (sin ACCESS_AUD)', async () => {
    const res = await callWorker(new Request('https://site.example/api/admin/data', { headers: { origin: EVIL } }), makeEnv({ ACCESS_AUD: undefined }), makeConfig({ site: { url: 'https://site.example' } }));
    expect(res.status).toBe(500);
    expectNoCors(res);
  });
});

describe('req. 9: /api/public/* solo con publicCors', () => {
  it('sin publicCors no hay ACAO', async () => {
    const res = await callWorker(new Request(`${ORIGIN}/api/public/data`, { headers: { origin: EVIL } }), makeEnv(), makeConfig());
    expectNoCors(res);
  });

  it('con publicCors: solo el origen listado, nunca *', async () => {
    const cfg = makeConfig({ publicCors: { allowOrigins: ['https://allowed.example'] } });
    const ok = await callWorker(new Request(`${ORIGIN}/api/public/data`, { headers: { origin: 'https://allowed.example' } }), makeEnv(), cfg);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://allowed.example');
    const bad = await callWorker(new Request(`${ORIGIN}/api/public/data`, { headers: { origin: EVIL } }), makeEnv(), cfg);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });
});
