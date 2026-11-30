/**
 * Imágenes en R2: subida (req. 3), servido (req. 1 y 4), listado para el panel y limpieza.
 * Bases: workers existentes (magic bytes, no pisar keys, tamaño máximo, /media/),
 * sitios existentes (optimización con jSquash, AVIF para el Hero, removeBg con Cloudflare Images).
 *
 * Decisiones:
 * - El formato sale de los magic bytes; la extensión y el Content-Type los elige el servidor.
 *   Al servir, el Content-Type sale de la extensión de la key (nunca de la metadata guardada).
 * - Nunca se pisa una key: si existe, se agrega un sufijo `-<base36>` (y se devuelve el nombre final).
 *   El put es condicional (`onlyIf: etagDoesNotMatch '*'`) para cubrir carreras entre dos subidas.
 * - Con optimize activo (L2/L3): se leen ancho/alto de la cabecera y se rechaza por encima de
 *   `images.maxPixels` (413) o con cabecera ilegible (415) ANTES del decode WASM. Si jSquash no
 *   puede decodificar, 415 y no se guarda nada (políglotas). Solo si decodificó bien y falla el
 *   encode se guarda el original con su extensión/Content-Type reales (`optimized:false`).
 *   Si el WASM no carga, 500 JSON. Con optimize=0 no hay decode: basta la validación por magic bytes.
 * - `url` (listado y upload) absoluta con el origin del request, como los Workers de A/B, salvo
 *   `images.absoluteUrls: false` (relativa, como la variante C). La key va codificada.
 */
import type { CmsConfig, CmsEnv } from '../config';
import { MAX_HERO_IMAGE_SIZE, MAX_IMAGE_SIZE, OptimizeError, optimizeImage, type ImageCodecs } from './optimize';
import { readImageDimensions } from './images/dimensions';

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'avif';

/** Extensión y Content-Type que elige el servidor para cada formato detectado. */
export const IMAGE_TYPES: Record<ImageFormat, { ext: string; contentType: string }> = {
  jpeg: { ext: 'jpg', contentType: 'image/jpeg' },
  png: { ext: 'png', contentType: 'image/png' },
  webp: { ext: 'webp', contentType: 'image/webp' },
  avif: { ext: 'avif', contentType: 'image/avif' },
};

/** Extensiones que se sirven (gif/svg solo por imágenes legadas; las subidas aceptan los 4 formatos). */
const SERVE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

export const DEFAULT_MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const DEFAULT_MAX_PIXELS = 40_000_000;
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const IMAGE_CSP = "default-src 'none'; sandbox";
/** Margen del multipart (boundary, campos) para el chequeo temprano por Content-Length. */
const MULTIPART_OVERHEAD = 64 * 1024;

/* ------------------------------------------------------------------ utilidades */

export interface ImagePrefix {
  /** Prefijo público, p. ej. '/images/'. */
  path: '/images/' | '/media/';
  /** Prefijo de la key en R2, p. ej. 'images/'. */
  key: 'images/' | 'media/';
}

export function imagePrefix(config: CmsConfig): ImagePrefix {
  const path = config.images?.prefix === '/media/' ? '/media/' : '/images/';
  return { path, key: path === '/media/' ? 'media/' : 'images/' };
}

/** Base para las `url`: origin del request (C6) o vacío si `absoluteUrls: false`. */
function urlBase(request: Request, config: CmsConfig): string {
  return config.images?.absoluteUrls === false ? '' : new URL(request.url).origin;
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const fail = (status: number, error: string, code?: string) =>
  json(status, code ? { success: false, error, code } : { success: false, error });

function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m?.[1]?.toLowerCase() ?? '';
}

/** Content-Type para servir según la extensión; null si no es una extensión de imagen. */
export function contentTypeForKey(key: string): string | null {
  return SERVE_TYPES[extOf(key)] ?? null;
}

/** Codifica cada segmento de la key para usarla en una URL. */
function encodeName(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/');
}

/** Nombre relativo seguro (sin traversal, sin barras invertidas ni caracteres de control). */
function isSafeRelativeName(name: string): boolean {
  if (!name || name.length > 1024) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(name)) return false;
  return name.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/* ------------------------------------------------------------------ detección */

/** Req. 3: detecta formato por magic bytes (jpeg, png, webp, avif); null si no es imagen soportada. */
export function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  const b = bytes;
  const ascii = (start: number, end: number) =>
    b.length >= end ? String.fromCharCode(...b.subarray(start, end)) : '';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 8) === 'PNG\r\n\u001a\n') return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp' && (ascii(8, 12) === 'avif' || ascii(8, 12) === 'avis')) return 'avif';
  return null;
}

