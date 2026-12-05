/**
 * Servicios de imágenes del panel: `createImageServices(config, ctx)` devuelve lo que el shell conecta
 * con los widgets (`FieldContext.onUpload / onPickImage / resolveImageUrl / imagePrefixes`).
 */
import type { CmsConfig } from '../../config/types';
import { describeError } from '../http';
import type { FieldContext, FieldInput, ImagePick, ImageRequest } from '../fields/types';
import { showToast } from '../ui/toast';
import { openImagePicker } from './picker';
import { resolveImageSettings, parseVariants } from './settings';
import { ImageCancelledError } from './types';
import type { ImageServicesContext, LibraryImage } from './types';
import { listImages, processAndUpload, withDeps } from './upload';

export interface ImageServices {
  onUpload: NonNullable<FieldContext['onUpload']>;
  onPickImage: NonNullable<FieldContext['onPickImage']>;
  resolveImageUrl: (url: string) => string;
  imagePrefixes: readonly string[];
}

const fmt = (n: number): string => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function createImageServices(config: Pick<CmsConfig, 'site' | 'images'>, ctx: ImageServicesContext = {}): ImageServices {
  const deps = withDeps(ctx.deps);
  const prefix = config.site.imagePrefix || '/images/';
  const prefixPath = (/^https?:\/\//i.test(prefix) ? new URL(prefix).pathname : prefix).replace(/\/*$/, '/');
  const imagePrefixes: readonly string[] = /^https:\/\//i.test(prefix) ? [prefix] : [];

  /** URLs viejas de `*.r2.dev` (sin acceso público) se muestran por la ruta del sitio. */
  const resolveImageUrl = (url: string): string => {
    if (typeof url !== 'string' || !url) return '';
    const m = /\.r2\.dev\/(?:images\/)?(.+)$/i.exec(url);
    return m ? `${prefixPath}${m[1]}` : url;
  };

  /** Valor a guardar: URL absoluta del backend, o `<prefijo><nombre>` con `site.imageUrls: "relative"`. */
  const toStored = (img: Pick<LibraryImage, 'name' | 'url'>): string => (config.site.imageUrls === 'relative' ? `${prefixPath}${img.name}` : img.url);

  const onUpload: ImageServices['onUpload'] = async (field: FieldInput, files: File[], req: ImageRequest) => {
    const settings = resolveImageSettings(config.images, field);
    const picks: ImagePick[] = [];
    const st: { close: (() => void) | null } = { close: null };
    const status = (text: string): void => {
      st.close?.();
      st.close = showToast(text, 'info', 0);
    };
    try {
      for (const [i, file] of files.entries()) {
        const label = files.length > 1 ? ` (${i + 1}/${files.length})` : '';
        try {
          const res = await processAndUpload(file, settings, deps, { uploadPrefix: field.uploadPrefix, onStatus: (t) => status(`${t}${label}`) });
          const url = config.site.imageUrls === 'relative' ? toStored({ name: res.url.split('/').pop() ?? '', url: res.url }) : res.url;
          const avifUrl = res.avifUrl && config.site.imageUrls === 'relative' ? toStored({ name: res.avifUrl.split('/').pop() ?? '', url: res.avifUrl }) : res.avifUrl;
          picks.push(avifUrl ? { url, avifUrl } : url);
          st.close?.();
          st.close = null;
          if (res.size !== res.originalSize) showToast(`Foto subida (${fmt(res.originalSize)} a ${fmt(res.size)})`, 'success');
        } catch (err) {
          st.close?.();
          st.close = null;
          if (err instanceof ImageCancelledError) continue;
          showToast(`${file.name}: ${describeError(err)}`, 'error');
        }
      }
    } finally {
      st.close?.();
    }
    if (!picks.length) return null;
    return req.multiple ? picks : picks[0];
  };

  const onPickImage: ImageServices['onPickImage'] = (field: FieldInput, req: ImageRequest) => {
    const variants = parseVariants(config.images.variants);
    return openImagePicker(
      {
        listImages,
        resolveImageUrl,
        imagePrefixes,
        toStored,
        backfill: variants.length ? { variants, settings: resolveImageSettings(config.images, undefined), deps } : undefined,
      },
      { multiple: req.multiple, current: req.current, targetLabel: field.label, itemId: ctx.getItemId?.() },
    );
  };

  return { onUpload, onPickImage, resolveImageUrl, imagePrefixes };
}

export { resolveImageSettings, parseVariants } from './settings';
export { processAndUpload, uploadFile, listImages } from './upload';
export { openImagePicker } from './picker';
export { removeBackgroundInBrowser, BG_MODEL_ID } from './removeBg';
export { ImageCancelledError } from './types';
export type * from './types';
