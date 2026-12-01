/**
 * Imágenes en R2: subida (req. 3), servido (req. 1 y 4), listado para el panel y limpieza.
 * Bases: workers existentes (magic bytes, no pisar keys, tamaño máximo, /media/),
 * sitios existentes (removeBg con Cloudflare Images).
 *
 * Decisiones:
 * - El formato sale de los magic bytes; la extensión y el Content-Type los elige el servidor.
 *   Al servir, el Content-Type sale de la extensión de la key (nunca de la metadata guardada).
 * - Nunca se pisa una key: si existe, se agrega un sufijo `-<base36>` (y se devuelve el nombre final).
 *   El put es condicional (`onlyIf: etagDoesNotMatch '*'`) para cubrir carreras entre dos subidas.
 *   Excepción opt-in (v0.3.0): `images.overwrite` reemplaza la key si el nombre pedido es canónico y
 *   su extensión coincide con el formato real (ver `overwriteDecision`).
 * - `images.uploadFormats` (v0.3.0): allowlist de formatos detectados; fuera de ella => 415.
 * - `images.variants` (v0.3.0): el listado oculta las variantes y marca `missingVariants`.
 * - Desde v0.2.0 el servidor no recodifica: los paneles optimizan en el navegador (WebP, y AVIF
 *   para el Hero) y suben el resultado. Se guarda el archivo validado tal cual (`optimized: false`);
 *   los campos `optimize` y `avif` del multipart se aceptan por compatibilidad y se ignoran.
 * - `url` (listado y upload) absoluta con el origin del request, como los Workers de A/B, salvo
 *   `images.absoluteUrls: false` (relativa, como la variante C). La key va codificada.
 */
import type { CmsConfig, CmsEnv, CmsImageFormat } from '../config';

export type ImageFormat = CmsImageFormat;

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
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** Con `images.overwrite` una key puede cambiar de contenido: caché corta + revalidación por ETag. */
export const IMAGE_CACHE_CONTROL_MUTABLE = 'public, max-age=300, must-revalidate';

/** Cache-Control con el que se sirven (y se guardan) las imágenes según la config. */
export function imageCacheControl(config: CmsConfig): string {
  return config.images?.overwrite === true ? IMAGE_CACHE_CONTROL_MUTABLE : IMAGE_CACHE_CONTROL;
}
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

/* ------------------------------------------------------------------ overwrite (opt-in) */

/** Extensiones que el nombre pedido puede traer para cada formato real. */
const NAME_EXTS: Record<ImageFormat, readonly string[]> = {
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  webp: ['webp'],
  avif: ['avif'],
};

/**
 * Regla de `images.overwrite` para un nombre pedido y el formato real (magic bytes):
 * - `'invalid'`: el nombre trae `/`, `\`, caracteres de control o `..` => 400 (no se sanea a otra key).
 * - `'replace'`: el nombre es canónico (`[a-zA-Z0-9_-]{1,80}`, sin cambios al sanearlo) y no trae
 *   extensión o trae la del formato real (jpg/jpeg para JPEG) => se escribe `<base>.<ext>`
 *   reemplazando lo que haya (`<ext>` = la pedida si es jpg/jpeg y el formato es JPEG; si no, la
 *   del formato real; ver `replaceExtension`). Con `images.variants`, además no debe existir otro
 *   original con el mismo nombre base y otra extensión (si existe => sufijo, ver `handleUpload`).
 * - `'keep'`: cualquier otro caso (extensión de otro formato, nombre que el saneo altera, sin nombre)
 *   => comportamiento sin overwrite (sufijo si existe). Así nunca se pisa un archivo que el cliente no
 *   nombró exactamente, ni uno de otro formato (la key siempre lleva la extensión real).
 */
