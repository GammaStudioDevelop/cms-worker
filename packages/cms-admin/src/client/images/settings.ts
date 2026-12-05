import type { CmsConfig, FieldConfig, ImageFormat, OptimizeImagesConfig, RemoveBackgroundMode } from '../../config/types';
import type { ImageSettings, VariantSpec } from './types';

type FieldLike = Pick<FieldConfig, 'optimizeImages' | 'removeBackground' | 'preset' | 'avifName'>;
type ImagesConfig = Pick<CmsConfig['images'], 'optimizeImages' | 'variants' | 'removeBackground'>;

/** `-w600` -> `{ suffix: '-w600', width: 600, height: 450 }`. Sufijos sin ancho se ignoran. */
export function parseVariants(suffixes: readonly string[] | undefined): VariantSpec[] {
  const out: VariantSpec[] = [];
  for (const suffix of suffixes ?? []) {
    const m = /w(\d{2,5})$/i.exec(suffix);
    if (!m) continue;
    const width = Number(m[1]);
    out.push({ suffix, width, height: Math.round((width * 3) / 4) });
  }
  return out;
}

function normalizeMode(v: unknown): RemoveBackgroundMode | undefined {
  if (v === true) return 'server';
  if (v === false) return false;
  if (v === 'server' || v === 'browser') return v;
  return undefined;
}

/** Config global (`images`) + override del campo -> ajustes de esta subida. */
export function resolveImageSettings(images: ImagesConfig, field: FieldLike | undefined): ImageSettings {
  const override = field?.optimizeImages;
  const merged: OptimizeImagesConfig = {
    ...images.optimizeImages,
    ...(typeof override === 'boolean' ? { enabled: override } : override && typeof override === 'object' ? override : {}),
  };
  const hero = field?.preset === 'hero';
  const removeBackground = normalizeMode(field?.removeBackground) ?? normalizeMode(images.removeBackground) ?? false;
  const formats = (hero ? merged.heroFormats : merged.formats) ?? [];
  const mainFormat: ImageFormat = formats.includes('webp') || !formats.includes('avif') ? 'webp' : 'avif';
  // El AVIF extra necesita dónde guardarse: `avifName` del campo (solo `image`).
  const avif = merged.enabled && mainFormat === 'webp' && formats.includes('avif') && Boolean(field?.avifName);
  return {
    enabled: merged.enabled,
    maxSize: hero ? merged.heroMaxSize : merged.maxSize,
    webpQuality: merged.webpQuality,
    avifQuality: merged.avifQuality,
    mainFormat,
    avif,
    hero,
    removeBackground,
    variants: merged.enabled && !hero ? parseVariants(images.variants) : [],
  };
}
