/**
 * Tema del panel: `theme` del JSON -> variables CSS `--color-cms-*` / `--font-cms-*` (diseño § 3.5, § 5).
 * Función pura (sirve en el servidor, en CmsLayout). Todo valor se valida y lo que no pasa se descarta:
 * solo colores CSS conocidos, nombres de fuente seguros y rutas/URLs de fuente permitidas.
 * Nada de lo que viene del JSON se interpola sin pasar por un patrón estricto.
 */
import { FONT_FAMILY_PATTERN, FUNC_COLOR_PATTERN, HEX_COLOR_PATTERN, THEME_TOKEN_PATTERN } from '../config/vocab.ts';

const FONT_SRC_SITE = /^\/[A-Za-z0-9._~/%-]+$/;
const FONT_SRC_GSTATIC = /^https:\/\/fonts\.gstatic\.com\/[A-Za-z0-9._~/%?&=+,:@-]+$/;
const GOOGLE_HREF = /^https:\/\/fonts\.googleapis\.com\/[A-Za-z0-9._~/%?&=+,:@;|@-]+$/;

/**
 * Alias para que los tokens que ya usan los componentes del panel respondan a las claves del tema:
 * `bg` también pisa `tertiary`; `accentStrong` también pisa `accent-dark`.
 */
const TOKEN_ALIASES: Record<string, string[]> = { bg: ['tertiary'], 'accent-strong': ['accent-dark'] };

/**
 * Modo oscuro por defecto (sigue `prefers-color-scheme`): solo los neutros, así el acento propio del sitio
 * se mantiene. `theme.dark` pisa lo que quiera; `theme.dark: false` lo apaga.
 */
export const DEFAULT_DARK_COLORS: Readonly<Record<string, string>> = Object.freeze({
  main: '#f9fafb',
  secondary: '#111827',
  tertiary: '#030712',
  surface: '#161f33',
  border: '#1f2937',
  muted: '#9ca3af',
});

/** `font-weight` de `@font-face`: "400" o un rango de fuente variable "200 800". */
const FONT_WEIGHT = /^[1-9]00(?: [1-9]00)?$/;
/** `theme.titleWeight`: un solo peso, "100" a "900". */
const TITLE_WEIGHT = /^[1-9]00$/;

/** Devuelve el color si es válido (hex o rgb/hsl/oklch/oklab/lab/lch), si no `null`. */
export function sanitizeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (v.length > 80) return null;
  return HEX_COLOR_PATTERN.test(v) || FUNC_COLOR_PATTERN.test(v) ? v : null;
}

/** Devuelve el nombre de fuente si es seguro, si no `null`. */
export function sanitizeFontFamily(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v.length > 0 && v.length <= 64 && FONT_FAMILY_PATTERN.test(v) ? v : null;
}

/** Ruta del sitio (`/fonts/x.woff2`) o `https://fonts.gstatic.com/...`; si no, `null`. */
export function sanitizeFontSrc(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (v.length > 300 || v.includes('..') || v.startsWith('//')) return null;
  return FONT_SRC_SITE.test(v) || FONT_SRC_GSTATIC.test(v) ? v : null;
}

/** `theme.googleHref`: solo https://fonts.googleapis.com/...; si no, `null`. */
export function sanitizeGoogleHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v.length <= 500 && GOOGLE_HREF.test(v) ? v : null;
}

/** `accentStrong` -> `accent-strong`. `null` si el nombre no es seguro. */
export function tokenName(key: string): string | null {
  if (!THEME_TOKEN_PATTERN.test(key) || key.length > 32) return null;
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).toLowerCase();
}

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

function colorDeclarations(...groups: unknown[]): string[] {
  const out: string[] = [];
  for (const group of groups) {
    if (!isDict(group)) continue;
    for (const [key, raw] of Object.entries(group)) {
      const name = tokenName(key);
      const color = sanitizeColor(raw);
      if (!name || !color) continue;
      for (const n of [name, ...(TOKEN_ALIASES[name] ?? [])]) out.push(`--color-cms-${n}:${color};`);
    }
  }
  return out;
}

const GENERIC_FALLBACK = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';

function fontCss(fonts: unknown): { vars: string[]; faces: string[] } {
  const vars: string[] = [];
  const faces: string[] = [];
  if (!isDict(fonts)) return { vars, faces };
  for (const [key, raw] of Object.entries(fonts)) {
    const name = tokenName(key);
    if (!name || !isDict(raw)) continue;
    const family = sanitizeFontFamily(raw.family);
    if (!family) continue;
    vars.push(`--font-cms-${name}:"${family}",${GENERIC_FALLBACK};`);
    const src = sanitizeFontSrc(raw.src);
    const weight = typeof raw.weight === 'string' && FONT_WEIGHT.test(raw.weight.trim()) ? raw.weight.trim() : null;
    if (src) faces.push(`@font-face{font-family:"${family}";src:url("${src}") format("woff2");${weight ? `font-weight:${weight};` : ''}font-display:swap;}`);
  }
  return { vars, faces };
}

/** CSS completo del tema (sin etiquetas). Incluye el modo oscuro por defecto salvo `theme.dark: false`. */
export function buildThemeCss(theme: unknown): string {
  const t: Dict = isDict(theme) ? theme : {};
  const { vars: fontVars, faces } = fontCss(t.fonts);
  const light = [...colorDeclarations(t.colors, t.text), ...fontVars];
  // Peso de los títulos (`font-cms-heading`); sin `titleWeight` heredan el peso, como antes.
  if (typeof t.titleWeight === 'string' && TITLE_WEIGHT.test(t.titleWeight.trim())) light.push(`--font-weight-cms-heading:${t.titleWeight.trim()};`);
  const parts: string[] = [...faces];
  if (light.length) parts.push(`:root{${light.join('')}}`);
  if (t.dark !== false) {
    const custom = isDict(t.dark) ? t.dark : {};
    const dark = colorDeclarations(DEFAULT_DARK_COLORS, custom.colors, custom.text);
    // Ante claves repetidas gana la última declaración (lo del sitio pisa al default).
    if (dark.length) parts.push(`@media (prefers-color-scheme:dark){:root{color-scheme:dark;${dark.join('')}}}`);
  }
  return parts.join('\n');
}

/** `<link>` de Google Fonts permitido (o `null`). */
export function themeGoogleHref(theme: unknown): string | null {
  return isDict(theme) ? sanitizeGoogleHref(theme.googleHref) : null;
}
