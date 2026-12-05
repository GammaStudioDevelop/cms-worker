/** Subida al backend (`POST /upload`, `GET /images`) y pipeline archivo -> fondo -> tamaño -> WebP/AVIF -> upload. Las versiones livianas siempre son WebP. */
import { adminFetch } from '../http';
import { showToast } from '../ui/toast';
import { encodeWithWorker } from './optimizer';
import { removeBackgroundInBrowser } from './removeBg';
import { askBackgroundChoice } from './preview';
import { ImageCancelledError } from './types';
import type { EncodeOptions, ImageDeps, ImageSettings, LibraryImage, UploadResponse, VariantSpec } from './types';

export const defaultDeps = (): ImageDeps => ({
  encode: encodeWithWorker,
  removeBackground: removeBackgroundInBrowser,
  askBackgroundChoice,
  fetch: (input, init) => globalThis.fetch(input, init),
});

export function withDeps(partial: Partial<ImageDeps> | undefined): ImageDeps {
  return { ...defaultDeps(), ...partial };
}

export interface UploadOptions {
  filename: string;
  /** `removeBg=1`: el backend quita el fondo (Cloudflare Images). */
  removeBg?: boolean;
  /** Se sube también una versión AVIF aparte. */
  avif?: boolean;
}

/** `POST /upload` con `optimize=0`: el navegador ya optimizó, el backend guarda tal cual. */
export async function uploadFile(file: Blob, opts: UploadOptions): Promise<UploadResponse & { url: string; name: string }> {
  const form = new FormData();
  form.append('file', file, opts.filename);
  form.append('filename', opts.filename);
  form.append('optimize', '0');
  if (opts.avif) form.append('avif', '1');
  if (opts.removeBg) form.append('removeBg', '1');
  const json = await adminFetch<UploadResponse>('/upload', { method: 'POST', body: form });
  if (!json || !json.success || !json.url) throw new Error(json?.error || 'El servidor no confirmó la subida.');
  return { ...json, url: json.url, name: json.name ?? opts.filename };
}

export async function listImages(): Promise<LibraryImage[]> {
  const json = await adminFetch<{ success?: boolean; images?: LibraryImage[] }>('/images');
  return json?.success && Array.isArray(json.images) ? json.images : [];
}

const stripExt = (name: string): string => name.replace(/\.[^./\\]+$/, '');

