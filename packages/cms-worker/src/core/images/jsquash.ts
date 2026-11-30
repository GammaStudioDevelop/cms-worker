/**
 * Codecs de jSquash (WASM) para optimize.ts. Se carga con import() dinámico desde optimize.ts,
 * así un fallo de carga del WASM se traduce en un error manejable (y el upload guarda el original
 * ya validado por magic bytes). Port del optimizador de un sitio existente.
 */
import decodeJpeg, { init as initJpegDecode } from '@jsquash/jpeg/decode.js';
import decodePng, { init as initPngDecode } from '@jsquash/png/decode.js';
import decodeWebp, { init as initWebpDecode } from '@jsquash/webp/decode.js';
import decodeAvif, { init as initAvifDecode } from '@jsquash/avif/decode.js';
import encodeWebp, { init as initWebpEncode } from '@jsquash/webp/encode.js';
import encodeAvif, { init as initAvifEncode } from '@jsquash/avif/encode.js';
import resize, { initResize } from '@jsquash/resize/index.js';

import JPEG_DEC_WASM from '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm';
// @ts-expect-error el .wasm.d.ts de wasm-bindgen describe los exports de la instancia; con CompiledWasm el default es un WebAssembly.Module.
import PNG_DEC_WASM from '@jsquash/png/codec/pkg/squoosh_png_bg.wasm';
import WEBP_DEC_WASM from '@jsquash/webp/codec/dec/webp_dec.wasm';
import AVIF_DEC_WASM from '@jsquash/avif/codec/dec/avif_dec.wasm';
import WEBP_ENC_SIMD_WASM from '@jsquash/webp/codec/enc/webp_enc_simd.wasm';
import AVIF_ENC_WASM from '@jsquash/avif/codec/enc/avif_enc.wasm';
// @ts-expect-error el .wasm.d.ts de wasm-bindgen describe los exports de la instancia; con CompiledWasm el default es un WebAssembly.Module.
import RESIZE_WASM from '@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm';

import type { DecodedImage, ImageCodecs } from '../optimize';

// @jsquash/resize crea ImageData, que no existe como global en Workers.
const g = globalThis as { ImageData?: unknown };
if (typeof g.ImageData === 'undefined') {
  g.ImageData = class ImageData {
    constructor(
      public data: Uint8ClampedArray,
      public width: number,
      public height: number,
    ) {}
  };
}

/* Los .d.ts de jSquash no declaran la sobrecarga init(WebAssembly.Module) que sí acepta el JS. */
type InitWithModule = (module: WebAssembly.Module) => Promise<unknown>;
const withModule = (fn: unknown, module: WebAssembly.Module) => () => (fn as InitWithModule)(module);

function once(fn: () => Promise<unknown>): () => Promise<unknown> {
  let p: Promise<unknown> | undefined;
  return () => (p ??= fn().catch((err: unknown) => {
    p = undefined;
    throw err;
  }));
}

const ready = {
  jpeg: once(withModule(initJpegDecode, JPEG_DEC_WASM)),
  png: once(withModule(initPngDecode, PNG_DEC_WASM as WebAssembly.Module)),
  webp: once(withModule(initWebpDecode, WEBP_DEC_WASM)),
  avif: once(withModule(initAvifDecode, AVIF_DEC_WASM)),
  webpEncode: once(withModule(initWebpEncode, WEBP_ENC_SIMD_WASM)),
  avifEncode: once(withModule(initAvifEncode, AVIF_ENC_WASM)),
  resize: once(() => initResize(RESIZE_WASM as WebAssembly.Module)),
};

type AnyImageData = Parameters<typeof encodeWebp>[0];
const asImage = (img: DecodedImage) => img as unknown as AnyImageData;
const fromImage = (img: { data: Uint8ClampedArray; width: number; height: number }): DecodedImage => img;

export const jsquashCodecs: ImageCodecs = {
  async decode(bytes, format) {
    await ready[format]();
    switch (format) {
      // Respeta la orientación EXIF (fotos verticales de celular).
      case 'jpeg':
        return fromImage(await decodeJpeg(bytes, { preserveOrientation: true }));
      case 'png':
        return fromImage(await decodePng(bytes));
      case 'webp':
        return fromImage(await decodeWebp(bytes));
      case 'avif': {
        const img = await decodeAvif(bytes);
        if (!img) throw new Error('avif decode failed');
        return fromImage(img as unknown as DecodedImage);
      }
    }
  },
  async resize(image, width, height) {
    await ready.resize();
    return fromImage(await resize(asImage(image), { width, height }));
  },
  async encodeWebp(image, options) {
    await ready.webpEncode();
    return encodeWebp(asImage(image), options);
  },
  async encodeAvif(image, options) {
    await ready.avifEncode();
    return encodeAvif(asImage(image), options);
  },
};
