/**
 * Optimización de imágenes a WebP (+ AVIF opcional para el Hero) con jSquash (WASM).
 * Port del pipeline de un sitio existente.
 *
 * Los codecs se inyectan (`ImageCodecs`): por defecto se cargan con import() dinámico desde
 * `./images/jsquash` (los .wasm se importan como WebAssembly.Module, regla CompiledWasm de wrangler).
 * Los tests pueden pasar codecs falsos sin tocar WASM.
 */
import type { ImageFormat } from './images';

/** Lado mayor máximo (px). El Hero ocupa todo el ancho de pantalla. */
export const MAX_IMAGE_SIZE = 1600;
export const MAX_HERO_IMAGE_SIZE = 1920;
export const WEBP_OPTIONS = { quality: 80 } as const;
/** speed 8: buen equilibrio calidad/CPU. */
export const AVIF_OPTIONS = { quality: 55, speed: 8 } as const;

export interface DecodedImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Interfaz mínima de codecs (implementación real: `./images/jsquash`). */
export interface ImageCodecs {
  decode(bytes: ArrayBuffer, format: ImageFormat): Promise<DecodedImage>;
  resize(image: DecodedImage, width: number, height: number): Promise<DecodedImage>;
  encodeWebp(image: DecodedImage, options: { quality: number }): Promise<ArrayBuffer>;
  encodeAvif(image: DecodedImage, options: { quality: number; speed: number }): Promise<ArrayBuffer>;
}

export interface OptimizeInput {
  bytes: ArrayBuffer;
  /** Formato detectado por magic bytes (no por el cliente). */
  format: ImageFormat;
  /** Generar además la variante AVIF (Hero). También sube el límite a MAX_HERO_IMAGE_SIZE. */
  avif: boolean;
  /** Override del lado mayor máximo. */
  maxSize?: number;
}

export interface OptimizeResult {
  webp: ArrayBuffer;
  avif: ArrayBuffer | null;
  width: number;
  height: number;
}

/**
 * Error de optimización con la etapa en la que falló (L2): `load` (no cargó el WASM),
 * `decode` (la imagen no es decodificable: el upload responde 415) o `encode` (decodificó bien
 * pero falló la reducción/codificación: el upload puede guardar el original validado).
 */
export class OptimizeError extends Error {
  constructor(
    readonly stage: 'load' | 'decode' | 'encode',
    cause?: unknown,
  ) {
    super(`optimize failed at ${stage}`, { cause });
    this.name = 'OptimizeError';
  }
}

let defaultCodecs: Promise<ImageCodecs> | undefined;

/** Codecs jSquash reales (carga perezosa; si falla la carga, se reintenta en la próxima llamada). */
export function loadJsquashCodecs(): Promise<ImageCodecs> {
  return (defaultCodecs ??= import('./images/jsquash')
    .then((m) => m.jsquashCodecs)
    .catch((err: unknown) => {
      defaultCodecs = undefined;
      throw err;
    }));
}

/** Calcula el tamaño final manteniendo la proporción (solo reduce). */
export function fitWithin(width: number, height: number, maxSize: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSize) return { width, height };
  const scale = maxSize / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Req. 3: convierte a WebP (y AVIF si se pide). Lanza `OptimizeError` (con la etapa) si falla;
 * nunca devuelve los bytes de entrada. images.ts responde 415 si falla el decode y guarda el
 * original solo si decodificó bien y falló el encode.
 */
export async function optimizeImage(input: OptimizeInput, codecs?: ImageCodecs): Promise<OptimizeResult> {
  let c: ImageCodecs;
  try {
    c = codecs ?? (await loadJsquashCodecs());
  } catch (err) {
    throw new OptimizeError('load', err);
  }
  const maxSize = input.maxSize ?? (input.avif ? MAX_HERO_IMAGE_SIZE : MAX_IMAGE_SIZE);

  let image: DecodedImage;
  try {
    image = await c.decode(input.bytes, input.format);
  } catch (err) {
    throw new OptimizeError('decode', err);
  }
  if (!image || !(image.width > 0) || !(image.height > 0)) throw new OptimizeError('decode');

  try {
    const target = fitWithin(image.width, image.height, maxSize);
    if (target.width !== image.width || target.height !== image.height) {
      image = await c.resize(image, target.width, target.height);
    }
    const webp = await c.encodeWebp(image, { ...WEBP_OPTIONS });
    const avif = input.avif ? await c.encodeAvif(image, { ...AVIF_OPTIONS }) : null;
    return { webp, avif, width: image.width, height: image.height };
  } catch (err) {
    throw new OptimizeError('encode', err);
  }
}