export function overwriteDecision(rawName: string, format: ImageFormat): 'invalid' | 'replace' | 'keep' {
  const name = String(rawName ?? '');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\/]/.test(name) || name.includes('..')) return 'invalid';
  if (!name) return 'keep';
  const m = /^(.*)\.([a-z0-9]{2,5})$/i.exec(name);
  const stem = m ? m[1]! : name;
  if (m && !NAME_EXTS[format].includes(m[2]!.toLowerCase())) return 'keep';
  return stem.length > 0 && sanitizeBaseName(name) === stem ? 'replace' : 'keep';
}

/** Extensión de la key a reemplazar: respeta `foo.jpeg` legado (JPEG); si no, la del formato real. */
export function replaceExtension(rawName: string, format: ImageFormat): string {
  const m = /\.([a-z0-9]{2,5})$/i.exec(String(rawName ?? ''));
  const asked = m?.[1]?.toLowerCase();
  return asked && NAME_EXTS[format].includes(asked) ? asked : IMAGE_TYPES[format].ext;
}

/**
 * Escribe la key reemplazando lo que haya. Toda la validación ya pasó; el put de R2 reemplaza de forma
 * atómica (nunca se borra antes), así que si algo falla el objeto anterior queda intacto.
 * Devuelve true si había un objeto (primero intenta crear; si ya existe, lo reemplaza).
 */
async function putReplacing(bucket: R2Bucket, key: string, obj: PendingObject): Promise<boolean> {
  if (await putIfAbsent(bucket, key, obj)) return false;
  await bucket.put(key, obj.bytes, {
    httpMetadata: { contentType: IMAGE_TYPES[obj.format].contentType, cacheControl: obj.cacheControl },
  });
  return true;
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
  /** Reloj para los sufijos (tests). */
  now?: () => number;
}

interface PendingObject {
  bytes: ArrayBuffer;
  format: ImageFormat;
  /** Cache-Control guardado en la metadata de R2 (informativo: al servir manda `imageCacheControl`). */
  cacheControl: string;
}

