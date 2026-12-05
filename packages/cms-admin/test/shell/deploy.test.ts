import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureAdminFetch } from '../../src/client/http';
import { createDeploy } from '../../src/client/deploy';

const HOOK = 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/secreto';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  configureAdminFetch({ base: '/api/admin', fetchImpl: fetchMock as unknown as typeof fetch, onAccessExpired: undefined });
});
afterEach(() => vi.restoreAllMocks());

describe('createDeploy', () => {
  it('GET /deploy informa el estado sin URL de hook', async () => {
    fetchMock.mockResolvedValue(json({ success: true, configured: true, source: 'env', lastDeploy: { at: '2026-12-01T10:00:00Z', ok: true, status: 200 } }));
    const d = createDeploy({ toast: vi.fn() });
    const seen: boolean[] = [];
    d.subscribe((s) => seen.push(s.configured));
    await d.fetchStatus();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/admin/deploy');
    expect(d.status).toMatchObject({ configured: true, loaded: true, lastAt: '2026-12-01T10:00:00Z', lastStatus: 200 });
    expect(seen).toEqual([true]);
    expect(JSON.stringify(d.exportState())).not.toContain('http');
  });

  it('trigger envía solo { trigger: true } y nunca una URL de hook', async () => {
    fetchMock.mockResolvedValue(json({ success: true, configured: true, redeployTriggered: true }));
    const toast = vi.fn();
    const d = createDeploy({ toast });
    const phases: boolean[] = [];
    d.subscribe((s) => phases.push(s.busy));
    const result = await d.trigger();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/admin/deploy');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ trigger: true });
    expect(init.body).not.toContain(HOOK);
    expect(result.outcome).toBe('triggered');
    expect(d.status.configured).toBe(true);
    expect(d.status.lastAt).not.toBeNull();
    expect(phases).toEqual([true, false]);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Se está publicando'), 'success');
  });

  it('not_configured (400) marca el estado y avisa', async () => {
    fetchMock.mockResolvedValue(json({ success: false, error: 'No hay deploy hook configurado.', code: 'not_configured' }, 400));
    const toast = vi.fn();
    const d = createDeploy({ toast, initial: { configured: true, loaded: true } });
    expect((await d.trigger()).outcome).toBe('not_configured');
    expect(d.status.configured).toBe(false);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('todavía no está activada'), 'warning');
    expect(toast.mock.calls[0]![0]).not.toMatch(/DEPLOY_HOOK|Worker|secret|hook/i);
  });

  it('error del hook (502) y error de red', async () => {
    const toast = vi.fn();
    const d = createDeploy({ toast });
    fetchMock.mockResolvedValueOnce(json({ success: false, error: 'El hook respondió HTTP 500', code: 'deploy_failed' }, 502));
    expect((await d.trigger()).outcome).toBe('error');
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('No se pudo publicar'), 'error');
    expect(toast.mock.lastCall![0]).not.toMatch(/HTTP|hook|500/i);
    fetchMock.mockRejectedValueOnce(new TypeError('network'));
    expect((await d.trigger()).outcome).toBe('offline');
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('conexión'), 'error');
    expect(d.status.busy).toBe(false);
  });

  it('no dispara dos veces a la vez', async () => {
    let release!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (release = r)));
    const d = createDeploy({ toast: vi.fn() });
    const first = d.trigger();
    expect((await d.trigger()).outcome).toBe('busy');
    release(json({ success: true }));
    expect((await first).outcome).toBe('triggered');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('registra el POST como escritura en el tracker y noteSaved actualiza el estado', async () => {
    fetchMock.mockResolvedValue(json({ success: true }));
    const track = vi.fn(<T,>(p: Promise<T>) => p);
    const d = createDeploy({ toast: vi.fn(), track });
    await d.trigger();
    expect(track).toHaveBeenCalledWith(expect.any(Promise), { write: true });
    d.noteSaved({ hasDeployHook: false });
    expect(d.status.configured).toBe(false);
    d.noteSaved({ redeployTriggered: true });
    expect(d.status.configured).toBe(true);
  });
});
