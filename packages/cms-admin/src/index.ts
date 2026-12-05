import { parseConfig } from './config/index.ts';
import type { CmsConfig, TabConfig } from './config/index.ts';

export * from './config/index.ts';

/** Memoiza por referencia: `cmsStaticPaths` y `resolveTab` reciben el mismo JSON importado en cada llamada. */
const cache = new WeakMap<object, CmsConfig>();

/** Config normalizada (v2 con defaults) desde el JSON crudo; memoizada por referencia. */
export function loadConfig(config: unknown): CmsConfig {
  if (typeof config === 'object' && config !== null) {
    const hit = cache.get(config);
    if (hit) return hit;
    const parsed = parseConfig(config).config;
    cache.set(config, parsed);
    return parsed;
  }
  return parseConfig(config).config;
}

/**
 * `getStaticPaths` para `src/pages/admin/cms/[...tab].astro`: una página por pestaña
 * (la predeterminada va en `/admin/cms`). Acepta el JSON crudo (v1 o v2) o la config ya normalizada.
 * Solo con `export const prerender = true`: en SSR (`prerender = false`) Astro avisa "getStaticPaths() ignored", así que no se exporta.
 */
export function cmsStaticPaths(config: unknown): { params: { tab: string | undefined } }[] {
  const { tabs } = loadConfig(config);
  const defaultIndex = Math.max(0, tabs.findIndex((t) => t.default));
  return tabs.map((t, i) => ({ params: { tab: i === defaultIndex ? undefined : t.slug } }));
}

/** Pestaña normalizada para el parámetro `tab` de la ruta (`undefined` = la predeterminada). */
export function resolveTab(config: unknown, slug: string | undefined): TabConfig | null {
  const { tabs } = loadConfig(config);
  if (!slug) return tabs.find((t) => t.default) ?? tabs[0] ?? null;
  return tabs.find((t) => t.slug === slug) ?? null;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Subdominio del panel (`site.adminHost`): si la página del panel se pidió desde otro host, devuelve la
 * redirección 308 a `https://<adminHost><misma ruta>`; si no hace falta (sin `adminHost`, ya en ese host o en
 * localhost para probar), `null`. Uso en `[...tab].astro`: `const r = cmsHostRedirect(config, Astro.url); if (r) return r;`
 */
export function cmsHostRedirect(config: unknown, url: URL): Response | null {
  const host = loadConfig(config).site.adminHost;
  if (!host || url.hostname === host || LOCAL_HOSTS.has(url.hostname)) return null;
  return new Response(null, { status: 308, headers: { Location: `https://${host}${url.pathname}${url.search}` } });
}

// Shell del panel (servidor): tema desde el JSON y utilidades de navegación/título.
export { buildThemeCss, sanitizeColor, sanitizeFontFamily, sanitizeFontSrc, sanitizeGoogleHref, themeGoogleHref } from './client/theme.ts';
export { jsonForScript, plainTitle, tabHref, titleParts } from './client/api.ts';

// Extensiones del sitio: registro en el servidor (`defineExtensions`) y montaje en el cliente (`registerExtension`).
export { assertExtensions, defineExtensions, missingExtensions, registerExtension } from './extensions.ts';
export type { CmsExtensionCleanup, CmsExtensionContext, CmsExtensionMount, ExtensionComponent, ExtensionDefinition, ExtensionDefinitions } from './extensions.ts';
