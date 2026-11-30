// Req. 1: /images/* (o /media/*) nunca sirve data/, private/, indexnow/.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { callWorker, clearBucket, makeConfig, makeEnv, pngBytes } from '../helpers/security';

const SECRET = 'TOP-SECRET-MARKER';

async function seed() {
  await clearBucket(env.BUCKET);
  const png = { httpMetadata: { contentType: 'image/png' } };
  await env.BUCKET.put('data/settings.json', SECRET);
  await env.BUCKET.put('data/data.json', SECRET);
  await env.BUCKET.put('private/settings.json', SECRET);
  await env.BUCKET.put('indexnow/key.txt', SECRET);
  await env.BUCKET.put('images/ok.png', pngBytes(), png);
  await env.BUCKET.put('media/ok.png', pngBytes(), png);
  await env.BUCKET.put('logo.png', pngBytes(), png);
  await env.BUCKET.put('config.json', SECRET);
  await env.BUCKET.put('data/leak.png', pngBytes(), png);
}

async function expectBlocked(path: string, config = makeConfig()) {
  const res = await callWorker(new Request(`http://localhost${path}`), makeEnv(), config);
  expect([400, 404], `${path} -> ${res.status}`).toContain(res.status);
  expect(await res.text()).not.toContain(SECRET);
}

describe('req. 1: /images/* no filtra data/ ni private/ ni indexnow/', () => {
  beforeEach(seed);

  it.each([
    '/images/data/settings.json',
    '/images/data/data.json',
    '/images/private/settings.json',
    '/images/indexnow/key.txt',
    '/images/data/leak.png',
    '/images/../data/data.json',
    '/images/%2e%2e/data/data.json',
    '/images/%2e%2e%2fdata%2fdata.json',
    '/images/..%2fprivate%2fsettings.json',
    '/images/%252e%252e/data/data.json',
  ])('GET %s -> 404/400 sin contenido', async (path) => {
    await expectBlocked(path);
    await expectBlocked(path, makeConfig({ images: { rootFallback: true } }));
  });

  it('sirve una imagen legitima bajo images/', async () => {
    const res = await callWorker(new Request('http://localhost/images/ok.png'), makeEnv(), makeConfig());
    expect(res.status).toBe(200);
  });

  it.each([
    '/media/data/settings.json',
    '/media/private/settings.json',
    '/media/indexnow/key.txt',
    '/media/../data/data.json',
    '/media/%2e%2e%2fdata%2fdata.json',
  ])('variante /media/: GET %s bloqueado', async (path) => {
    await expectBlocked(path, makeConfig({ images: { prefix: '/media/', rootFallback: true } }));
  });

  it('fallback a la raiz: solo extension de imagen', async () => {
    const config = makeConfig({ images: { rootFallback: true } });
    const ok = await callWorker(new Request('http://localhost/images/logo.png'), makeEnv(), config);
    expect(ok.status).toBe(200);
    await expectBlocked('/images/config.json', config);
  });

  it('sin rootFallback no sirve la raiz', async () => {
    await expectBlocked('/images/logo.png');
  });
});