/** Put que solo crea (falla si la key ya existe). Devuelve false si otra escritura ganó. */
async function putIfAbsent(bucket: R2Bucket, key: string, obj: PendingObject): Promise<boolean> {
  const res = await bucket.put(key, obj.bytes, {
    httpMetadata: { contentType: IMAGE_TYPES[obj.format].contentType, cacheControl: obj.cacheControl },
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
  /** Keys extra que, si existen, ocupan el nombre base (originales de otro formato con variants). */
  occupiedBy: (candidate: string) => string[] = () => [],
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
    const existing = await Promise.all([...keys, ...occupiedBy(candidate)].map((k) => bucket.head(k)));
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

/**
 * Quita el fondo con Cloudflare Images. La salida es siempre WebP: conserva la transparencia y,
 * como el servidor ya no recodifica, queda lista para servir (PNG con alfa pesaría varias veces más).
 */
async function removeBackground(env: CmsEnv, bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const images = env.IMAGES as ImagesBindingLike | undefined;
  if (!images || typeof images.input !== 'function') throw new Error('Binding IMAGES no configurado');
  const result = await images
    .input(new Blob([bytes]).stream())
    .transform({ segment: 'foreground' })
    .output({ format: 'image/webp' });
  return new Response(result.image()).arrayBuffer();
}

/**
 * Req. 3: POST upload multipart (`file`, `filename`, `removeBg`; `optimize` y `avif` se aceptan y se
 * ignoran). Extensión y Content-Type elegidos por el servidor, tamaño máximo (413), 415 si no es
 * imagen, nunca pisa una key existente, devuelve `url` y `name` finales. Guarda el archivo tal cual.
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
  const allowed = config.images?.uploadFormats;
  const notAllowed = () =>
    fail(415, `Formato no permitido. Formatos aceptados: ${allowed!.map((f) => IMAGE_TYPES[f].ext.toUpperCase()).join(', ')}.`, 'format_not_allowed');
  if (allowed && !allowed.includes(format)) return notAllowed();

  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' ? v : '';
  };
  const wantsRemoveBg = field('removeBg') === '1' && config.images?.removeBackground === true;

  const rawName = field('filename') || field('name') || (file instanceof File ? file.name : '');
  const overwrite = config.images?.overwrite === true;
  if (overwrite && overwriteDecision(rawName, format) === 'invalid') {
    return fail(400, 'Nombre de archivo inválido', 'invalid_filename');
  }
  const base = sanitizeBaseName(rawName) || `foto-${now().toString(36)}`;

  // Quitar el fondo (opcional por config). La salida se vuelve a validar por magic bytes.
  let backgroundRemoved = false;
  let removeBgError: string | null = null;
  if (wantsRemoveBg) {
    try {
      const out = await removeBackground(env, bytes);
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

  // La salida de removeBg (WebP) también tiene que estar en la allowlist.
  if (allowed && !allowed.includes(format)) return notAllowed();

  // Sin recodificación en el servidor (v0.2.0): un solo objeto, el archivo validado.
  const objects: PendingObject[] = [{ bytes, format, cacheControl: imageCacheControl(config) }];

  // Overwrite: se decide con el formato final (removeBg puede cambiarlo a WebP).
  const replace = overwrite && overwriteDecision(rawName, format) === 'replace';
  let ext = replace ? replaceExtension(rawName, format) : IMAGE_TYPES[format].ext;

  // Con variants, las variantes se nombran por el nombre base: un original de otro formato con el
  // mismo base (foo.jpg y foo.png) compartiría -w600/-w1200. Si el archivo es un original (su
  // extensión es de origen), cualquier original existente con ese base ocupa el nombre.
  const rule = variantRule(config);
  const guardsBase = rule !== null && rule.sources.includes(ext);
  const originalsOf = (candidate: string) => (guardsBase ? rule!.originalKeys(candidate, prefix.key, config) : []);

  let finalBase: string;
  let replaced = false;
  try {
    let doReplace = replace;
    if (doReplace) {
      const target = `${prefix.key}${base}.${ext}`;
      const others = originalsOf(base).filter((k) => k !== target);
      if (others.length && (await Promise.all(others.map((k) => env.BUCKET.head(k)))).some(Boolean)) doReplace = false;
      else {
        // base no tiene '/', '.' ni '..' (sanitizeBaseName): la key queda bajo el prefijo de imágenes.
        replaced = await putReplacing(env.BUCKET, target, objects[0]!);
        finalBase = base;
      }
    }
    if (!doReplace) {
      ext = IMAGE_TYPES[format].ext;
      finalBase = await storeWithoutOverwrite(env.BUCKET, prefix.key, base, objects, now, originalsOf);
    }
  } catch (err) {
    console.error('[images] no se pudo guardar la imagen:', err);
    return fail(500, 'No se pudo guardar la imagen', 'internal');
  }

  const main = objects[0]!;
  const name = `${finalBase!}.${ext}`;

  const origin = urlBase(request, config);
  return json(200, {
    success: true,
    key: `${prefix.key}${name}`,
    name,
    url: `${origin}${prefix.path}${encodeURIComponent(name)}`,
    size: main.bytes.byteLength,
    contentType: IMAGE_TYPES[main.format].contentType,
    // Forma del JSON de v0.1 (rama "se guardó el original") para no romper los paneles.
    optimized: false,
    optimizeError: null,
    avifKey: null,
    avifUrl: null,
    originalSize: file.size,
    backgroundRemoved,
    removeBgError,
    // Solo con images.overwrite: la forma de v0.2.x no cambia si la opción está apagada.
    ...(overwrite ? { replaced } : {}),
  });
}

/* ------------------------------------------------------------------ servido */

/** Cabeceras de req. 4 para una imagen servida. */
function imageHeaders(contentType: string, obj: R2Object, cacheControl: string): Headers {
  const h = new Headers();
  h.set('Content-Type', contentType);
  h.set('Cache-Control', cacheControl);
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
 * nosniff + CSP sandbox. GET y HEAD. Cache-Control: `immutable` 1 año por defecto (seguro porque
 * nunca se pisa una key); con `images.overwrite` una key puede cambiar, así que se sirve con
 * `public, max-age=300, must-revalidate` y se responde 304 si `If-None-Match` coincide con el ETag.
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

  const cacheControl = imageCacheControl(config);
  const inm = config.images?.overwrite === true ? request.headers.get('if-none-match') : null;
  for (const key of resolved.keys) {
    if (request.method === 'HEAD' || inm) {
      const head = await env.BUCKET.head(key);
      if (!head) continue;
      const headers = imageHeaders(resolved.contentType, head, cacheControl);
      if (inm && etagMatches(inm, head.httpEtag)) {
        headers.delete('Content-Length');
        return new Response(null, { status: 304, headers });
      }
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
    }
    const obj = await env.BUCKET.get(key);
    if (obj) return new Response(obj.body, { status: 200, headers: imageHeaders(resolved.contentType, obj, cacheControl) });
  }
  const assets = env.ASSETS as { fetch?: unknown } | undefined;
  if (config.images?.assetsFallback !== false && typeof assets?.fetch === 'function') return null;
  return fail(404, 'Imagen no encontrada', 'not_found');
}

/** `If-None-Match` (lista, `*`, ETags débiles) contra el ETag del objeto (comparación débil). */
function etagMatches(header: string, etag: string): boolean {
  const strip = (t: string) => t.trim().replace(/^W\//, '');
  const want = strip(etag);
  return header.split(',').some((t) => t.trim() === '*' || strip(t) === want);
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

interface VariantRule {
  /** Extensiones de origen (minúsculas). */
  sources: string[];
  /** true si el nombre es una variante (se oculta del listado). Sin distinguir mayúsculas. */
  isVariant(name: string): boolean;
  /** Nombres (relativos al prefijo) de las variantes esperadas de un original; [] si no lleva. */
  expected(name: string): string[];
  /** Nombre base (sin extensión de origen) de un original; null si no es un original con variantes. */
  stemOf(name: string): string | null;
  /** Keys posibles de originales con ese base: bajo el prefijo y, con rootFallback, en la raíz. */
  originalKeys(stem: string, keyPrefix: string, config: CmsConfig): string[];
}

/** Regla de `images.variants`; null si la opción no está. */
export function variantRule(config: CmsConfig): VariantRule | null {
  const v = config.images?.variants;
  if (!v) return null;
  const ext = (v.extension ?? 'webp').toLowerCase();
  const sources = (v.sourceExtensions ?? ['webp', 'jpg', 'jpeg', 'png']).map((e) => e.toLowerCase());
  const variantEnds = v.suffixes.map((s) => `${s}.${ext}`.toLowerCase());
  const isVariant = (name: string) => {
    const lower = name.toLowerCase();
    return variantEnds.some((end) => lower.endsWith(end) && lower.length > end.length);
  };
  const stemOf = (name: string): string | null => {
    const e = extOf(name);
    if (!sources.includes(e) || isVariant(name)) return null;
    return name.slice(0, -(e.length + 1));
  };
  return {
    sources,
    isVariant,
    stemOf,
    expected(name) {
      const stem = stemOf(name);
      // Relativas al prefijo: las variantes van siempre ahí (también las de originales legados de la raíz).
      return stem === null ? [] : v.suffixes.map((s) => `${stem}${s}.${ext}`);
    },
    originalKeys(stem, keyPrefix, cfg) {
      const keys = sources.map((e) => `${keyPrefix}${stem}.${e}`);
      if (cfg.images?.rootFallback && !stem.includes('/')) keys.push(...sources.map((e) => `${stem}.${e}`));
      return keys;
    },
  };
}

/**
 * Contrato: GET /api/admin/images lista solo bajo el prefijo de imágenes (y la raiz plana con
 * extensión de imagen si hay rootFallback); `url` codificada. Oculta el `.avif` que tiene un
 * `.webp` hermano (variante del Hero), como en los sitios existentes. Orden: más nuevas primero.
 * Con `images.variants`: oculta las variantes y agrega `missingVariants` a cada original que debe
 * tenerlas (true si falta alguna bajo el prefijo).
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
    const rule = variantRule(config);
    // Variantes presentes: solo las que están bajo el prefijo (ahí las sube el panel).
    // Mismo criterio que isVariant: sin distinguir mayúsculas.
    const present = new Set(rule ? items.filter((i) => i.key.startsWith(prefix.key) && rule.isVariant(i.name)).map((i) => i.name.toLowerCase()) : []);
    const images = items
      .filter((i) => !(/\.avif$/i.test(i.name) && names.has(i.name.toLowerCase().replace(/\.avif$/, '.webp'))))
      .filter((i) => !rule?.isVariant(i.name))
      .sort((a, b) => b.obj.uploaded.getTime() - a.obj.uploaded.getTime())
      .map((i) => {
        const item: { key: string; name: string; url: string; size: number; uploaded: string; missingVariants?: boolean } = {
          key: i.key,
          name: i.name,
          url: `${base}${prefix.path}${encodeName(i.name)}`,
          size: i.obj.size,
          uploaded: i.obj.uploaded.toISOString(),
        };
        const expected = rule?.expected(i.name) ?? [];
        if (expected.length) item.missingVariants = expected.some((n) => !present.has(n.toLowerCase()));
        return item;
      });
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
 * `referenced`. Para `x.webp` también considera la variante `x.avif`. Con
 * `images.variants.deleteWithOriginal` (opt-in) también borra las variantes del original, salvo que
 * otro original con el mismo nombre base (cualquier extensión de origen, en el prefijo o en la raíz)
 * siga referenciado o siga en R2 después de esta limpieza. Ante la duda no se borra.
 * Devuelve las keys borradas.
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

  const rule = config.images?.variants?.deleteWithOriginal === true ? variantRule(config) : null;
  const toCheck = new Set<string>();
  /** variante -> nombre base del original que la trajo. */
  const variantStem = new Map<string, string>();
  for (const key of candidates) {
    if (typeof key !== 'string' || !deletable(key)) continue;
    toCheck.add(key);
    if (/\.webp$/i.test(key)) {
      const avif = key.replace(/\.webp$/i, '.avif');
      if (deletable(avif)) toCheck.add(avif);
    }
    if (rule) {
      const name = key.startsWith(prefix.key) ? key.slice(prefix.key.length) : key;
      const stem = rule.stemOf(name);
      if (stem === null) continue;
      for (const v of rule.expected(name)) {
        const vk = prefix.key + v;
        if (deletable(vk) && !toCheck.has(vk)) variantStem.set(vk, stem);
      }
    }
  }
  if (!toCheck.size && !variantStem.size) return [];

  const keys = [...toCheck];
  const heads = await Promise.all(keys.map((k) => env.BUCKET.head(k)));
  const existing = keys.filter((_, i) => heads[i]);
  const deleting = new Set(existing);

  // Variantes: solo si ningún otro original con el mismo base sobrevive (referenciado o en R2).
  if (rule && variantStem.size) {
    const survives = new Map<string, Promise<boolean>>();
    const stemSurvives = (stem: string) => {
      let p = survives.get(stem);
      if (!p) {
        const others = rule.originalKeys(stem, prefix.key, config).filter((k) => !deleting.has(k));
        p = others.some((k) => referenced.has(k))
          ? Promise.resolve(true)
          : Promise.all(others.map((k) => env.BUCKET.head(k))).then((hs) => hs.some(Boolean));
        survives.set(stem, p);
      }
      return p;
    };
    for (const [vk, stem] of variantStem) {
      if (deleting.has(vk) || (await stemSurvives(stem))) continue;
      if (await env.BUCKET.head(vk)) {
        existing.push(vk);
        deleting.add(vk);
      }
    }
  }
  if (existing.length) await env.BUCKET.delete(existing);
  return existing;
}
