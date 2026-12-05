/**
 * Conversión en el navegador (jSquash = códecs de Squoosh en WebAssembly): redimensiona al lado mayor
 * indicado y codifica WebP y/o AVIF (las versiones livianas siempre WebP). Lo usa el Web Worker; si no hay Worker, el hilo principal.
 * Conserva la transparencia (las imágenes con fondo quitado nunca pasan por JPEG).
 */
import type { EncodeOptions, EncodeResult } from './types';

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function resize(bitmap: ImageBitmap, width: number, height: number): ImageData {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!ctx) throw new Error('El navegador no permite procesar imágenes (canvas no disponible).');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}

export async function encodeImage(file: Blob, options: EncodeOptions): Promise<EncodeResult> {
  let bitmap: ImageBitmap;
  try {
    // Aplica la orientación EXIF por defecto (fotos de celular giradas).
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('El navegador no pudo leer la imagen. Usá una foto JPG, PNG, WebP o AVIF.');
  }
  try {
    const scale = Math.min(1, options.maxSize / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const result: EncodeResult = { width, height, variants: {} };

    if (!options.variantsOnly) {
      const imageData = resize(bitmap, width, height);
      if (options.webp !== false) {
        const { default: encodeWebp } = await import('@jsquash/webp/encode.js');
        // method 6 + sharp YUV: algo más lento, archivos más chicos y bordes de color más nítidos.
        const webp = await encodeWebp(imageData, { quality: options.webpQuality, method: 6, use_sharp_yuv: 1 });
        // Un WebP que ya cumplía el tamaño puede salir más pesado al recodificarlo: se conserva el original.
        const keep = file.type === 'image/webp' && scale === 1 && webp.byteLength >= file.size;
        result.webp = keep ? await file.arrayBuffer() : webp;
      }
      if (options.avif) {
        const { default: encodeAvif } = await import('@jsquash/avif/encode.js');
        result.avif = await encodeAvif(imageData, { quality: options.avifQuality, speed: 6 });
      }
    }

    for (const v of options.variants) {
      // Lado justo para llenar la caja sin agrandar; la card recorta el resto con object-cover.
      const s = Math.min(1, Math.max(v.width / bitmap.width, v.height / bitmap.height));
      const data = resize(bitmap, Math.max(1, Math.round(bitmap.width * s)), Math.max(1, Math.round(bitmap.height * s)));
      const { default: encodeWebp } = await import('@jsquash/webp/encode.js');
      result.variants[v.suffix] = await encodeWebp(data, { quality: options.webpQuality, method: 6, use_sharp_yuv: 1 });
    }
    return result;
  } finally {
    bitmap.close?.();
  }
}