/* ------------------------------------------------------------------ nombres */

/**
 * Nombre base seguro, sin extensión (la pone el formato detectado): solo `[a-zA-Z0-9_-]`,
 * sin acentos, sin rutas, máximo 80 caracteres. Vacío si no queda nada utilizable.
 */
export function sanitizeBaseName(raw: string): string {
  const basename = String(raw ?? '').split(/[\\/]/).pop() ?? '';
  return basename
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 80)
    .replace(/[-_]+$/, '');
}

/* ------------------------------------------------------------------ subida */

/** Binding de Cloudflare Images (solo lo necesario para quitar el fondo). */
interface ImagesBindingLike {
  input(stream: ReadableStream): {
    transform(t: Record<string, unknown>): {
      output(o: { format: string }): Promise<{ image(): ReadableStream }>;
    };
  };
}

export interface UploadDeps {
  /** Codecs de optimización (default: jSquash). */
  codecs?: ImageCodecs;
  /** Reloj para los sufijos (tests). */
  now?: () => number;
}

interface PendingObject {
  bytes: ArrayBuffer;
  format: ImageFormat;
}

/** Put que solo crea (falla si la key ya existe). Devuelve false si otra escritura ganó. */
async function putIfAbsent(bucket: R2Bucket, key: string, obj: PendingObject): Promise<boolean> {
  const res = await bucket.put(key, obj.bytes, {
    httpMetadata: { contentType: IMAGE_TYPES[obj.format].contentType, cacheControl: IMAGE_CACHE_CONTROL },
    onlyIf: { etagDoesNotMatch: '*' },
  });
  return res !== null;
}

/**
 * Guarda todos los objetos con el mismo nombre base sin pisar nada: prueba `base`, luego
 * `base-<t36>` y `base-<t36>-<rand>`. Devuelve el nombre base final.
 */
async function storeWithoutOverwrite(
  bucket: R2Bucket,
  keyPrefix: string,
  base: string,
  objects: PendingObject[],
  now: () => number,
): Promise<string> {
  const stamp = now().toString(36);
  for (let attempt = 0; attempt < 6; attempt++) {
    const candidate =
      attempt === 0
        ? base
        : attempt === 1
          ? `${base}-${stamp}`
          : `${base}-${stamp}-${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`;
    const keys = objects.map((o) => `${keyPrefix}${candidate}.${IMAGE_TYPES[o.format].ext}`);
    const existing = await Promise.all(keys.map((k) => bucket.head(k)));
    if (existing.some(Boolean)) continue;

    const written: string[] = [];
    let ok = true;
    for (let i = 0; i < objects.length; i++) {
      if (await putIfAbsent(bucket, keys[i]!, objects[i]!)) written.push(keys[i]!);
      else {
        ok = false;
        break;
      }
    }
    if (ok) return candidate;
    // Carrera con otra subida: se deshace solo lo que escribió esta llamada y se prueba otro nombre.
    if (written.length) await bucket.delete(written);
  }
  throw new Error('no se encontró un nombre libre');
}

async function removeBackground(
  env: CmsEnv,
  bytes: ArrayBuffer,
  output: 'image/png' | 'image/webp',
): Promise<ArrayBuffer> {
  const images = env.IMAGES as ImagesBindingLike | undefined;
  if (!images || typeof images.input !== 'function') throw new Error('Binding IMAGES no configurado');
  const result = await images
    .input(new Blob([bytes]).stream())
    .transform({ segment: 'foreground' })
    .output({ format: output });
  return new Response(result.image()).arrayBuffer();
}

/**
 * Req. 3: POST upload multipart (`file`, `filename`, `avif`, `optimize`, `removeBg`). Extensión y
 * Content-Type elegidos por el servidor, tamaño máximo (413), 415 si no es imagen, nunca pisa una
 * key existente, devuelve `url` y `name` finales. Acepta .avif con optimize=0.
 */
