import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_VARIANTS, clearBucket, createSite, expectJsonError, seedSite } from '../helpers/contract';

describe.each(ALL_VARIANTS)('errores JSON de /api/* [$name]', (variant) => {
  beforeEach(clearBucket);

  const ROUTES: Array<[string, string]> = [
    ['GET', '/api/admin/data'],
    ['POST', '/api/admin/save'],
    ['GET', '/api/admin/deploy'],
    ['POST', '/api/admin/deploy'],
    ['GET', '/api/admin/images'],
    ['POST', '/api/admin/upload'],
  ];

  it.each(ROUTES)('%s %s sin autenticacion responde 401 JSON', async (method, path) => {
    const res = await createSite(variant).call(path, {
      method,
      auth: false,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
      body: method === 'POST' ? '{}' : null,
    });
    await expectJsonError(res, 401);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('una ruta admin inexistente responde 404 JSON', async () => {
    await expectJsonError(await createSite(variant).get('/api/admin/no-existe'), 404);
  });

  const WRONG_METHOD: Array<[string, string]> = [
    ['POST', '/api/admin/data'],
    ['GET', '/api/admin/save'],
    ['PUT', '/api/admin/save'],
    ['DELETE', '/api/admin/deploy'],
    ['POST', '/api/admin/images'],
    ['GET', '/api/admin/upload'],
  ];

  it.each(WRONG_METHOD)('%s %s responde 405 JSON', async (method, path) => {
    await expectJsonError(await createSite(variant).call(path, { method, body: method === 'GET' ? null : '{}' }), 405);
  });

  it('OPTIONS en admin no abre CORS (405 o 204 sin ACAO)', async () => {
    const res = await createSite(variant).call('/api/admin/save', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect([204, 405]).toContain(res.status);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('una ruta /api/public inexistente responde 404 JSON', async () => {
    await expectJsonError(await createSite(variant).get('/api/public/no-existe', { auth: false }), 404);
  });

  it('el 401 no filtra datos aunque el bucket tenga contenido', async () => {
    await seedSite(variant);
    const res = await createSite(variant).get('/api/admin/data', { auth: false });
    const text = await res.text();
    expect(res.status).toBe(401);
    expect(text).not.toContain('"website"');
  });
});
