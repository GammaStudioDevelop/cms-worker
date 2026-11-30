const CORS_HEADERS = [
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-max-age',
];

function clone(response: Response): Response {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

/** Req. 9 + contrato: no-store en admin, sin ACAO en /api/admin/*. */
export function withAdminHeaders(response: Response): Response {
  const res = clone(response);
  for (const h of CORS_HEADERS) res.headers.delete(h);
  res.headers.set('cache-control', 'no-store');
  return res;
}

/** OPTIONS en /api/admin/*: 405 JSON sin ACAO. */
export function adminOptionsResponse(): Response {
  const res = jsonError(405, 'Método no permitido', 'method_not_allowed');
  res.headers.set('allow', 'GET, POST');
  return withAdminHeaders(res);
}

/**
 * Req. 9: ACAO en /api/public/* solo si el Origin de la request esta en `publicCors.allowOrigins`
 * (nunca `*`, nunca credenciales). Sin publicCors no agrega nada.
 */
export function withPublicCors(
  request: Request,
  response: Response,
  publicCors?: { allowOrigins: string[] },
): Response {
  const origin = request.headers.get('origin');
  if (!publicCors || !origin || !publicCors.allowOrigins.includes(origin)) return response;
  const res = clone(response);
  res.headers.set('access-control-allow-origin', origin);
  res.headers.append('vary', 'Origin');
  return res;
}

/** Req. 4: nosniff + CSP `default-src 'none'; sandbox` al servir imágenes. */
export function withImageHeaders(response: Response, contentType: string): Response {
  const res = clone(response);
  res.headers.set('content-type', contentType);
  res.headers.set('x-content-type-options', 'nosniff');
  res.headers.set('content-security-policy', "default-src 'none'; sandbox");
  return res;
}

/** Respuesta JSON uniforme `{ success:false, error, code? }` (contrato: errores siempre JSON). */
export function jsonError(status: number, error: string, code?: string): Response {
  const body: { success: false; error: string; code?: string } = { success: false, error };
  if (code) body.code = code;
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** Respuesta JSON OK `{ success:true, ...body }`. */
export function jsonOk(body: Record<string, unknown> = {}, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify({ success: true, ...body }), { ...init, status: init.status ?? 200, headers });
}
