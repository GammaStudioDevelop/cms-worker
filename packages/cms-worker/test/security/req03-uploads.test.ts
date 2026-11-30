// Req. 3: subidas.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { detectImageFormat } from '../../src/core/images';
import { bodyJson, callWorker, clearBucket, listKeys, makeConfig, makeDevEnv, multipart, pngBytes } from '../helpers/security';

const ORIGIN = 'http://localhost';

function upload(file: Parameters<typeof multipart>[0], fields: Record<string, string> = { optimize: '0' }, filename?: string) {
  const form = multipart(file, { ...fields, ...(filename ? { filename } : {}) });
  return new Request(`${ORIGIN}/api/admin/upload`, { method: 'POST', headers: { origin: ORIGIN }, body: form });
}

describe('req. 3: detectImageFormat por magic bytes', () => {
  it('png / html', () => {
    expect(detectImageFormat(pngBytes())).toBe('png');
    expect(detectImageFormat(new TextEncoder().encode('<html><script>alert(1)</script>'))).toBeNull();
  });
  it('jpeg / webp', () => {
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('jpeg');
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
    expect(detectImageFormat(webp)).toBe('webp');
  });
});

describe('req. 3: upload', () => {
  beforeEach(() => clearBucket(env.BUCKET));
  const cfg = makeConfig();

  it('.html con text/html -> 415 y no guarda nada', async () => {
    const res = await callWorker(upload({ bytes: '<html><script>1</script></html>', type: 'text/html', name: 'x.html' }), makeDevEnv(), cfg);
    expect(res.status).toBe(415);
    expect((await bodyJson(res)).success).toBe(false);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('bytes que no son imagen con nombre .png e image/png -> 415 (sin fallback crudo)', async () => {
    const res = await callWorker(upload({ bytes: 'not an image at all', type: 'image/png', name: 'a.png' }), makeDevEnv(), cfg);
    expect(res.status).toBe(415);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('bytes PNG con filename .html: el servidor elige .png e image/png', async () => {
    const res = await callWorker(upload({ bytes: pngBytes(), type: 'text/html', name: 'evil.html' }, { optimize: '0' }, 'evil.html'), makeDevEnv(), cfg);
    expect(res.status).toBe(200);
    const body = await bodyJson(res);
    expect(String(body.name)).toMatch(/\.png$/);
    expect(String(body.url)).not.toMatch(/\.html/);
    const keys = await listKeys(env.BUCKET);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).toMatch(/\.png$/);
      expect((await env.BUCKET.head(k))?.httpMetadata?.contentType).toBe('image/png');
    }
  });

  it('tamano mayor al maximo -> 413', async () => {
    const res = await callWorker(
      upload({ bytes: pngBytes(5000), type: 'image/png', name: 'big.png' }),
      makeDevEnv(),
      makeConfig({ images: { maxUploadBytes: 1024 } }),
    );
    expect(res.status).toBe(413);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('subir dos veces el mismo filename no pisa la key', async () => {
    const first = pngBytes(32, 1);
    const r1 = await callWorker(upload({ bytes: first, type: 'image/png', name: 'same.png' }, { optimize: '0' }, 'same.png'), makeDevEnv(), cfg);
    expect(r1.status).toBe(200);
    const n1 = String((await bodyJson(r1)).name);
    const keys1 = await listKeys(env.BUCKET);
    const r2 = await callWorker(upload({ bytes: pngBytes(32, 2), type: 'image/png', name: 'same.png' }, { optimize: '0' }, 'same.png'), makeDevEnv(), cfg);
    expect([200, 409]).toContain(r2.status);
    if (r2.status === 200) expect(String((await bodyJson(r2)).name)).not.toBe(n1);
    // la primera key conserva sus bytes originales
    for (const k of keys1) {
      const bytes = new Uint8Array(await (await env.BUCKET.get(k))!.arrayBuffer());
      expect(bytes[bytes.length - 1]).toBe(1);
    }
  });
});

// v0.2.0: sin optimización en el servidor, las garantías del req. 3 valen con o sin `optimize=0`.
describe.each([
  { label: 'optimize=0', fields: { optimize: '0' } },
  { label: 'sin optimize', fields: {} as Record<string, string> },
])('req. 3 [$label]', ({ fields }) => {
  beforeEach(() => clearBucket(env.BUCKET));
  const cfg = makeConfig();

  it('no-imagen (html y bytes basura con .png) -> 415 y no guarda nada', async () => {
    for (const file of [
      { bytes: '<html><script>1</script></html>', type: 'text/html', name: 'x.html' },
      { bytes: 'not an image at all', type: 'image/png', name: 'a.png' },
    ]) {
      const res = await callWorker(upload(file, fields), makeDevEnv(), cfg);
      expect(res.status).toBe(415);
    }
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('magic bytes mandan: JPEG con nombre .html y text/html se guarda como .jpg image/jpeg, sin convertir', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
    const res = await callWorker(upload({ bytes: jpeg, type: 'text/html', name: 'evil.html' }, fields, 'evil.html'), makeDevEnv(), cfg);
    expect(res.status).toBe(200);
    const body = await bodyJson(res);
    expect(body).toMatchObject({ name: 'evil.jpg', contentType: 'image/jpeg', optimized: false });
    expect(await listKeys(env.BUCKET)).toEqual(['images/evil.jpg']);
    expect((await env.BUCKET.head('images/evil.jpg'))?.httpMetadata?.contentType).toBe('image/jpeg');
    expect(new Uint8Array(await (await env.BUCKET.get('images/evil.jpg'))!.arrayBuffer())).toEqual(jpeg);
  });

  it('tamano mayor al maximo -> 413', async () => {
    const res = await callWorker(upload({ bytes: pngBytes(5000), type: 'image/png', name: 'big.png' }, fields), makeDevEnv(), makeConfig({ images: { maxUploadBytes: 1024 } }));
    expect(res.status).toBe(413);
    expect(await listKeys(env.BUCKET)).toEqual([]);
  });

  it('no pisa una key existente', async () => {
    await env.BUCKET.put('images/same.png', pngBytes(32, 1));
    const res = await callWorker(upload({ bytes: pngBytes(32, 2), type: 'image/png', name: 'same.png' }, fields, 'same.png'), makeDevEnv(), cfg);
    expect(res.status).toBe(200);
    expect(String((await bodyJson(res)).name)).not.toBe('same.png');
    const bytes = new Uint8Array(await (await env.BUCKET.get('images/same.png'))!.arrayBuffer());
    expect(bytes.at(-1)).toBe(1);
  });
});