export async function handleUpload(
  request: Request,
  env: CmsEnv,
  config: CmsConfig,
  deps: UploadDeps = {},
): Promise<Response> {
  const prefix = imagePrefix(config);
  const maxBytes = config.images?.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const now = deps.now ?? Date.now;

  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('multipart/form-data')) {
    return fail(415, 'La subida debe ser multipart/form-data', 'unsupported_media_type');
  }
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes + MULTIPART_OVERHEAD) {
    return fail(413, 'El archivo supera el tamaño máximo permitido', 'too_large');
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, 'Formulario inválido', 'bad_request');
  }
  const file = form.get('file') as unknown;
  if (!(file instanceof Blob)) return fail(400, 'No se envió ningún archivo válido', 'bad_request');
  if (file.size > maxBytes) return fail(413, 'El archivo supera el tamaño máximo permitido', 'too_large');

  let bytes = await file.arrayBuffer();
  if (bytes.byteLength > maxBytes) return fail(413, 'El archivo supera el tamaño máximo permitido', 'too_large');
  let format = detectImageFormat(new Uint8Array(bytes));
  if (!format) {
    return fail(415, 'Formato no soportado. Usá una imagen JPG, PNG, WebP o AVIF.', 'unsupported_media_type');
  }

  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v : '';
  };
  const wantsOptimize = field('optimize') !== '0';
  const wantsAvif = field('avif') === '1' && config.images?.avifForHero !== false;
  const wantsRemoveBg = field('removeBg') === '1' && config.images?.removeBackground === true;

  const rawName = field('filename') || field('name') || (file instanceof File ? file.name : '');
  const base = sanitizeBaseName(rawName) || `foto-${now().toString(36)}`;

  // Quitar el fondo (opcional por config). La salida se vuelve a validar por magic bytes.
  let backgroundRemoved = false;
  let removeBgError: string | null = null;
  if (wantsRemoveBg) {
    try {
      const out = await removeBackground(env, bytes, wantsOptimize ? 'image/png' : 'image/webp');
      const outFormat = detectImageFormat(new Uint8Array(out));
      if (!outFormat) throw new Error('Cloudflare Images devolvió un formato inesperado');
      bytes = out;
      format = outFormat;
      backgroundRemoved = true;
    } catch (err) {
      console.error('[images] removeBg falló:', err);
      removeBgError = err instanceof Error && err.message === 'Binding IMAGES no configurado' ? err.message : 'No se pudo quitar el fondo';
    }
  }

  const objects: PendingObject[] = [];
  let optimized = false;
  let optimizeError: string | null = null;
  let width: number | undefined;
  let height: number | undefined;
  if (wantsOptimize) {
    // L3: límite de píxeles antes del decode WASM.
    const dims = readImageDimensions(new Uint8Array(bytes), format);
    if (!dims) return fail(415, 'No se pudo leer la imagen', 'unsupported_media_type');
    const maxPixels = config.images?.maxPixels ?? DEFAULT_MAX_PIXELS;
    if (dims.width * dims.height > maxPixels) {
      return fail(413, 'La imagen tiene demasiados píxeles', 'too_many_pixels');
    }
    try {
      const r = await optimizeImage(
        { bytes, format, avif: wantsAvif, maxSize: wantsAvif ? MAX_HERO_IMAGE_SIZE : MAX_IMAGE_SIZE },
        deps.codecs,
      );
      // Defensa: la salida de jSquash también tiene que ser lo que dice ser.
      if (detectImageFormat(new Uint8Array(r.webp)) !== 'webp') throw new OptimizeError('encode');
      objects.push({ bytes: r.webp, format: 'webp' });
      if (r.avif) {
        if (detectImageFormat(new Uint8Array(r.avif)) !== 'avif') throw new OptimizeError('encode');
        objects.push({ bytes: r.avif, format: 'avif' });
      }
      optimized = true;
      width = r.width;
      height = r.height;
    } catch (err) {
      const stage = err instanceof OptimizeError ? err.stage : 'encode';
      if (stage === 'decode') {
        return fail(415, 'La imagen está dañada o no se puede leer', 'unsupported_media_type');
      }
      if (stage === 'load') {
        console.error('[images] no cargó el optimizador:', err);
        return fail(500, 'El optimizador de imágenes no está disponible', 'optimizer_unavailable');
      }
      console.error('[images] falló el encode, se guarda el original decodificable:', err);
      objects.length = 0;
      optimizeError = 'No se pudo optimizar la imagen; se guardó el original';
    }
  }
  if (!objects.length) objects.push({ bytes, format });

  let finalBase: string;
  try {
    finalBase = await storeWithoutOverwrite(env.BUCKET, prefix.key, base, objects, now);
  } catch (err) {
    console.error('[images] no se pudo guardar la imagen:', err);
    return fail(500, 'No se pudo guardar la imagen', 'internal');
  }

  const main = objects[0]!;
  const name = `${finalBase}.${IMAGE_TYPES[main.format].ext}`;
  const avifObj = objects.find((o, i) => i > 0 && o.format === 'avif');
  const avifName = avifObj ? `${finalBase}.avif` : null;

  const origin = urlBase(request, config);
  return json(200, {
    success: true,
    key: `${prefix.key}${name}`,
    name,
    url: `${origin}${prefix.path}${encodeURIComponent(name)}`,
    size: main.bytes.byteLength,
    contentType: IMAGE_TYPES[main.format].contentType,
    optimized,
    optimizeError,
    avifKey: avifName ? `${prefix.key}${avifName}` : null,
    avifUrl: avifName ? `${origin}${prefix.path}${encodeURIComponent(avifName)}` : null,
    ...(width !== undefined ? { width, height } : {}),
    originalSize: file.size,
    backgroundRemoved,
    removeBgError,
  });
}

