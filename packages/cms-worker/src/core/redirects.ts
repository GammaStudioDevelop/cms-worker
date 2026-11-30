import type { CmsConfig } from '../config';

export interface RedirectOptions {
  /** `/sitemap.xml` -> `/sitemap-index.xml` (301). Default false. También: `config.redirects.sitemap`. */
  sitemapRedirect?: boolean;
}

function status(method: string): 301 | 308 {
  return method === 'GET' || method === 'HEAD' ? 301 : 308;
}

function redirect(target: URL, method: string): Response {
  return new Response(null, { status: status(method), headers: { location: target.href } });
}

/** Origen canonico: site.url, con host reemplazado por canonicalHost si existe. */
function canonicalBase(config: CmsConfig): URL {
  const base = new URL(config.site.url);
  if (config.site.canonicalHost) base.host = config.site.canonicalHost;
  return base;
}

function legacyTarget(legacy: Record<string, string>, pathname: string): string | null {
  const own = (k: string) => Object.prototype.hasOwnProperty.call(legacy, k);
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  for (const key of [pathname, trimmed, trimmed + '/']) if (own(key)) return legacy[key]!;
  // Prefijo por segmento SOLO si la clave termina en `/*`: '/productView/*' -> '/producto/*'.
  for (const key of Object.keys(legacy)) {
    if (!key.endsWith('/*')) continue;
    const prefix = key.slice(0, -2);
    if (prefix && pathname.startsWith(prefix + '/')) {
      let t = legacy[key]!;
      if (t.endsWith('/*')) t = t.slice(0, -2);
      else if (t.endsWith('/')) t = t.slice(0, -1);
      return t + pathname.slice(prefix.length);
    }
  }
  return null;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Req. 7: redirección canónica sin open redirect (destino con new URL(origin) + pathname asignado aparte),
 * 301 GET/HEAD y 308 resto, workers.dev con endsWith, tabla de legacy redirects y sitemap opcional.
 * Orden: canónica/workers.dev -> legacy -> sitemap. Devuelve null si no corresponde redirigir.
 */
export function resolveRedirect(
  request: Request,
  config: CmsConfig,
  options: RedirectOptions = {},
): Response | null {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  const canonical = config.site.canonicalHost;
  const mode = config.site.redirectHosts ?? 'www-and-workers-dev';
  const workersDev = config.site.workersDevRedirect ?? Boolean(canonical);
  const isLocal = LOCAL_HOSTS.has(url.hostname);
  const hostMismatch = canonical ? url.host !== canonical : false;
  const offHost =
    !isLocal && hostMismatch && (mode === 'all' || url.hostname === `www.${canonical!.split(':')[0]}`);
  const onWorkersDev = !isLocal && workersDev && url.hostname.endsWith('.workers.dev');

  if (offHost || onWorkersDev) {
    const dest = canonicalBase(config);
    dest.pathname = url.pathname;
    dest.search = url.search;
    return redirect(dest, method);
  }

  const legacy = config.redirects?.legacy;
  if (legacy) {
    const target = legacyTarget(legacy, url.pathname);
    if (target !== null) {
      // Destino relativo al propio origen: nunca sale del host.
      const dest = new URL(url.origin);
      const t = new URL(target, url.origin);
      if (t.origin === url.origin) {
        dest.pathname = t.pathname;
        dest.search = t.search || url.search;
        return redirect(dest, method);
      }
    }
  }

  const sitemap =
    options.sitemapRedirect ?? (config.redirects as { sitemap?: boolean } | undefined)?.sitemap ?? false;
  if (sitemap && url.pathname === '/sitemap.xml') {
    const dest = new URL(url.origin);
    dest.pathname = '/sitemap-index.xml';
    return redirect(dest, method);
  }

  return null;
}
