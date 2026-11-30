// Req. 6: deploy hook.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { validateHookUrl } from '../../src/core/deploy';
import { callWorker, clearBucket, makeConfig, makeDevEnv } from '../helpers/security';

const ORIGIN = 'http://localhost';
const SECRET_URL = 'https://api.cloudflare.com/client/v4/hooks/secret-token-xyz';
const PANEL_URL = 'https://api.cloudflare.com/client/v4/hooks/panel-token-abc';
const panelCfg = makeConfig({ deploy: { allowPanelHook: true, allowedHosts: ['api.cloudflare.com'] } });

const get = () => new Request(`${ORIGIN}/api/admin/deploy`);
const post = (body: unknown) =>
  new Request(`${ORIGIN}/api/admin/deploy`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('req. 6: validateHookUrl', () => {
  const allowed = ['api.cloudflare.com'];
  it('acepta https en host permitido', () => expect(validateHookUrl(PANEL_URL, allowed)).toBe(true));
  it.each([
    'http://api.cloudflare.com/x',
    'https://evil.example/x',
    'https://api.cloudflare.com.evil.com/x',
    'https://api.cloudflare.com@evil.com/x',
    'not a url',
    'javascript:alert(1)',
  ])('rechaza %s', (u) => expect(validateHookUrl(u, allowed)).toBe(false));
});

describe('req. 6: /api/admin/deploy', () => {
  beforeEach(() => clearBucket(env.BUCKET));

  it('GET nunca devuelve la URL (secret)', async () => {
    const res = await callWorker(get(), makeDevEnv({ DEPLOY_HOOK_URL: SECRET_URL }), makeConfig());
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain('secret-token-xyz');
    expect(text).not.toContain('api.cloudflare.com');
    expect(JSON.parse(text)).toMatchObject({ success: true, configured: true });
  });

  it.each(['http://api.cloudflare.com/client/v4/hooks/x', 'https://evil.example/hook', 'https://api.cloudflare.com.evil.com/h'])(
    'allowPanelHook: guardar %s -> 400',
    async (url) => {
      const res = await callWorker(post({ deployHookUrl: url }), makeDevEnv(), panelCfg);
      expect(res.status).toBe(400);
      expect(await env.BUCKET.head('private/settings.json')).toBeNull();
    },
  );

  it('allowPanelHook: hook valido va a private/settings.json y GET no lo devuelve', async () => {
    const res = await callWorker(post({ deployHookUrl: PANEL_URL }), makeDevEnv(), panelCfg);
    expect(res.status).toBe(200);
    expect(await (await env.BUCKET.get('private/settings.json'))!.text()).toContain('panel-token-abc');
    const g = await callWorker(get(), makeDevEnv(), panelCfg);
    const text = await g.text();
    expect(text).not.toContain('panel-token-abc');
    expect(JSON.parse(text)).toMatchObject({ configured: true });
  });

  it('sin allowPanelHook, deployHookUrl del body se ignora o se rechaza (no se guarda)', async () => {
    const res = await callWorker(post({ deployHookUrl: PANEL_URL }), makeDevEnv(), makeConfig());
    expect(res.status).toBeLessThan(500);
    const obj = await env.BUCKET.get('private/settings.json');
    if (obj) expect(await obj.text()).not.toContain('panel-token-abc');
    const g = await callWorker(get(), makeDevEnv(), makeConfig());
    expect(await g.text()).not.toContain('panel-token-abc');
  });
});