/* ------------------------------------------------------------------ servido */

/** Cabeceras de req. 4 para una imagen servida. */
function imageHeaders(contentType: string, obj: R2Object): Headers {
  const h = new Headers();
  h.set('Content-Type', contentType);
  h.set('Cache-Control', IMAGE_CACHE_CONTROL);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Content-Security-Policy', IMAGE_CSP);
  h.set('ETag', obj.httpEtag);
  h.set('Content-Length', String(obj.size));
  return h;
}

/**
 * Resuelve la key de R2 para un pathname público. Devuelve:
 * - `{ status: 400 }` si el percent-encoding está mal formado;
 * - `{ status: 404 }` si no está bajo el prefijo, no es un nombre seguro o no es una imagen;
 * - `{ keys }` con la key bajo el prefijo y, si corresponde, la key de la raiz como fallback.
 */
export function resolveImageKeys(
  pathname: string,
  config: CmsConfig,
): { status: 400 | 404 } | { keys: string[]; contentType: string } {
  const prefix = imagePrefix(config);
  if (!pathname.startsWith(prefix.path)) return { status: 404 };
  let name: string;
  try {
    name = decodeURIComponent(pathname.slice(prefix.path.length));
  } catch {
    return { status: 400 };
  }
  if (!isSafeRelativeName(name)) return { status: 404 };
  const contentType = contentTypeForKey(name);
  if (!contentType) return { status: 404 };
  const keys = [`${prefix.key}${name}`];
  // Fallback a la raiz: solo nombres planos (sin '/'), así nunca alcanza data/, private/ ni indexnow/.
  if (config.images?.rootFallback && !name.includes('/')) keys.push(name);
  return { keys, contentType };
}

/**
 * Req. 1 y 4: sirve solo keys bajo el prefijo de imágenes (o raiz con extensión de imagen si hay
 * fallback), nunca data/, private/, indexnow/. decodeURIComponent con try/catch => 400.
 * nosniff + CSP sandbox + Cache-Control immutable (seguro porque nunca se pisa una key). GET y HEAD.
 *
 * C2: si la key es válida pero el objeto no está en R2, devuelve `null` para que el router haga
 * fallthrough a ASSETS (solo con `images.assetsFallback` !== false y binding `env.ASSETS`; si no,
 * 404 JSON). Keys inválidas (traversal, encoding roto, no-imagen) nunca devuelven null.
 */
export async function serveImage(request: Request, env: CmsEnv, config: CmsConfig): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const res = fail(405, 'Método no permitido', 'method_not_allowed');
    res.headers.set('Allow', 'GET, HEAD');
    return res;
  }
  const resolved = resolveImageKeys(new URL(request.url).pathname, config);
  if ('status' in resolved) {
    return resolved.status === 400
      ? fail(400, 'Ruta de imagen mal formada', 'bad_request')
      : fail(404, 'Imagen no encontrada', 'not_found');
  }

  for (const key of resolved.keys) {
    if (request.method === 'HEAD') {
      const head = await env.BUCKET.head(key);
      if (head) return new Response(null, { status: 200, headers: imageHeaders(resolved.contentType, head) });
    } else {
      const obj = await env.BUCKET.get(key);
      if (obj) return new Response(obj.body, { status: 200, headers: imageHeaders(resolved.contentType, obj) });
    }
  }
  const assets = env.ASSETS as { fetch?: unknown } | undefined;
  if (config.images?.assetsFallback !== false && typeof assets?.fetch === 'function') return null;
  return fail(404, 'Imagen no encontrada', 'not_found');
}

/* ------------------------------------------------------------------ listado */

const UPLOADABLE_EXT = /\.(jpe?g|png|webp|avif|gif|svg)$/i;

async function listAll(bucket: R2Bucket, options: R2ListOptions): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ ...options, limit: 1000, ...(cursor ? { cursor } : {}) });
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

