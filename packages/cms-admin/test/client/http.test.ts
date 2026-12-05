import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminFetch, adminRequest, configureAdminFetch, setHandoffPath, CmsAccessError, CmsHttpError, CmsNetworkError } from '../../src/client/http';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(impl: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => impl(String(url), init ?? {}));
  const onAccessExpired = vi.fn();
  configureAdminFetch({ base: '/api/admin', fetchImpl: fn as unknown as typeof fetch, onAccessExpired });
  return { fn, onAccessExpired };
}

describe('adminFetch', () => {
  beforeEach(() => setHandoffPath(null));

  it('ok: JSON, no-store, same-origin, no toca window.fetch', async () => {
    const original = globalThis.fetch;
    const { fn } = setup(() => json({ a: 1 }));
    expect(await adminFetch('/data', { query: { x: 1, y: undefined } })).toEqual({ a: 1 });
    const [url, init] = fn.mock.calls[0]!;
    expect(url).toBe('/api/admin/data?x=1');
    expect(init!.cache).toBe('no-store');
    expect(init!.credentials).toBe('same-origin');
    expect(globalThis.fetch).toBe(original);
  });

  it('envía JSON con Content-Type', async () => {
    const { fn } = setup(() => json({ ok: true }));
    await adminFetch('/save', { method: 'POST', json: { k: 1 } });
    const init = fn.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(init.body).toBe('{"k":1}');
  });

  it('409 -> CmsHttpError con error/code/body', async () => {
    setup(() => json({ error: 'Conflicto', code: 'conflict', ids: ['a'] }, 409));
    const err = await adminFetch('/save', { method: 'POST' }).catch((e) => e);
    expect(err).toBeInstanceOf(CmsHttpError);
    expect(err.status).toBe(409);
    expect(err.code).toBe('conflict');
    expect(err.isConflict).toBe(true);
    expect(err.message).toBe('Conflicto');
    expect(err.body.ids).toEqual(['a']);
  });

  it('401 / 403 HTML / 200 HTML / redirect -> CmsAccessError y avisa', async () => {
    const html = (status: number) => new Response('<html>login</html>', { status, headers: { 'content-type': 'text/html' } });
    for (const make of [() => new Response('', { status: 401 }), () => html(403), () => html(200)]) {
      const { onAccessExpired } = setup(make);
      await expect(adminFetch('/data')).rejects.toBeInstanceOf(CmsAccessError);
      expect(onAccessExpired).toHaveBeenCalledOnce();
    }
    const redirected = json({ a: 1 });
    Object.defineProperty(redirected, 'redirected', { value: true });
    setup(() => redirected);
    await expect(adminFetch('/data')).rejects.toBeInstanceOf(CmsAccessError);
  });

  it('403 JSON del backend es CmsHttpError (no Access)', async () => {
    setup(() => json({ error: 'Origen no permitido', code: 'csrf' }, 403));
    const err = await adminFetch('/save', { method: 'POST' }).catch((e) => e);
    expect(err).toBeInstanceOf(CmsHttpError);
    expect(err.code).toBe('csrf');
  });

  it('error de red -> CmsNetworkError', async () => {
    setup(() => {
      throw new TypeError('Failed to fetch');
    });
    const err = await adminRequest('/data').catch((e) => e);
    expect(err).toBeInstanceOf(CmsNetworkError);
    expect(err.cause).toBeInstanceOf(TypeError);
  });

  const online = () => Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  afterEach(() => void Reflect.deleteProperty(navigator, 'onLine'));

  it('corte de red real: no avisa sesión vencida', async () => {
    online();
    const { fn, onAccessExpired } = setup(() => {
      throw new TypeError('Failed to fetch');
    });
    await adminRequest('/save', { method: 'POST' }).catch(() => {});
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn.mock.calls[1]![1]!).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(onAccessExpired).not.toHaveBeenCalled();
  });

  it('falla de red que en la prueba redirige: Access vencido', async () => {
    online();
    const { onAccessExpired } = setup((_url, init) => {
      if (init.redirect !== 'manual') throw new TypeError('Failed to fetch');
      return new Response(null, { status: 302, headers: { location: 'https://equipo.cloudflareaccess.com/login' } });
    });
    const err = await adminRequest('/data').catch((e) => e);
    expect(err).toBeInstanceOf(CmsNetworkError);
    expect(onAccessExpired).toHaveBeenCalledTimes(1);
  });

  it('header de traspaso solo en la ruta marcada', async () => {
    const { fn } = setup(() => json({}));
    setHandoffPath('/data');
    await adminFetch('/data');
    await adminFetch('/other');
    expect(new Headers(fn.mock.calls[0]![1]!.headers).get('X-Gamma-Cms-Handoff')).toBe('1');
    expect(new Headers(fn.mock.calls[1]![1]!.headers).get('X-Gamma-Cms-Handoff')).toBeNull();
  });
});
