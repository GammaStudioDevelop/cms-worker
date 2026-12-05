import type { ImageFormat, RemoveBackgroundMode } from '../../config/types';

/** Una versión liviana (`-w600`): se genera con el ancho del sufijo y proporción 4:3. */
export interface VariantSpec {
  suffix: string;
  width: number;
  height: number;
}

/** Ajustes ya resueltos (config global + override del campo) para una subida. */
export interface ImageSettings {
  enabled: boolean;
  /** Lado mayor máximo en píxeles (`heroMaxSize` si el campo es hero). */
  maxSize: number;
  webpQuality: number;
  avifQuality: number;
  /** Formato de la imagen principal (la que se guarda en el campo): WebP si la lista lo incluye, si no AVIF. */
  mainFormat: ImageFormat;
  /** Se genera y sube además una versión AVIF aparte (principal WebP + `avifName` en el campo). */
  avif: boolean;
  hero: boolean;
  removeBackground: RemoveBackgroundMode;
  variants: VariantSpec[];
}

export interface EncodeOptions {
  maxSize: number;
  webpQuality: number;
  avifQuality: number;
  /** Codificar la imagen principal en WebP. Por defecto sí. */
  webp?: boolean;
  /** Codificar además (o en su lugar) la imagen en AVIF. */
  avif: boolean;
  /** Las versiones livianas siempre son WebP. */
  variants: VariantSpec[];
  /** Solo las versiones livianas (completar fotos ya subidas). */
  variantsOnly?: boolean;
}

export interface EncodeResult {
  width: number;
  height: number;
  webp?: ArrayBuffer;
  avif?: ArrayBuffer;
  /** Por sufijo (`-w600`). */
  variants: Record<string, ArrayBuffer>;
}

export type EncodeFn = (file: Blob, options: EncodeOptions) => Promise<EncodeResult>;

export type BackgroundChoice = 'result' | 'original' | 'cancel';

/** Dependencias reemplazables (tests, o un sitio que quiere otro motor). */
export interface ImageDeps {
  encode: EncodeFn;
  /** Quita el fondo en el navegador. Devuelve un blob con transparencia (PNG). */
  removeBackground: (file: Blob, opts: { maxSize: number; onStatus?: (text: string) => void }) => Promise<Blob>;
  /** Vista previa antes/después. */
  askBackgroundChoice: (original: Blob, result: Blob) => Promise<BackgroundChoice>;
  /** `fetch` para bajar fotos ya subidas (mismo origen). */
  fetch: typeof fetch;
}

export interface ImageServicesContext {
  /** Id del ítem que se está editando: habilita el filtro "Solo este ítem" del picker. */
  getItemId?: () => string;
  deps?: Partial<ImageDeps>;
}

/** Foto de la biblioteca (`GET /images`). */
export interface LibraryImage {
  key: string;
  name: string;
  url: string;
  size?: number;
  uploaded?: string;
  missingVariants?: boolean;
}

export interface UploadResponse {
  success: boolean;
  key?: string;
  name?: string;
  url?: string;
  size?: number;
  backgroundRemoved?: boolean;
  removeBgError?: string | null;
  error?: string;
}

/** El usuario canceló (p. ej. en la vista previa del fondo): no es un error. */
export class ImageCancelledError extends Error {
  constructor() {
    super('Cancelado');
    this.name = 'ImageCancelledError';
  }
}
