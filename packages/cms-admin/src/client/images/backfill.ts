/** Completa las versiones livianas (`-w600`, ...) de fotos subidas antes de tenerlas, desde la original. */
import { cmsConfirm } from '../ui/confirm';
import { showToast } from '../ui/toast';
import { uploadVariants } from './upload';
import type { ImageDeps, ImageSettings, LibraryImage, VariantSpec } from './types';

export interface BackfillResult {
  done: number;
  failed: number;
}

export const countMissing = (images: readonly LibraryImage[]): number => images.filter((i) => i.missingVariants).length;

export async function backfillVariants(
  images: readonly LibraryImage[],
  variants: VariantSpec[],
  settings: ImageSettings,
  deps: ImageDeps,
  onProgress?: (current: number, total: number) => void,
): Promise<BackfillResult | null> {
  const pending = images.filter((i) => i.missingVariants);
  if (pending.length === 0 || variants.length === 0) return { done: 0, failed: 0 };
  const ok = await cmsConfirm({
    title: 'Generar versiones livianas',
    message: `Se van a generar las versiones livianas de ${pending.length} ${pending.length === 1 ? 'foto' : 'fotos'}. Puede tardar unos minutos: no cierres esta pestaña.`,
    confirmLabel: 'Generar',
  });
  if (!ok) return null;
  let done = 0;
  let failed = 0;
  // De a una: no se satura la memoria con fotos grandes.
  for (const [i, img] of pending.entries()) {
    onProgress?.(i + 1, pending.length);
    try {
      // Ruta del mismo origen: una URL con otro dominio no pasaría por CORS.
      const res = await deps.fetch(new URL(img.url, location.href).pathname, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await uploadVariants(await res.blob(), img.name.replace(/\.[^.]+$/, ''), variants, settings, deps);
      img.missingVariants = false;
      done++;
    } catch {
      failed++;
    }
  }
  showToast(
    failed
      ? `Versiones generadas para ${done} ${done === 1 ? 'foto' : 'fotos'}; ${failed} con error. Podés reintentar.`
      : `Versiones generadas para ${done} ${done === 1 ? 'foto' : 'fotos'}.`,
    failed ? 'error' : 'success',
  );
  return { done, failed };
}
