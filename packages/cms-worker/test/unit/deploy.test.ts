import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env as workerEnv } from 'cloudflare:workers';
import { handleDeploy, triggerDeploy, validateHookUrl } from '../../src/core/deploy';
import { createR2JsonStorage } from '../../src/storage/r2-json';
import type { CmsConfig, CmsEnv } from '../../src/config';
import { clearBucket } from '../helpers/security';

const HOOK = 'https://api.cloudflare.com/client/v4/hooks/tok-secret-1';
const PANEL = 'https://api.cloudflare.com/client/v4/hooks/tok-panel-2';
const storage = () => createR2JsonStorage({ bucket: workerEnv.BUCKET, collections: ['products'], internalFields: [], imagePrefix: '/images/' });
const cfg = (deploy?: CmsConfig['deploy']): CmsConfig => ({ site: { url: 'http://localhost' }, storage: { kind: 'r2-json' }, access: { serviceTokens: 'reject' }, deploy });
const envWith = (o: Record<string, unknown> = {}) => ({ ...workerEnv, ...o }) as unknown as CmsEnv;
const post = (body: unknown) => new Request('http://localhost/api/admin/deploy', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const get = () => new Request('http://localhost/api/admin/deploy');

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(((i: any, init?: RequestInit) => impl(String(i), init)) as any);
}

beforeEach(() => clearBucket(workerEnv.BUCKET));
afterEach(() => vi.restoreAllMocks());

describe('validateHookUrl', () => {
  it('exige https, host exacto y sin credenciales', () => {
    expect(validateHookUrl(HOOK, ['api.cloudflare.com'])).toBe(true);
    expect(validateHookUrl('https://API.cloudflare.com/x', ['api.cloudflare.com'])).toBe(true);
    expect(validateHookUrl('https://u:p@api.cloudflare.com/x', ['api.cloudflare.com'])).toBe(false);
    expect(validateHookUrl('http://api.cloudflare.com/x', ['api.cloudflare.com'])).toBe(false);
    expect(validateHookUrl(HOOK, [])).toBe(false);
  });
});

