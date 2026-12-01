import { jsonError } from './headers';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function mediaType(request: Request): string {
  return (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
}

/** Hay body: Content-Length > 0, o sin Content-Length pero con stream (chunked). */
function hasBody(request: Request): boolean {
  const len = request.headers.get('content-length');
  if (len !== null) return Number(len) > 0;
  return request.body !== null;
}

/**
 * Req. 2: en POST/PUT/PATCH/DELETE de /api/admin/* exige Origin === url.origin (sin Origin => 403)
 * y Content-Type adecuado (application/json en endpoints JSON; multipart/form-data en upload => 415).
 * `'json-or-multipart'`: si la request trae body, debe ser application/json o multipart/form-data
 * (sin body no se exige: DELETE, POST vacío). `'none'`: solo Origin.
 * Devuelve null si pasa, o la Response de error JSON.
 */
export function checkCsrf(
  request: Request,
  options: { expect: 'json' | 'multipart' | 'json-or-multipart' | 'none' },
): Response | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return null;

  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin) {
    return jsonError(403, 'Origen no permitido', 'forbidden_origin');
  }

  if (options.expect === 'json' && mediaType(request) !== 'application/json') {
    return jsonError(415, 'Content-Type debe ser application/json', 'unsupported_media_type');
  }
  if (options.expect === 'multipart' && mediaType(request) !== 'multipart/form-data') {
    return jsonError(415, 'Content-Type debe ser multipart/form-data', 'unsupported_media_type');
  }
  if (options.expect === 'json-or-multipart' && hasBody(request)) {
    const type = mediaType(request);
    if (type !== 'application/json' && type !== 'multipart/form-data') {
      return jsonError(415, 'Content-Type debe ser application/json o multipart/form-data', 'unsupported_media_type');
    }
  }
  return null;
}
