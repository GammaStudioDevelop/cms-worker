// Req. 2: CSRF en POST/PUT/PATCH/DELETE de /api/admin/*.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { checkCsrf } from '../../src/core/csrf';
import { callWorker, clearBucket, listKeys, makeConfig, makeDevEnv, multipart, pngBytes } from '../helpers/security';

const ORIGIN = 'http://localhost';
const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

function req(method: string, headers: Record<string, string>, body: BodyInit = '{}') {
  return new Request(`${ORIGIN}/api/admin/save`, { method, headers, body });
}

describe('req. 2: checkCsrf (unidad)', () => {
  it.each(METHODS)('%s con Origin distinto -> 403', (m) => {
    const r = checkCsrf(req(m, { origin: 'https://evil.example', 'content-type': 'application/json' }), { expect: 'json' });
    expect(r?.status).toBe(403);
  });

  it.each(METHODS)('%s sin Origin -> 403', (m) => {
    const r = checkCsrf(req(m, { 'content-type': 'application/json' }), { expect: 'json' });
    expect(r?.status).toBe(403);
  });

  it.each(METHODS)('%s text/plain con Origin correcto -> 415 o 403', (m) => {
    const r = checkCsrf(req(m, { origin: ORIGIN, 'content-type': 'text/plain' }), { expect: 'json' });
    expect([403, 415]).toContain(r?.status);
  });

  it.each(METHODS)('%s JSON con Origin correcto pasa', (m) => {
    const r = checkCsrf(req(m, { origin: ORIGIN, 'content-type': 'application/json' }), { expect: 'json' });
    expect(r).toBeNull();
  });

  it('upload con Content-Type JSON en vez de multipart -> 415', () => {
    const r = checkCsrf(req('POST', { origin: ORIGIN, 'content-type': 'application/json' }), { expect: 'multipart' });
    expect(r?.status).toBe(415);
  });

  it('el error es JSON { success:false }', async () => {
    const r = checkCsrf(req('POST', { origin: 'https://evil.example', 'content-type': 'application/json' }), { expect: 'json' });
    expect(r?.headers.get('content-type')).toContain('application/json');
    expect((await r!.json()) as { success: boolean }).toMatchObject({ success: false });
  });

  it('GET no exige Origin', () => {
    const r = checkCsrf(new Request(`${ORIGIN}/api/admin/data`), { expect: 'none' });
    expect(r).toBeNull();
  });
});

describe('req. 2: extremo a extremo con el worker', () => {
  beforeEach(() => clearBucket(env.BUCKET));
  const cfg = makeConfig();

  it('POST /api/admin/save con Origin ajeno -> 403 y no guarda', async () => {
    const res = await callWorker(
      req('POST', { origin: 'https://evil.example', 'content-type': 'application/json' }, JSON.stringify({ data: { a: 1 } })),
      makeDevEnv(),
      cfg,
    );
    expect(res.status).toBe(403);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('POST /api/admin/save sin Origin -> 403', async () => {
    const res = await callWorker(req('POST', { 'content-type': 'application/json' }, '{"data":{}}'), makeDevEnv(), cfg);
    expect(res.status).toBe(403);
  });

  it('POST /api/admin/save text/plain -> 415 o 403', async () => {
    const res = await callWorker(req('POST', { origin: ORIGIN, 'content-type': 'text/plain' }, '{"data":{}}'), makeDevEnv(), cfg);
    expect([403, 415]).toContain(res.status);
  });

  it.each(['PUT', 'PATCH', 'DELETE'])('%s /api/admin/save con Origin ajeno nunca tiene exito', async (m) => {
    const res = await callWorker(req(m, { origin: 'https://evil.example', 'content-type': 'application/json' }), makeDevEnv(), cfg);
    expect([403, 405]).toContain(res.status);
  });

  it('upload con Content-Type JSON -> 415', async () => {
    const res = await callWorker(
      new Request(`${ORIGIN}/api/admin/upload`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' }),
      makeDevEnv(),
      cfg,
    );
    expect(res.status).toBe(415);
  });

  it('upload multipart con Origin ajeno -> 403 y no guarda', async () => {
    const res = await callWorker(
      new Request(`${ORIGIN}/api/admin/upload`, {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
        body: multipart({ bytes: pngBytes(), type: 'image/png', name: 'a.png' }),
      }),
      makeDevEnv(),
      cfg,
    );
    expect(res.status).toBe(403);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });
});
