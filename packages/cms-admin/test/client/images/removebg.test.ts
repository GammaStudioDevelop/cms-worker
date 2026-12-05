// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { count: 0 };

import { createImageServices } from '../../../src/client/images';
import { baseConfig, fakeDeps, mockBackend, photo } from './helpers';

const field = { type: 'image', name: 'img' } as never;
const req = { multiple: false, current: [] };
const removed = new Blob([new Uint8Array(3)], { type: 'image/png' });

beforeEach(() => {
  document.body.replaceChildren();
});

describe('removeBackground "browser"', () => {
  it('no importa Transformers.js al cargar el módulo ni si el modo no es "browser"', async () => {
    mockBackend();
    const { deps } = fakeDeps();
    const svc = createImageServices(baseConfig({ removeBackground: false }), { deps });
    await svc.onUpload(field, [photo()], req);
    expect(loads.count).toBe(0);
  });

  it('con "usar sin fondo": se codifica el PNG sin fondo a WebP (nunca JPEG) y se sube', async () => {
    const { sent } = mockBackend();
    const removeBackground = vi.fn(async () => removed);
    const askBackgroundChoice = vi.fn(async () => 'result' as const);
    const { deps, calls } = fakeDeps({ removeBackground, askBackgroundChoice });
    const svc = createImageServices(baseConfig({ removeBackground: 'browser' }), { deps });
    const file = photo('Zapato.jpg');
    await svc.onUpload(field, [file], req);
    expect(removeBackground).toHaveBeenCalledOnce();
    expect(askBackgroundChoice).toHaveBeenCalledWith(file, removed);
    expect(calls[0]!.file).toBe(removed);
    const up = sent.filter((s) => s.path === '/upload');
    const main = up[up.length - 1]!;
    expect(String(main.form!.get('filename'))).toMatch(/\.webp$/);
    expect((main.form!.get('file') as File).type).toBe('image/webp');
    expect(main.form!.has('removeBg')).toBe(false);
    expect(up.every((u) => !/\.jpe?g$/i.test(String(u.form!.get('filename'))))).toBe(true);
  });

  it('con optimizeImages apagado igual codifica a WebP la foto sin fondo (sin achicar)', async () => {
    mockBackend();
    const { deps, calls } = fakeDeps({ removeBackground: async () => removed, askBackgroundChoice: async () => 'result' });
    const svc = createImageServices(baseConfig({ removeBackground: 'browser' }), { deps });
    await svc.onUpload({ type: 'image', optimizeImages: false } as never, [photo()], req);
    expect(calls[0]!.options.maxSize).toBe(Number.MAX_SAFE_INTEGER);
    expect(calls[0]!.options.variants).toEqual([]);
  });

  it('"usar original" sube la foto original optimizada', async () => {
    mockBackend();
    const { deps, calls } = fakeDeps({ removeBackground: async () => removed, askBackgroundChoice: async () => 'original' });
    const svc = createImageServices(baseConfig({ removeBackground: 'browser' }), { deps });
    const file = photo();
    await svc.onUpload(field, [file], req);
    expect(calls[0]!.file).toBe(file);
  });

  it('cancelar en la vista previa no sube nada y devuelve null', async () => {
    const { sent } = mockBackend();
    const { deps, encode } = fakeDeps({ removeBackground: async () => removed, askBackgroundChoice: async () => 'cancel' });
    const svc = createImageServices(baseConfig({ removeBackground: 'browser' }), { deps });
    expect(await svc.onUpload(field, [photo()], req)).toBeNull();
    expect(encode).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it('la vista previa real: "Usar original" resuelve y se limpia', async () => {
    const { askBackgroundChoice } = await import('../../../src/client/images/preview');
    URL.createObjectURL ??= () => 'blob:x';
    URL.revokeObjectURL ??= () => {};
    const p = askBackgroundChoice(photo(), removed);
    expect(document.querySelectorAll('img')).toHaveLength(2);
    (document.querySelector('[data-action="original"]') as HTMLButtonElement).click();
    expect(await p).toBe('original');
    expect(document.querySelector('[data-cms-dialog]')).toBeNull();
  });

  it('removeBackgroundInBrowser carga la librería recién al usarla', async () => {
    const mod = await import('../../../src/client/images/removeBg');
    expect(loads.count).toBe(0);
    const loadTransformers = vi.fn(async () => {
      loads.count++;
      return { AutoModel: { from_pretrained: vi.fn(async () => ({})) }, AutoProcessor: { from_pretrained: vi.fn(async () => ({})) }, RawImage: vi.fn() };
    });
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('stop');
    });
    await expect(mod.removeBackgroundInBrowser(photo(), { maxSize: 100, loadTransformers })).rejects.toThrow('stop');
    vi.unstubAllGlobals();
    expect(loads.count).toBe(1);
  });
});
