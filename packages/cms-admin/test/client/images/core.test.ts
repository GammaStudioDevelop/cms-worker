// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webp = vi.hoisted(() => vi.fn(async () => new ArrayBuffer(8)));
const avif = vi.hoisted(() => vi.fn(async () => new ArrayBuffer(5)));
vi.mock('@jsquash/webp/encode.js', () => ({ default: webp }));
vi.mock('@jsquash/avif/encode.js', () => ({ default: avif }));

import { encodeImage } from '../../../src/client/images/core';

const drawn: { w: number; h: number }[] = [];
class FakeCanvas {
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext() {
    return {
      drawImage: () => drawn.push({ w: this.width, h: this.height }),
      getImageData: () => ({ width: this.width, height: this.height, data: new Uint8ClampedArray(this.width * this.height * 4) }),
    };
  }
}

beforeEach(() => {
  drawn.length = 0;
  webp.mockClear();
  avif.mockClear();
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 2000, close: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

const opts = { maxSize: 1600, webpQuality: 80, avifQuality: 55, avif: false, variants: [] };

describe('encodeImage', () => {
  it('achica al lado mayor sin deformar y codifica WebP con la calidad pedida', async () => {
    const r = await encodeImage(new Blob([new Uint8Array(10)], { type: 'image/png' }), opts);
    expect(r).toMatchObject({ width: 1600, height: 800 });
    expect(webp).toHaveBeenCalledWith(expect.objectContaining({ width: 1600, height: 800 }), expect.objectContaining({ quality: 80 }));
    expect(avif).not.toHaveBeenCalled();
    expect(r.avif).toBeUndefined();
  });

  it('nunca agranda una imagen chica', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 300, height: 200, close: () => {} }));
    expect((await encodeImage(new Blob(), opts)).width).toBe(300);
  });

  it('AVIF con calidad y speed 6 solo cuando se pide', async () => {
    const r = await encodeImage(new Blob(), { ...opts, avif: true });
    expect(avif).toHaveBeenCalledWith(expect.anything(), { quality: 55, speed: 6 });
    expect(r.avif).toBeInstanceOf(ArrayBuffer);
  });

  it('webp:false + avif: solo AVIF como principal, sin WebP de la principal', async () => {
    const r = await encodeImage(new Blob(), { ...opts, webp: false, avif: true });
    expect(r.webp).toBeUndefined();
    expect(r.avif).toBeInstanceOf(ArrayBuffer);
    expect(webp).not.toHaveBeenCalled();
  });

  it('las versiones livianas son WebP aunque la principal sea AVIF', async () => {
    const r = await encodeImage(new Blob(), { ...opts, webp: false, avif: true, variants: [{ suffix: '-w600', width: 600, height: 450 }] });
    expect(Object.keys(r.variants)).toEqual(['-w600']);
    expect(webp).toHaveBeenCalledTimes(1);
  });

  it('versiones livianas desde la original, y variantsOnly no codifica la principal', async () => {
    const r = await encodeImage(new Blob(), { ...opts, variantsOnly: true, variants: [{ suffix: '-w600', width: 600, height: 450 }] });
    expect(r.webp).toBeUndefined();
    expect(Object.keys(r.variants)).toEqual(['-w600']);
    // caja 600x450 cubierta por una foto 4000x2000: alto 450 -> ancho 900.
    expect(drawn.at(-1)).toEqual({ w: 900, h: 450 });
  });
});