/**
 * Contrato: GET /api/admin/images lista solo bajo el prefijo de imágenes (y la raiz plana con
 * extensión de imagen si hay rootFallback); `url` codificada. Oculta el `.avif` que tiene un
 * `.webp` hermano (variante del Hero), como en los sitios existentes. Orden: más nuevas primero.
 */
export async function listImages(request: Request, env: CmsEnv, config: CmsConfig): Promise<Response> {
  const prefix = imagePrefix(config);
  const base = urlBase(request, config);
  try {
    const items: { key: string; name: string; obj: R2Object }[] = [];
    for (const obj of await listAll(env.BUCKET, { prefix: prefix.key })) {
      const name = obj.key.slice(prefix.key.length);
      if (isSafeRelativeName(name) && UPLOADABLE_EXT.test(name)) items.push({ key: obj.key, name, obj });
    }
    if (config.images?.rootFallback) {
      const seen = new Set(items.map((i) => i.name));
      // delimiter '/': solo objetos de la raiz, nunca data/, private/, indexnow/ ni otros prefijos.
      for (const obj of await listAll(env.BUCKET, { delimiter: '/' })) {
        if (obj.key.includes('/') || seen.has(obj.key)) continue;
        if (isSafeRelativeName(obj.key) && UPLOADABLE_EXT.test(obj.key)) items.push({ key: obj.key, name: obj.key, obj });
      }
    }
    const names = new Set(items.map((i) => i.name.toLowerCase()));
    const images = items
      .filter((i) => !(/\.avif$/i.test(i.name) && names.has(i.name.toLowerCase().replace(/\.avif$/, '.webp'))))
      .sort((a, b) => b.obj.uploaded.getTime() - a.obj.uploaded.getTime())
      .map((i) => ({
        key: i.key,
        name: i.name,
        url: `${base}${prefix.path}${encodeName(i.name)}`,
        size: i.obj.size,
        uploaded: i.obj.uploaded.toISOString(),
      }));
    return json(200, { success: true, images });
  } catch (err) {
    console.error('[images] listado falló:', err);
    return fail(500, 'No se pudo listar las imágenes', 'internal');
  }
}

/* ------------------------------------------------------------------ limpieza */

/**
 * Convierte una URL de imagen guardada en los datos (`/images/a.webp`, `https://<host>/images/a.webp`)
 * en su key de R2. Solo hosts propios (`site.url` / `canonicalHost`); null si no aplica.
 */
export function imageUrlToKey(value: string, config: CmsConfig): string | null {
  if (typeof value !== 'string' || !value) return null;
  let pathname: string;
  try {
    const siteUrl = new URL(config.site.url);
    const u = new URL(value, siteUrl);
    const own = new Set([siteUrl.host, config.site.canonicalHost].filter(Boolean));
    if (!own.has(u.host)) return null;
    pathname = u.pathname;
  } catch {
    return null;
  }
  const resolved = resolveImageKeys(pathname, config);
  return 'keys' in resolved ? resolved.keys[0]! : null;
}

/**
 * Limpieza por comparación exacta de keys (no substring sobre el JSON). Solo borra keys bajo el
 * prefijo de imágenes (y raiz plana con extensión de imagen si hay rootFallback) que no estén en
 * `referenced`. Para `x.webp` también considera la variante `x.avif`. Devuelve las keys borradas.
 */
export async function deleteUnreferencedImages(
  env: CmsEnv,
  config: CmsConfig,
  candidates: Iterable<string>,
  referenced: ReadonlySet<string>,
): Promise<string[]> {
  const prefix = imagePrefix(config);
  const deletable = (key: string): boolean => {
    if (referenced.has(key)) return false;
    if (key.startsWith(prefix.key)) {
      const name = key.slice(prefix.key.length);
      return isSafeRelativeName(name) && contentTypeForKey(name) !== null;
    }
    return Boolean(config.images?.rootFallback) && !key.includes('/') && isSafeRelativeName(key) && contentTypeForKey(key) !== null;
  };

  const toCheck = new Set<string>();
  for (const key of candidates) {
    if (typeof key !== 'string' || !deletable(key)) continue;
    toCheck.add(key);
    if (/\.webp$/i.test(key)) {
      const avif = key.replace(/\.webp$/i, '.avif');
      if (deletable(avif)) toCheck.add(avif);
    }
  }
  if (!toCheck.size) return [];

  const keys = [...toCheck];
  const heads = await Promise.all(keys.map((k) => env.BUCKET.head(k)));
  const existing = keys.filter((_, i) => heads[i]);
  if (existing.length) await env.BUCKET.delete(existing);
  return existing;
}
