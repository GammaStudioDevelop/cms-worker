// Req. 5: /api/public/data publica los ocultos; internalFields opcional y vacio por defecto.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { callWorker, clearBucket, makeConfig, makeEnv } from '../helpers/security';

const products = {
  products: [
    { id: 'visible-1', name: 'Visible', hidden: false, costo: 100 },
    { id: 'hidden-1', name: 'Oculto', hidden: true, costo: 50 },
  ],
};

async function getPublic(config = makeConfig()) {
  const res = await callWorker(new Request('http://localhost/api/public/data'), makeEnv(), config);
  return { res, text: await res.text() };
}

describe('req. 5: /api/public/data', () => {
  beforeEach(async () => {
    await clearBucket(env.BUCKET);
    await env.BUCKET.put('data/data.json', JSON.stringify({ nombre: 'Sitio' }));
    await env.BUCKET.put('data/products.json', JSON.stringify(products));
  });

  it('incluye los productos hidden', async () => {
    const { res, text } = await getPublic();
    expect(res.status).toBe(200);
    expect(text).toContain('hidden-1');
  });

  it('por defecto no quita ningun campo', async () => {
    const { text } = await getPublic();
    expect(text).toContain('costo');
  });

  it('internalFields quita solo esos campos, hidden sigue publicado', async () => {
    const { res, text } = await getPublic(makeConfig({ storage: { kind: 'r2-json', internalFields: ['costo'] } }));
    expect(res.status).toBe(200);
    expect(text).not.toContain('costo');
    expect(text).toContain('hidden-1');
    expect(text).toContain('Visible');
  });

  it('metodo no soportado -> 405 JSON', async () => {
    const res = await callWorker(new Request('http://localhost/api/public/data', { method: 'POST', body: '{}' }), makeEnv(), makeConfig());
    expect(res.status).toBe(405);
  });
});
