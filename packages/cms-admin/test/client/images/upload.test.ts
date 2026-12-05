// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createImageServices } from '../../../src/client/images';
import { DEFAULT_OPTIMIZE_IMAGES } from '../../../src/config';
import { baseConfig, fakeDeps, mockBackend, photo } from './helpers';

const field = (over: Record<string, unknown> = {}) => ({ type: 'image', name: 'img', ...over }) as never;
const req = { multiple: false, current: [] };

beforeEach(() => {
  document.body.replaceChildren();
});

describe('onUpload', () => {
  it('optimiza: WebP .webp con optimize=0, versiones primero y tamaño/calidad de la config', async () => {
    const { sent } = mockBackend();
    const { deps, calls } = fakeDeps();
    const svc = createImageServices(baseConfig(), { deps });
    const out = await svc.onUpload(field(), [photo()], req);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.options).toMatchObject({ maxSize: 1600, webpQuality: 80, avif: false });
    const uploads = sent.filter((s) => s.path === '/upload');
    const names = uploads.map((u) => String(u.form!.get('filename')));
    expect(names).toHaveLength(3);
    expect(names[0]).toMatch(/-w600\.webp$/);
    expect(names[1]).toMatch(/-w1200\.webp$/);
    expect(names[2]).toMatch(/^mi-foto-[a-z0-9]+\.webp$/);
    for (const u of uploads) expect(u.form!.get('optimize')).toBe('0');
    expect(uploads[2]!.form!.has('removeBg')).toBe(false);
    expect(uploads[2]!.form!.has('avif')).toBe(false);
    expect(out).toBe(`https://site.test/images/${names[2]}`);
  });

  it('override de campo: tamaño y calidad propios', async () => {
    mockBackend();
    const { deps, calls } = fakeDeps();
    const svc = createImageServices(baseConfig(), { deps });
    await svc.onUpload(field({ optimizeImages: { maxSize: 900, webpQuality: 50 } }), [photo()], req);
    expect(calls[0]!.options).toMatchObject({ maxSize: 900, webpQuality: 50 });
  });

  it('enabled:false sube el original sin recodificar', async () => {
    const { sent } = mockBackend();
    const { deps, encode } = fakeDeps();
    const svc = createImageServices(baseConfig({ optimizeImages: { enabled: false, maxSize: 1600, heroMaxSize: 1920, webpQuality: 80, formats: ['webp'], heroFormats: ['webp', 'avif'], avifQuality: 55 } }), { deps });
    await svc.onUpload(field(), [photo('Foto Uno.jpg')], req);
    expect(encode).not.toHaveBeenCalled();
    const up = sent.filter((s) => s.path === '/upload');
    expect(up).toHaveLength(1);
    expect(String(up[0]!.form!.get('filename'))).toMatch(/^foto-uno-[a-z0-9]+\.jpg$/);
    expect((up[0]!.form!.get('file') as File).size).toBe(2048);
    expect(up[0]!.form!.get('optimize')).toBe('0');
  });

  it('hero con avifName: sube .webp y .avif aparte y devuelve {url, avifUrl}', async () => {
    const { sent } = mockBackend();
    const { deps, calls } = fakeDeps();
    const svc = createImageServices(baseConfig(), { deps });
    const out = (await svc.onUpload(field({ preset: 'hero', avifName: 'heroAvif' }), [photo()], req)) as { url: string; avifUrl: string };
    expect(calls[0]!.options).toMatchObject({ maxSize: 1920, avif: true, avifQuality: 55, variants: [] });
    const up = sent.filter((s) => s.path === '/upload');
    expect(up.map((u) => String(u.form!.get('filename')).split('.').pop())).toEqual(['webp', 'avif']);
    expect(up[0]!.form!.get('avif')).toBe('1');
    expect(out.url).toMatch(/\.webp$/);
    expect(out.avifUrl).toMatch(/\.avif$/);
    expect(out.avifUrl.replace('.avif', '')).toBe(out.url.replace('.webp', ''));
  });

  it('hero sin avifName: solo WebP, no se genera ni sube AVIF', async () => {
    const { sent } = mockBackend();
    const { deps, calls } = fakeDeps();
    const svc = createImageServices(baseConfig(), { deps });
    const out = await svc.onUpload(field({ preset: 'hero' }), [photo()], req);
    expect(calls[0]!.options).toMatchObject({ webp: true, avif: false });
    const up = sent.filter((s) => s.path === '/upload');
    expect(up).toHaveLength(1);
    expect(up[0]!.form!.has('avif')).toBe(false);
    expect(typeof out).toBe('string');
  });

  it('solo AVIF: la principal es .avif, sin WebP ni extra, versiones livianas en WebP', async () => {
    const { sent } = mockBackend();
    const { deps, calls } = fakeDeps();
    const svc = createImageServices(baseConfig({ optimizeImages: { ...DEFAULT_OPTIMIZE_IMAGES, enabled: true, formats: ['avif'] } }), { deps });
    const out = (await svc.onUpload(field({ avifName: 'a' }), [photo()], req)) as string;
    expect(calls[0]!.options).toMatchObject({ webp: false, avif: true });
    const names = sent.filter((s) => s.path === '/upload').map((u) => String(u.form!.get('filename')));
    expect(names.map((n) => n.split('.').pop())).toEqual(['webp', 'webp', 'avif']);
    expect(names[2]).toMatch(/^mi-foto-[a-z0-9]+\.avif$/);
    expect(out).toMatch(/\.avif$/);
  });

  it('formats con ambos y avifName en un campo común: devuelve {url, avifUrl}', async () => {
    mockBackend();
    const { deps } = fakeDeps();
    const svc = createImageServices(baseConfig({ optimizeImages: { ...DEFAULT_OPTIMIZE_IMAGES, enabled: true, formats: ['webp', 'avif'] } }), { deps });
    const out = (await svc.onUpload(field({ avifName: 'a' }), [photo()], req)) as { url: string; avifUrl: string };
    expect(out.avifUrl).toMatch(/\.avif$/);
  });

  it('override por campo: formats ["avif"] en un campo con la config global en WebP', async () => {
    mockBackend();
    const { deps, calls } = fakeDeps();
    const svc = createImageServices(baseConfig(), { deps });
    const out = (await svc.onUpload(field({ optimizeImages: { formats: ['avif'] } }), [photo()], req)) as string;
    expect(calls[0]!.options).toMatchObject({ webp: false, avif: true });
    expect(out).toMatch(/\.avif$/);
  });

  it('enabled:false con fondo quitado en el navegador: codifica al formato principal sin achicar', async () => {
    mockBackend();
    const removed = new Blob([new Uint8Array(4)], { type: 'image/png' });
    const { deps, calls } = fakeDeps({ removeBackground: vi.fn(async () => removed), askBackgroundChoice: vi.fn(async () => 'result' as const) });
    const svc = createImageServices(baseConfig({ removeBackground: 'browser', optimizeImages: { ...DEFAULT_OPTIMIZE_IMAGES, enabled: false, formats: ['avif'] } }), { deps });
    const out = (await svc.onUpload(field(), [photo()], req)) as string;
    expect(calls[0]!.options).toMatchObject({ maxSize: Number.MAX_SAFE_INTEGER, webp: false, avif: true, variants: [] });
    expect(out).toMatch(/\.avif$/);
  });

  it('removeBackground "server": removeBg=1, sin AVIF y versiones generadas desde la foto ya sin fondo', async () => {
    const { sent } = mockBackend();
    const blobFetch = vi.fn(async () => new Response(new Blob([new Uint8Array(5)], { type: 'image/webp' })));
    const { deps, calls } = fakeDeps({ fetch: blobFetch as unknown as typeof fetch });
    const svc = createImageServices(baseConfig({ removeBackground: 'server' }), { deps });
    await svc.onUpload(field(), [photo()], req);
    const up = sent.filter((s) => s.path === '/upload');
    expect(up[0]!.form!.get('removeBg')).toBe('1');
    expect(String(up[0]!.form!.get('filename'))).toMatch(/\.webp$/);
    expect(calls[0]!.options.variants).toEqual([]);
    // 2.ª codificación: solo las versiones, desde lo descargado.
    expect(calls[1]!.options.variantsOnly).toBe(true);
    expect(blobFetch).toHaveBeenCalledWith(expect.stringMatching(/^\/images\/.+\.webp$/), expect.anything());
    expect(up.slice(1).map((u) => String(u.form!.get('filename')))).toEqual([expect.stringMatching(/-w600\.webp$/), expect.stringMatching(/-w1200\.webp$/)]);
  });

  it('varios archivos con multiple devuelve un array; imageUrls "relative" guarda <prefijo><nombre>', async () => {
    mockBackend();
    const { deps } = fakeDeps();
    const cfg = baseConfig() as { site: Record<string, string> };
    cfg.site.imageUrls = 'relative';
    const svc = createImageServices(cfg as never, { deps });
    const out = (await svc.onUpload(field(), [photo('a.png', 'image/png'), photo('b.png', 'image/png')], { multiple: true, current: [] })) as string[];
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^\/images\/a-[a-z0-9]+\.webp$/);
  });
});