/** Nombre base único y seguro (`[a-z0-9_-]`) para una foto nueva. */
export function makeBaseName(file: File, uploadPrefix?: string): string {
  const slug = (s: string): string =>
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
  const stem = slug(uploadPrefix || '') || slug(stripExt(file.name)) || 'foto';
  return `${stem}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export interface PipelineResult {
  url: string;
  avifUrl?: string;
  originalSize: number;
  size: number;
}

const toFile = (buf: ArrayBuffer, name: string, type: string): File => new File([buf], name, { type });

/** Se pidió quitar el fondo en el servidor y no se pudo (o el sitio no lo tiene activado): la foto quedó con fondo. */
function warnIfBackgroundKept(res: UploadResponse): void {
  if (res.backgroundRemoved === true) return;
  if (res.removeBgError) console.error('cms-admin: no se pudo quitar el fondo:', res.removeBgError);
  showToast('La foto se subió, pero no se pudo quitar el fondo. Avisale a quien administra el sitio si se repite.', 'warning');
}

/** Sube las versiones livianas de una imagen (WebP `${base}${suffix}.webp`). */
export async function uploadVariants(source: Blob, baseName: string, variants: VariantSpec[], settings: ImageSettings, deps: ImageDeps): Promise<number> {
  if (!variants.length) return 0;
  const res = await deps.encode(source, encodeOptions(settings, { variants, variantsOnly: true }));
  let n = 0;
  for (const v of variants) {
    const buf = res.variants[v.suffix];
    if (!buf) throw new Error(`No se pudo generar la versión ${v.suffix}.`);
    await uploadFile(toFile(buf, `${baseName}${v.suffix}.webp`, 'image/webp'), { filename: `${baseName}${v.suffix}.webp` });
    n++;
  }
  return n;
}

function encodeOptions(s: ImageSettings, extra: Partial<EncodeOptions> = {}): EncodeOptions {
  const avifMain = s.mainFormat === 'avif';
  return { maxSize: s.maxSize, webpQuality: s.webpQuality, avifQuality: s.avifQuality, webp: !avifMain, avif: avifMain || s.avif, variants: s.variants, ...extra };
}

/**
 * Pipeline de una foto: (fondo) -> tamaño -> principal (WebP o AVIF) (+AVIF extra) -> upload. Con `enabled: false` sube el original
 * sin tocarlo (salvo que se haya quitado el fondo en el navegador: ahí se codifica al formato principal, nunca JPEG).
 */
export async function processAndUpload(
  file: File,
  settings: ImageSettings,
  deps: ImageDeps,
  opts: { uploadPrefix?: string; onStatus?: (text: string) => void } = {},
): Promise<PipelineResult> {
  const status = opts.onStatus ?? (() => {});
  const base = makeBaseName(file, opts.uploadPrefix);
  let source: Blob = file;
  let bgRemovedInBrowser = false;

  if (settings.removeBackground === 'browser') {
    const removed = await deps.removeBackground(file, { maxSize: Math.max(settings.maxSize, 1024), onStatus: status });
    const choice = await deps.askBackgroundChoice(file, removed);
    if (choice === 'cancel') throw new ImageCancelledError();
    if (choice === 'result') {
      source = removed;
      bgRemovedInBrowser = true;
    }
  }
  const serverBg = settings.removeBackground === 'server';

  // Sin optimizar: el original tal cual (el backend valida formato y tamaño).
  if (!settings.enabled && !bgRemovedInBrowser) {
    status('Subiendo...');
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] ?? 'jpg').toLowerCase();
    const up = await uploadFile(file, { filename: `${base}.${ext}`, removeBg: serverBg });
    if (serverBg) warnIfBackgroundKept(up);
    return { url: up.url, originalSize: file.size, size: file.size };
  }

  status('Optimizando...');
  // Con el fondo quitado por el servidor las versiones se generan después, desde la foto ya sin fondo.
  const variants = serverBg ? [] : settings.variants;
  // Con el fondo quitado por el servidor, la principal sigue siendo WebP y no hay AVIF extra.
  const avifMain = settings.mainFormat === 'avif' && !serverBg;
  const avifExtra = settings.avif && !serverBg;
  const enc = await deps.encode(
    source,
    encodeOptions(settings, {
      webp: !avifMain,
      avif: avifMain || avifExtra,
      variants,
      // Con el fondo quitado y la optimización apagada: se codifica al formato principal pero sin achicar.
      ...(settings.enabled ? {} : { maxSize: Number.MAX_SAFE_INTEGER, avif: avifMain, variants: [] }),
    }),
  );
  const mainBuf = avifMain ? enc.avif : enc.webp;
  if (!mainBuf) throw new Error(`No se pudo generar la imagen en formato ${avifMain ? 'AVIF' : 'WebP'}.`);
  const mainExt = avifMain ? 'avif' : 'webp';
  const webp = toFile(mainBuf, `${base}.${mainExt}`, `image/${mainExt}`);

  for (const v of variants) {
    const buf = enc.variants[v.suffix];
    if (!buf) throw new Error(`No se pudo generar la versión ${v.suffix}.`);
    status('Subiendo versiones...');
    await uploadFile(toFile(buf, `${base}${v.suffix}.webp`, 'image/webp'), { filename: `${base}${v.suffix}.webp` });
  }

  status('Subiendo...');
  const main = await uploadFile(webp, { filename: webp.name, removeBg: serverBg, avif: avifExtra && Boolean(enc.avif) });
  if (serverBg) warnIfBackgroundKept(main);
  let avifUrl: string | undefined;
  if (avifExtra && !avifMain && enc.avif) {
    status('Subiendo AVIF...');
    const avifFile = toFile(enc.avif, `${stripExt(main.name)}.avif`, 'image/avif');
    avifUrl = (await uploadFile(avifFile, { filename: avifFile.name })).url;
  }
  if (serverBg && settings.variants.length) {
    status('Generando versiones...');
    try {
      const res = await deps.fetch(new URL(main.url, location.href).pathname, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await uploadVariants(await res.blob(), stripExt(main.name), settings.variants, settings, deps);
    } catch {
      showToast('La foto se subió, pero no se pudieron generar las versiones livianas. Podés generarlas desde la biblioteca.', 'warning');
    }
  }
  return { url: main.url, avifUrl, originalSize: file.size, size: webp.size };
}
