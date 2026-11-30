import type { CmsConfig, CmsEnv } from '../config';

/** Endpoint fijo de IndexNow: no configurable (sin SSRF). */
const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
const STATE_KEY = 'indexnow/submitted.json';
const MAX_URLS = 10000;
const MAX_CHILD_SITEMAPS = 50;
const KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

type UrlMap = Record<string, string>;
type AssetsBinding = { fetch(request: Request): Promise<Response> };

function validKey(env: CmsEnv): string | null {
  const key = env.INDEXNOW_KEY;
  return typeof key === 'string' && KEY_RE.test(key) ? key : null;
}

/** Sirve `/<INDEXNOW_KEY>.txt` con la clave en texto plano. Null si no corresponde. */
export async function serveIndexNowKey(request: Request, env: CmsEnv, config: CmsConfig): Promise<Response | null> {
  if (!config.modules?.indexnow) return null;
  const key = validKey(env);
  if (!key) return null;
  if (new URL(request.url).pathname !== `/${key}.txt`) return null;
  return new Response(request.method === 'HEAD' ? null : key, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/** Base del sitio: site.url, con el host canónico si está definido. Sin barra final. */
function siteBase(config: CmsConfig): URL {
  const u = new URL(config.site.url);
  if (config.site.canonicalHost) u.host = config.site.canonicalHost;
  return new URL(u.origin);
}

function sitemapPathOf(config: CmsConfig): string {
  const m = config.modules?.indexnow;
  const p = typeof m === 'object' && m ? m.sitemapPath : undefined;
  return typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') ? p : '/sitemap-index.xml';
}

/** Lee `{loc: lastmod}` de los sitemaps desplegados vía ASSETS (solo paths; nunca hosts externos). */
async function readDeployedSitemapUrls(assets: AssetsBinding, base: URL, indexPath: string): Promise<UrlMap | null> {
  const readAsset = async (path: string): Promise<string | null> => {
    const res = await assets.fetch(new Request(new URL(path, base)));
    return res.ok ? res.text() : null;
  };
  const index = await readAsset(indexPath);
  if (!index) return null;

  const childPaths: string[] = [];
  for (const m of index.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    try {
      childPaths.push(new URL(m[1]!.trim()).pathname);
    } catch {
      /* loc invalido: se ignora */
    }
  }
  const urls: UrlMap = {};
  for (const path of childPaths.slice(0, MAX_CHILD_SITEMAPS)) {
    const xml = await readAsset(path);
    if (!xml) continue;
    for (const [, entry] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = entry!.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
      if (loc) urls[loc] = entry!.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim() ?? '';
    }
  }
  return urls;
}

/**
 * Cron: avisa a IndexNow las URLs nuevas, modificadas (lastmod distinto, que viene de updatedAt
 * via el build) o eliminadas respecto del ultimo envio exitoso. Si IndexNow falla no avanza el estado.
 */
export async function runIndexNow(env: CmsEnv, config: CmsConfig): Promise<void> {
  const key = validKey(env);
  const assets = env.ASSETS as AssetsBinding | undefined;
  if (!config.modules?.indexnow || !key || !env.BUCKET || !assets || typeof assets.fetch !== 'function') return;

  const base = siteBase(config);
  const current = await readDeployedSitemapUrls(assets, base, sitemapPathOf(config));
  if (!current || Object.keys(current).length === 0) return;

  let previous: UrlMap = {};
  const stateObj = await env.BUCKET.get(STATE_KEY);
  if (stateObj) {
    try {
      const parsed = (await stateObj.json()) as { urls?: UrlMap } | null;
      if (parsed && typeof parsed.urls === 'object' && parsed.urls) previous = parsed.urls;
    } catch {
      console.warn('[IndexNow] estado ilegible; se trata como primera corrida');
    }
  }

  const changed = Object.keys(current).filter((loc) => previous[loc] !== current[loc]);
  const removed = Object.keys(previous).filter((loc) => !(loc in current));
  const urlList = [...changed, ...removed].slice(0, MAX_URLS);
  if (urlList.length === 0) return;

  let res: Response;
  try {
    res = await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: base.hostname, key, keyLocation: `${base.origin}/${key}.txt`, urlList }),
    });
  } catch {
    console.warn('[IndexNow] error de red; se reintenta en la proxima corrida');
    return;
  }
  if (!res.ok) {
    console.warn(`[IndexNow] Error HTTP ${res.status}; estado sin avanzar`);
    return;
  }

  await env.BUCKET.put(STATE_KEY, JSON.stringify({ submittedAt: new Date().toISOString(), urls: current }, null, 2), {
    httpMetadata: { contentType: 'application/json' },
  });
  console.log(`[IndexNow] ${urlList.length} URL(s) enviadas (HTTP ${res.status})`);
}
