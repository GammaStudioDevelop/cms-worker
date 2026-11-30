import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_VARIANTS,
  HOOK_SECRET_PART,
  HOOK_URL,
  R2_KEYS,
  clearBucket,
  createSite,
  expectJsonError,
  mockHook,
  readJson,
  type Json,
} from '../helpers/contract';

afterEach(() => vi.restoreAllMocks());

describe.each(ALL_VARIANTS)('GET /api/admin/deploy [$name]', (variant) => {
  beforeEach(clearBucket);

  it('sin hook: { success:true, configured:false }', async () => {
    const res = await createSite(variant).get('/api/admin/deploy');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.success).toBe(true);
    expect(body.configured).toBe(false);
  });

  it('con hook (secret): configured:true y nunca la URL', async () => {
    const res = await createSite(variant, { env: { DEPLOY_HOOK_URL: HOOK_URL } }).get('/api/admin/deploy');
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as Json;
    expect(body.success).toBe(true);
    expect(body.configured).toBe(true);
    expect(text).not.toContain(HOOK_URL);
    expect(text).not.toContain(HOOK_SECRET_PART);
    expect(text).not.toContain('hooks.example.test');
  });

  it('es no-store y sin CORS', async () => {
    const res = await createSite(variant).get('/api/admin/deploy');
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe.each(ALL_VARIANTS)('POST /api/admin/deploy [$name]', (variant) => {
  beforeEach(clearBucket);

  it('{trigger:true} dispara el hook configurado sin que el panel mande la URL', async () => {
    const hook = mockHook('ok');
    const res = await createSite(variant, { env: { DEPLOY_HOOK_URL: HOOK_URL } }).postJson('/api/admin/deploy', {
      trigger: true,
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect((JSON.parse(text) as Json).success).toBe(true);
    expect(text).not.toContain(HOOK_SECRET_PART);
    expect(hook.calls).toHaveLength(1);
    expect(hook.calls[0]!.method).toBe('POST');
    expect(hook.calls[0]!.url).toBe(HOOK_URL);
  });

  it('{trigger:true} sin hook configurado responde 400 JSON y no hace requests', async () => {
    const hook = mockHook('ok');
    await expectJsonError(await createSite(variant).postJson('/api/admin/deploy', { trigger: true }), 400);
    expect(hook.calls).toHaveLength(0);
  });

  it('si el hook responde con error, responde error JSON (sin filtrar la URL)', async () => {
    mockHook('fail');
    const res = await createSite(variant, { env: { DEPLOY_HOOK_URL: HOOK_URL } }).postJson('/api/admin/deploy', {
      trigger: true,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const text = await res.text();
    expect((JSON.parse(text) as Json).success).toBe(false);
    expect(text).not.toContain(HOOK_SECRET_PART);
  });

  it('body invalido responde 400 JSON', async () => {
    await expectJsonError(await createSite(variant).postJson('/api/admin/deploy', '{nope'), 400);
  });

  it('sin deploy.allowPanelHook, guardar un hook desde el panel se rechaza', async () => {
    const site = createSite(variant);
    const res = await site.postJson('/api/admin/deploy', {
      deployHookUrl: 'https://hooks.example.test/deploy/otro',
      trigger: false,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(((await res.json()) as Json).success).toBe(false);
    expect(((await (await site.get('/api/admin/deploy')).json()) as Json).configured).toBe(false);
  });
});

describe.each(ALL_VARIANTS)('POST /api/admin/deploy con allowPanelHook [$name]', (variant) => {
  beforeEach(clearBucket);
  const panelSite = () =>
    createSite(variant, { config: (c) => ({ ...c, deploy: { ...c.deploy, allowPanelHook: true } }) });
  const saveBody = { deployHookUrl: HOOK_URL, trigger: false };

  it('guarda un hook https de host permitido en private/settings.json y GET solo dice configured', async () => {
    const site = panelSite();
    const res = await site.postJson('/api/admin/deploy', saveBody);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).success).toBe(true);

    const settings = await readJson(R2_KEYS.settings);
    expect(settings?.deployHookUrl).toBe(HOOK_URL);

    const text = await (await site.get('/api/admin/deploy')).text();
    expect((JSON.parse(text) as Json).configured).toBe(true);
    expect(text).not.toContain(HOOK_SECRET_PART);
  });

  it('{trigger:true} usa el hook guardado', async () => {
    const hook = mockHook('ok');
    const site = panelSite();
    await site.postJson('/api/admin/deploy', saveBody);
    const res = await site.postJson('/api/admin/deploy', { trigger: true });
    expect(res.status).toBe(200);
    expect(hook.calls[0]!.url).toBe(HOOK_URL);
  });

  it('rechaza http:// con 400 JSON', async () => {
    await expectJsonError(
      await panelSite().postJson('/api/admin/deploy', { deployHookUrl: 'http://hooks.example.test/x', trigger: false }),
      400,
    );
  });

  it('rechaza un host no permitido con 400 JSON', async () => {
    await expectJsonError(
      await panelSite().postJson('/api/admin/deploy', { deployHookUrl: 'https://evil.example/x', trigger: false }),
      400,
    );
  });
});