describe('handleDeploy', () => {
  it('GET: configured segun secret, nunca la URL', async () => {
    const none = (await (await handleDeploy(get(), envWith(), cfg(), storage())).json()) as any;
    expect(none).toMatchObject({ success: true, configured: false, hasDeployHook: false });
    const res = await handleDeploy(get(), envWith({ DEPLOY_HOOK_URL: HOOK }), cfg(), storage());
    const text = await res.text();
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(JSON.parse(text)).toMatchObject({ configured: true, hasDeployHook: true, source: 'env' });
    expect(text).not.toContain('tok-secret-1');
  });

  it('405 en otros metodos', async () => {
    const res = await handleDeploy(new Request('http://localhost/x', { method: 'PUT' }), envWith(), cfg(), storage());
    expect(res.status).toBe(405);
  });

  it('POST invalido => 400', async () => {
    expect((await handleDeploy(post('{nope'), envWith(), cfg(), storage())).status).toBe(400);
    expect((await handleDeploy(post('null'), envWith(), cfg(), storage())).status).toBe(400);
  });

  it('trigger sin hook => 400 y sin requests', async () => {
    const f = mockFetch(async () => new Response('{}'));
    const res = await handleDeploy(post({ trigger: true }), envWith(), cfg(), storage());
    expect(res.status).toBe(400);
    expect(f).not.toHaveBeenCalled();
  });

  it('trigger con secret: POST con User-Agent por defecto y campos legacy', async () => {
    const f = mockFetch(async () => new Response('{}', { status: 200 }));
    const res = await handleDeploy(post({ trigger: true }), envWith({ DEPLOY_HOOK_URL: HOOK }), cfg(), storage());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, redeployTriggered: true, deploy: { triggered: true } });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe(HOOK);
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['User-Agent']).toBe('GammaStudio-CMS');
    expect((await storage().getSettings()).lastDeploy).toMatchObject({ ok: true, status: 200 });
  });

  it('hook que falla => 502 sin filtrar la URL', async () => {
    mockFetch(async () => new Response('x', { status: 500 }));
    const res = await handleDeploy(post({ trigger: true }), envWith({ DEPLOY_HOOK_URL: HOOK }), cfg(), storage());
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toMatchObject({ success: false, redeployTriggered: false });
    expect(text).not.toContain('tok-secret-1');
  });

  it('sin allowPanelHook: deployHookUrl se rechaza (403) y no se guarda', async () => {
    const res = await handleDeploy(post({ deployHookUrl: PANEL, trigger: false }), envWith(), cfg(), storage());
    expect(res.status).toBe(403);
    expect(await workerEnv.BUCKET.head('private/settings.json')).toBeNull();
  });

  it('allowPanelHook: valida, guarda y trigger usa lo guardado; el secret gana', async () => {
    const c = cfg({ allowPanelHook: true });
    const st = storage();
    for (const bad of ['http://api.cloudflare.com/x', 'https://evil.example/x', 'https://api.cloudflare.com@evil.com/x']) {
      expect((await handleDeploy(post({ deployHookUrl: bad }), envWith(), c, st)).status).toBe(400);
    }
    expect(await workerEnv.BUCKET.head('private/settings.json')).toBeNull();
    const saved = await handleDeploy(post({ deployHookUrl: PANEL, trigger: false }), envWith(), c, st);
    expect(saved.status).toBe(200);
    expect((await st.getSettings()).deployHookUrl).toBe(PANEL);

    const f = mockFetch(async () => new Response('{}'));
    await handleDeploy(post({ trigger: true }), envWith(), c, st);
    expect(String(f.mock.calls[0]![0])).toBe(PANEL);
    await handleDeploy(post({ trigger: true }), envWith({ DEPLOY_HOOK_URL: HOOK }), c, st);
    expect(String(f.mock.calls[1]![0])).toBe(HOOK);
  });

  it('un hook guardado se ignora si allowPanelHook esta apagado o el host ya no es permitido', async () => {
    const st = storage();
    await st.saveSettings({ deployHookUrl: PANEL });
    const conf = async (c: CmsConfig) => ((await (await handleDeploy(get(), envWith(), c, st)).json()) as any).configured;
    expect(await conf(cfg())).toBe(false);
    expect(await conf(cfg({ allowPanelHook: true }))).toBe(true);
    expect(await conf(cfg({ allowPanelHook: true, allowedHosts: ['otro.test'] }))).toBe(false);
  });
});

describe('triggerDeploy', () => {
  it('sin hook: no lanza y no hace requests', async () => {
    const f = mockFetch(async () => new Response('{}'));
    expect(await triggerDeploy(envWith(), cfg(), storage())).toMatchObject({ triggered: false });
    expect(f).not.toHaveBeenCalled();
  });

  it('userAgent configurable', async () => {
    const f = mockFetch(async () => new Response('{}'));
    await triggerDeploy(envWith({ DEPLOY_HOOK_URL: HOOK }), cfg({ userAgent: 'Mi-UA' }), storage());
    expect((f.mock.calls[0]![1]?.headers as Record<string, string>)['User-Agent']).toBe('Mi-UA');
  });

  it('timeout: aborta y devuelve error sin lanzar', async () => {
    let aborted = false;
    mockFetch(
      (_u, init) =>
        new Promise((_, rej) =>
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            rej(new Error('aborted ' + HOOK));
          }),
        ),
    );
    const r = await triggerDeploy(envWith({ DEPLOY_HOOK_URL: HOOK }), cfg({ timeoutMs: 30 }), storage());
    expect(r.triggered).toBe(false);
    expect(aborted).toBe(true);
    expect(r.error).not.toContain('tok-secret-1');
  });

  it('error de red: no filtra el mensaje', async () => {
    mockFetch(async () => {
      throw new Error(`fail ${HOOK}`);
    });
    const r = await triggerDeploy(envWith({ DEPLOY_HOOK_URL: HOOK }), cfg(), storage());
    expect(r.triggered).toBe(false);
    expect(r.error).not.toContain('tok-secret-1');
  });

  it('no sigue redirects', async () => {
    const f = mockFetch(async () => new Response('{}'));
    await triggerDeploy(envWith({ DEPLOY_HOOK_URL: HOOK }), cfg(), storage());
    expect(f.mock.calls[0]![1]?.redirect).toBe('manual');
  });
});
