/**
 * `validateConfig`: valida un `gammacms.config.json` v2 y devuelve cada problema con la ruta de la clave
 * (`tabs[2].fields[0].type`). Sin dependencias. Acepta alias de tipos de campo y tolera defaults ausentes,
 * así que sirve igual sobre el JSON escrito a mano que sobre la salida de `normalizeConfig`.
 */
import type { ConfigIssue } from './types.ts';
import { isNum, isObj, isStr, joinPath } from './util.ts';
import type { Obj } from './util.ts';
import { hasIcon, ICON_NAMES } from '../icons.ts';
import {
  BADGE_KEYS,
  BADGE_POSITIONS,
  BADGE_TONES,
  CAPABILITY_KEYS,
  CARD_KEYS,
  DISCOUNT_KEYS,
  CONFIG_VERSION,
  DUPLICATE_KEYS,
  EXTEND_KEYS,
  EXTEND_VIA,
  FIELD_KEYS,
  FIELD_TYPES,
  FIELD_TYPE_ALIASES,
  FIELD_TYPE_INPUTS,
  FILTERS_KEYS,
  FONT_FAMILY_PATTERN,
  FONT_KEYS,
  FROM_DEFAULT_KEYS,
  FUNC_COLOR_PATTERN,
  HEX_COLOR_PATTERN,
  ID_STRATEGIES,
  IMAGES_KEYS,
  IMAGE_FORMATS,
  IMAGE_URL_MODES,
  LIFETIMES,
  ON_DELETE,
  OPTIMIZE_KEYS,
  POSITIONS,
  REMOVE_BG_MODES,
  ROOT_KEYS,
  SECTION_KEYS,
  SECTION_TYPES,
  SHOW_WHEN_KEYS,
  SITE_ID_PATTERN,
  SITE_KEYS,
  SLUG_PATTERN,
  STORAGE_MODES,
  SUBTITLE_FORMATS,
  TAB_COMMON_KEYS,
  TAB_KEYS_BY_TYPE,
  TAB_TYPES,
  TEMPORAL_KEYS,
  TEMPORAL_STATES,
  THEME_DARK_KEYS,
  THEME_KEYS,
  THEME_TOKEN_PATTERN,
  VIEW_FILTER_KEYS,
} from './vocab.ts';

export interface ValidateResult {
  /** `true` si no hay errores (los avisos no invalidan). */
  valid: boolean;
  errors: ConfigIssue[];
  warnings: ConfigIssue[];
  /** Errores y avisos en el orden en que se encontraron. */
  issues: ConfigIssue[];
}

const OPTIONS_SOURCE_PATTERN = /^(?:data\.[^.\s]+(?:\.[^.\s]+)*|collection\.[^.\s]+\.[^.\s]+|tree:[^.\s]+)$/;
const DOTTED_NAME_PATTERN = /^[^.\s]+(?:\.[^.\s]+)*$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateConfig(input: unknown): ValidateResult {
  const issues: ConfigIssue[] = [];
  const err = (path: string, message: string): void => void issues.push({ path, message, severity: 'error' });
  const warn = (path: string, message: string): void => void issues.push({ path, message, severity: 'warning' });

  const q = (v: unknown) => JSON.stringify(v);
  const list = (values: readonly string[]) => values.map((v) => `"${v}"`).join(', ');

  function unknownKeys(obj: Obj, allowed: readonly string[], path: string) {
    for (const key of Object.keys(obj)) {
      if (allowed.includes(key)) continue;
      const hint = suggest(key, allowed);
      warn(joinPath(path, key), `Clave desconocida${hint ? ` (¿"${hint}"?)` : ''}: se ignora.`);
    }
  }

  function str(obj: Obj, key: string, path: string, opts: { required?: boolean; pattern?: RegExp; patternHint?: string } = {}): string | undefined {
    const v = obj[key];
    const p = joinPath(path, key);
    if (v === undefined) {
      if (opts.required) err(p, 'Es obligatoria.');
      return undefined;
    }
    if (!isStr(v) || v.trim() === '') {
      err(p, `Debe ser un texto no vacío (es ${describe(v)}).`);
      return undefined;
    }
    if (opts.pattern && !opts.pattern.test(v)) {
      err(p, `Valor inválido ${q(v)}${opts.patternHint ? `: ${opts.patternHint}` : ''}.`);
      return undefined;
    }
    return v;
  }

  function bool(obj: Obj, key: string, path: string) {
    if (obj[key] !== undefined && typeof obj[key] !== 'boolean') err(joinPath(path, key), `Debe ser true o false (es ${describe(obj[key])}).`);
  }

  function num(obj: Obj, key: string, path: string, opts: { min?: number; max?: number; integer?: boolean } = {}): number | undefined {
    const v = obj[key];
    if (v === undefined) return undefined;
    const p = joinPath(path, key);
    if (!isNum(v)) return void err(p, `Debe ser un número (es ${describe(v)}).`);
    if (opts.integer && !Number.isInteger(v)) return void err(p, `Debe ser un entero (es ${v}).`);
    if (opts.min !== undefined && v < opts.min) return void err(p, `Debe ser ≥ ${opts.min} (es ${v}).`);
    if (opts.max !== undefined && v > opts.max) return void err(p, `Debe ser ≤ ${opts.max} (es ${v}).`);
    return v;
  }

  function oneOf(obj: Obj, key: string, path: string, values: readonly string[]): string | undefined {
    const v = obj[key];
    if (v === undefined) return undefined;
    if (!values.includes(v as string)) return void err(joinPath(path, key), `Valor inválido ${q(v)}. Válidos: ${list(values)}.`);
    return v as string;
  }

  /** Lista de formatos de imagen: no vacía, sin repetidos, solo "webp" / "avif". */
  function formatList(obj: Obj, key: string, path: string): string[] | undefined {
    const v = obj[key];
    if (v === undefined) return undefined;
    const p = joinPath(path, key);
    if (!Array.isArray(v)) return void err(p, `Debe ser una lista con ${list(IMAGE_FORMATS)} (es ${describe(v)}).`);
    if (v.length === 0) return void err(p, 'No puede estar vacía: poné al menos "webp" o "avif".');
    let ok = true;
    v.forEach((item, i) => {
      if (!IMAGE_FORMATS.includes(item as (typeof IMAGE_FORMATS)[number])) {
        ok = false;
        err(joinPath(p, i), `Formato inválido ${q(item)}. Válidos: ${list(IMAGE_FORMATS)}.`);
      } else if (v.indexOf(item) !== i) {
        ok = false;
        err(joinPath(p, i), `Formato repetido ${q(item)}.`);
      }
    });
    return ok ? (v as string[]) : undefined;
  }

  /** Aviso si un campo de imagen va a pedir WebP + AVIF pero no tiene dónde guardar el AVIF. */
  function warnAvifWithoutName(f: Obj, p: string, type: string) {
    if (isStr(f.avifName) && f.avifName !== '' && type === 'image') return;
    const rawGlobal = isObj(cfg.images) ? cfg.images.optimizeImages : undefined;
    const g: Obj = isObj(rawGlobal) ? rawGlobal : {};
    const o: Obj = isObj(f.optimizeImages) ? f.optimizeImages : {};
    const enabled = typeof f.optimizeImages === 'boolean' ? f.optimizeImages : typeof o.enabled === 'boolean' ? o.enabled : typeof rawGlobal === 'boolean' ? rawGlobal : typeof g.enabled === 'boolean' ? g.enabled : false;
    if (!enabled) return;
    const hero = f.preset === 'hero';
    const key = hero ? 'heroFormats' : 'formats';
    const eff = o[key] ?? g[key] ?? (hero ? ['webp', 'avif'] : ['webp']);
    if (!Array.isArray(eff) || !eff.includes('webp') || !eff.includes('avif')) return;
    const where = o[key] !== undefined ? `\`optimizeImages.${key}\` del campo` : g[key] !== undefined ? `\`images.optimizeImages.${key}\`` : `el valor por defecto de \`${key}\``;
    warn(
      joinPath(p, type === 'image' ? 'avifName' : 'optimizeImages'),
      type === 'image'
        ? `Este campo pide WebP y AVIF (${where}) pero no tiene \`avifName\`: solo se guarda el WebP y el AVIF no se genera. Agregá \`avifName\` o dejá solo "webp" en ${key}.`
        : `\`image_list\` no guarda versión AVIF (${where} incluye "avif"): solo se guarda el WebP y el AVIF no se genera. Usá \`optimizeImages: { ${key}: ["webp"] }\` en este campo para silenciar el aviso.`,
    );
  }

  function strArray(obj: Obj, key: string, path: string, opts: { nonEmpty?: boolean } = {}): string[] | undefined {
    const v = obj[key];
    if (v === undefined) return undefined;
    const p = joinPath(path, key);
    if (!Array.isArray(v)) return void err(p, `Debe ser una lista de textos (es ${describe(v)}).`);
    if (opts.nonEmpty && v.length === 0) err(p, 'No puede estar vacía.');
    v.forEach((item, i) => {
      if (!isStr(item) || item === '') err(joinPath(p, i), `Debe ser un texto no vacío (es ${describe(item)}).`);
    });
    return v.filter(isStr);
  }

  function strRecord(obj: Obj, key: string, path: string) {
    const v = obj[key];
    if (v === undefined) return;
    const p = joinPath(path, key);
    if (!isObj(v)) return err(p, `Debe ser un objeto de textos (es ${describe(v)}).`);
    for (const [k, val] of Object.entries(v)) if (!isStr(val)) err(joinPath(p, k), `Debe ser un texto (es ${describe(val)}).`);
  }

  function object(obj: Obj, key: string, path: string): Obj | undefined {
    const v = obj[key];
    if (v === undefined) return undefined;
    if (!isObj(v)) return void err(joinPath(path, key), `Debe ser un objeto (es ${describe(v)}).`);
    return v;
  }

  // ---------------------------------------------------------------------------
  if (!isObj(input)) {
    err('', `La config debe ser un objeto JSON (es ${describe(input)}).`);
    return finish();
  }
  const cfg: Obj = input;
  unknownKeys(cfg, ROOT_KEYS, '');

  if (cfg.version !== CONFIG_VERSION) {
    err('version', `Debe ser ${CONFIG_VERSION} (es ${describe(cfg.version)}). Para leer una config v1 pasala por normalizeConfig o por bin/migrate-config.`);
  }
  if (cfg.$schema !== undefined && !isStr(cfg.$schema)) err('$schema', 'Debe ser un texto.');

  validateSite(cfg);
  validateTheme(cfg);
  validateImages(cfg);
  validateCapabilities(cfg);
  validateTabs(cfg);
  return finish();

  // ---------------------------------------------------------------------------
  function finish(): ValidateResult {
    const errors = issues.filter((i) => i.severity === 'error');
    return { valid: errors.length === 0, errors, warnings: issues.filter((i) => i.severity === 'warning'), issues };
  }

  function validateSite(root: Obj) {
    if (root.site === undefined) return err('site', 'Es obligatoria (necesita al menos `site.id`).');
    if (!isObj(root.site)) return err('site', `Debe ser un objeto (es ${describe(root.site)}).`);
    const site = root.site;
    unknownKeys(site, SITE_KEYS, 'site');
    str(site, 'id', 'site', { required: true, pattern: SITE_ID_PATTERN, patternHint: 'solo minúsculas, números, "-" y "_" (es el prefijo de localStorage `cms:<id>:` y no debe cambiar)' });
    for (const k of ['name', 'adminTitle', 'imagePrefix']) str(site, k, 'site');
    const adminHost = str(site, 'adminHost', 'site', {
      pattern: /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
      patternHint: 'solo el nombre del host en minúsculas, sin "https://", ruta ni puerto (p. ej. "admin.ejemplo.com")',
    });
    if (adminHost && typeof site.homeUrl === 'string' && site.homeUrl.startsWith('/')) {
      warn('site.homeUrl', 'Con `adminHost` el panel vive en otro subdominio: "volver al sitio" con una ruta relativa queda en el subdominio del panel. Usá la URL completa del sitio (https://...).');
    }
    str(site, 'homeUrl', 'site', { pattern: /^(\/(?!\/)|https?:\/\/)/, patternHint: 'debe empezar con "/" (no "//") o "https://"' });
    str(site, 'locale', 'site', { pattern: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, patternHint: 'etiqueta BCP 47, p. ej. "es-AR"' });
    str(site, 'currency', 'site', { pattern: /^[A-Z]{3}$/, patternHint: 'código ISO 4217, p. ej. "ARS"' });
    const tz = str(site, 'timeZone', 'site');
    if (tz) {
      try {
        new Intl.DateTimeFormat('es', { timeZone: tz });
      } catch {
        err('site.timeZone', `Zona horaria desconocida ${q(tz)} (formato IANA, p. ej. "America/Argentina/Buenos_Aires").`);
      }
    }
    str(site, 'apiBase', 'site', { pattern: /^\/(?!\/)/, patternHint: 'debe empezar con "/" (no "//")' });
    str(site, 'basePath', 'site', { pattern: /^\/(?:[^/\s]+(?:\/[^/\s]+)*)?$/, patternHint: 'ruta absoluta sin "/" final, p. ej. "/admin/cms"' });
    oneOf(site, 'imageUrls', 'site', IMAGE_URL_MODES);
    strRecord(site, 'labels', 'site');
    bool(site, 'unsavedWarning', 'site');
    bool(site, 'poweredBy', 'site');
    strArray(site, 'legacyDraftKeys', 'site');
  }

  function color(value: unknown, path: string) {
    if (!isStr(value)) return err(path, `Debe ser un color en texto (es ${describe(value)}).`);
    if (!HEX_COLOR_PATTERN.test(value) && !FUNC_COLOR_PATTERN.test(value)) {
      err(path, `Color inválido ${q(value)}: use #hex, rgb(), hsl() u oklch().`);
    }
  }

  function colorMap(obj: Obj, key: string, path: string) {
    const m = object(obj, key, path);
    if (!m) return;
    for (const [k, v] of Object.entries(m)) {
      const p = joinPath(joinPath(path, key), k);
      if (!THEME_TOKEN_PATTERN.test(k)) err(p, 'Nombre de color inválido (letras, números y "-"; empieza con letra).');
      color(v, p);
    }
  }

  function validateTheme(root: Obj) {
    const theme = object(root, 'theme', '');
    if (!theme) return;
    unknownKeys(theme, THEME_KEYS, 'theme');
    colorMap(theme, 'colors', 'theme');
    colorMap(theme, 'text', 'theme');
    const fonts = object(theme, 'fonts', 'theme');
    if (fonts) {
      for (const [k, f] of Object.entries(fonts)) {
        const p = joinPath('theme.fonts', k);
        if (!THEME_TOKEN_PATTERN.test(k)) err(p, 'Nombre de tipografía inválido (letras, números y "-"; empieza con letra).');
        if (!isObj(f)) {
          err(p, `Debe ser un objeto { family, src? } (es ${describe(f)}).`);
          continue;
        }
        unknownKeys(f, FONT_KEYS, p);
        str(f, 'family', p, { required: true, pattern: FONT_FAMILY_PATTERN, patternHint: 'solo letras, números, espacios, ".", "_", "\'" y "-"' });
        const src = str(f, 'src', p);
        if (src && src.includes('..')) err(joinPath(p, 'src'), 'La ruta no puede contener "..".');
        else if (src && !/^\/[A-Za-z0-9._~/%-]+$/.test(src) && !/^https:\/\/fonts\.gstatic\.com\/[^\s"'()<>]+$/.test(src)) {
          err(joinPath(p, 'src'), `Fuente no permitida ${q(src)}: use una ruta del sitio ("/fonts/x.woff2") o https://fonts.gstatic.com/...`);
        }
        str(f, 'weight', p, { pattern: /^[1-9]00(?: [1-9]00)?$/, patternHint: 'un peso ("400") o un rango de fuente variable ("200 800")' });
      }
    }
    str(theme, 'titleWeight', 'theme', { pattern: /^[1-9]00$/, patternHint: 'un peso de "100" a "900" ("700" = negrita)' });
    const href = str(theme, 'googleHref', 'theme');
    if (href && !/^https:\/\/fonts\.googleapis\.com\/[^\s"'<>]+$/.test(href)) {
      err('theme.googleHref', `Solo se acepta https://fonts.googleapis.com/... (es ${q(href)}).`);
    }
    const dark = theme.dark === false ? null : object(theme, 'dark', 'theme');
    if (dark) {
      unknownKeys(dark, THEME_DARK_KEYS, 'theme.dark');
      colorMap(dark, 'colors', 'theme.dark');
      colorMap(dark, 'text', 'theme.dark');
    }
  }

  function validateImages(root: Obj) {
    const images = object(root, 'images', '');
    if (!images) return;
    unknownKeys(images, IMAGES_KEYS, 'images');
    const opt = images.optimizeImages;
    if (opt !== undefined && typeof opt !== 'boolean') {
      if (!isObj(opt)) err('images.optimizeImages', `Debe ser true/false o un objeto (es ${describe(opt)}).`);
      else {
        const p = 'images.optimizeImages';
        unknownKeys(opt, OPTIMIZE_KEYS, p);
        bool(opt, 'enabled', p);
        num(opt, 'maxSize', p, { min: 100, max: 8000, integer: true });
        num(opt, 'heroMaxSize', p, { min: 100, max: 8000, integer: true });
        num(opt, 'webpQuality', p, { min: 1, max: 100 });
        num(opt, 'avifQuality', p, { min: 1, max: 100 });
        formatList(opt, 'formats', p);
        formatList(opt, 'heroFormats', p);
      }
    }
    const variants = strArray(images, 'variants', 'images');
    variants?.forEach((v, i) => {
      if (!/^-?[A-Za-z0-9_-]+$/.test(v)) err(`images.variants[${i}]`, `Sufijo inválido ${q(v)} (p. ej. "-w600").`);
    });
    removeBg(images, 'images');
  }

  function removeBg(obj: Obj, path: string) {
    const v = obj.removeBackground;
    if (v === undefined || v === false) return;
    // `true` = "server" (Cloudflare Images en el Worker del sitio). "browser" es experimental: baja el modelo de un CDN externo.
    if (v === true || v === 'server') return;
    if (v === 'browser') {
      warn(joinPath(path, 'removeBackground'), '"browser" es experimental: descarga el modelo de quitado de fondo desde un CDN externo en cada navegador. Preferí `true` (servidor).');
      return;
    }
    if (!REMOVE_BG_MODES.includes(v)) err(joinPath(path, 'removeBackground'), `Valor inválido ${q(v)}. Válidos: true, false, ${list(REMOVE_BG_MODES)}.`);
  }

  function validateCapabilities(root: Obj) {
    const caps = object(root, 'capabilities', '');
    if (!caps) return;
    unknownKeys(caps, CAPABILITY_KEYS, 'capabilities');
    oneOf(caps, 'storage', 'capabilities', STORAGE_MODES);
    const item = caps.itemEndpoint;
    if (item !== undefined && item !== false) {
      if (!isStr(item) || !item.startsWith('/')) err('capabilities.itemEndpoint', `Debe ser false o una ruta con "{id}", p. ej. "/products/{id}" (es ${describe(item)}).`);
      else if (!item.includes('{id}')) warn('capabilities.itemEndpoint', 'La ruta no contiene "{id}".');
    }
    const te = caps.temporalEndpoints;
    if (te !== undefined && te !== false) {
      if (!isObj(te)) err('capabilities.temporalEndpoints', `Debe ser false o { list, extend } (es ${describe(te)}).`);
      else {
        unknownKeys(te, ['list', 'extend'], 'capabilities.temporalEndpoints');
        str(te, 'list', 'capabilities.temporalEndpoints', { required: true, pattern: /^\//, patternHint: 'debe empezar con "/"' });
        str(te, 'extend', 'capabilities.temporalEndpoints', { required: true, pattern: /^\//, patternHint: 'debe empezar con "/"' });
      }
    }
  }

  // --- pestañas -----------------------------------------------------------------

  function validateTabs(root: Obj) {
    if (root.tabs === undefined) return err('tabs', 'Es obligatoria.');
    if (!Array.isArray(root.tabs)) return err('tabs', `Debe ser una lista (es ${describe(root.tabs)}).`);
    if (root.tabs.length === 0) return err('tabs', 'Necesita al menos una pestaña.');

    const tabs = root.tabs;
    const bySlug = new Map<string, Obj>();
    let defaults = 0;

    tabs.forEach((tab, i) => {
      const p = joinPath('tabs', i);
      if (!isObj(tab)) return err(p, `Debe ser un objeto (es ${describe(tab)}).`);
      const slug = str(tab, 'slug', p, { required: true, pattern: SLUG_PATTERN, patternHint: 'letras, números, "-" y "_" (es parte de la URL)' });
      if (slug) {
        if (bySlug.has(slug)) err(joinPath(p, 'slug'), `Slug repetido ${q(slug)}.`);
        else bySlug.set(slug, tab);
      }
      if (tab.default === true) defaults++;
    });
    if (defaults > 1) err('tabs', 'Solo una pestaña puede tener `default: true`.');

    const collectionKeys = new Map<string, number>();
    tabs.forEach((tab, i) => {
      if (!isObj(tab)) return;
      const p = joinPath('tabs', i);
      validateTab(tab, p, bySlug);
      if (tab.type === 'collection') {
        const key = isStr(tab.collection) ? tab.collection : isStr(tab.listKey) ? tab.listKey : 'products';
        const name = isStr(tab.collection) ? tab.collection : 'products';
        if (isObj(root.capabilities) && root.capabilities.storage === 'd1' && isStr(tab.listKey) && tab.listKey !== name) {
          err(joinPath(p, 'listKey'), `Con \`capabilities.storage: "d1"\` la lista va en la misma clave que la colección: sacá \`listKey\` o usá ${q(name)}.`);
        }
        if (collectionKeys.has(key)) warn(joinPath(p, 'collection'), `Dos pestañas \`collection\` editan la misma colección ${q(key)} (tabs[${collectionKeys.get(key)}]); usá una pestaña \`view\` para una vista filtrada.`);
        else collectionKeys.set(key, i);
      }
    });
  }

  function validateTab(tab: Obj, p: string, bySlug: Map<string, Obj>) {
    str(tab, 'title', p, { required: true });
    for (const k of ['description', 'icon', 'group']) str(tab, k, p);
    if (isStr(tab.icon) && !hasIcon(tab.icon)) warn(joinPath(p, 'icon'), `Ícono desconocido ${q(tab.icon)}: no se muestra ningún ícono. Válidos: ${list(ICON_NAMES)}.`);
    bool(tab, 'default', p);
    oneOf(tab, 'lifetime', p, LIFETIMES);

    const type = tab.type;
    if (type === undefined) return err(joinPath(p, 'type'), `Es obligatorio. Válidos: ${list(TAB_TYPES)}.`);
    if (!(TAB_TYPES as readonly string[]).includes(type)) {
      return err(joinPath(p, 'type'), `Tipo de pestaña desconocido ${q(type)}. Válidos: ${list(TAB_TYPES)}.`);
    }
    const t = type as (typeof TAB_TYPES)[number];
    unknownKeys(tab, [...TAB_COMMON_KEYS, ...TAB_KEYS_BY_TYPE[t]], p);
    if (tab.lifetime === 'temporal' && t !== 'collection') err(joinPath(p, 'lifetime'), '"temporal" solo se admite en pestañas `collection`.');

    switch (t) {
      case 'collection':
        return validateCollection(tab, p);
      case 'single':
        return validateSingle(tab, p);
      case 'object_list':
        return validateObjectList(tab, p, bySlug);
      case 'category_tree':
        return validateCategoryTree(tab, p, bySlug);
      case 'view':
        return validateView(tab, p, bySlug);
      case 'extension':
        str(tab, 'extension', p, { required: true, pattern: /^[A-Za-z][A-Za-z0-9_-]*$/, patternHint: 'nombre registrado con defineExtensions (letras, números, "-" y "_")' });
        object(tab, 'options', p);
        bool(tab, 'usesSave', p);
        bool(tab, 'searchable', p);
        validateExtensionCount(tab, p);
        return;
    }
  }

  /** `count`: { endpoint, path? }. El endpoint es una ruta de `site.apiBase`: con "/", sin "//", sin esquema ni "..". */
  function validateExtensionCount(tab: Obj, p: string) {
    if (tab.count === undefined) return;
    const cp = joinPath(p, 'count');
    if (!isObj(tab.count)) return err(cp, `Debe ser { endpoint, path? } (es ${describe(tab.count)}).`);
    unknownKeys(tab.count, ['endpoint', 'path'], cp);
    const endpoint = str(tab.count, 'endpoint', cp, { required: true });
    if (endpoint && (!/^\/(?!\/)[^\s\\]*$/.test(endpoint) || endpoint.includes('://') || endpoint.split(/[/?#]/).includes('..'))) {
      err(joinPath(cp, 'endpoint'), `Valor inválido ${q(endpoint)}: debe ser una ruta de la API que empiece con "/" (sin "//", sin "https://" y sin "..").`);
    }
    str(tab.count, 'path', cp, { pattern: DOTTED_NAME_PATTERN, patternHint: 'ruta con puntos dentro de la respuesta ("trash", "stats.total")' });
  }

  function validateCollection(tab: Obj, p: string) {
    str(tab, 'collection', p, { pattern: /^[A-Za-z0-9_-]+$/, patternHint: 'clave de la colección en el backend' });
    str(tab, 'listKey', p);
    oneOf(tab, 'idStrategy', p, ID_STRATEGIES);
    str(tab, 'entryLabel', p);
    str(tab, 'searchPlaceholder', p);
    strArray(tab, 'searchFields', p, { nonEmpty: true });
    oneOf(tab, 'newEntryPosition', p, POSITIONS);

    const fieldNames = validateFields(tab, p);
    const card = object(tab, 'card', p);
    if (card) validateCard(card, joinPath(p, 'card'), fieldNames);

    const filters = object(tab, 'filters', p);
    if (filters) {
      unknownKeys(filters, FILTERS_KEYS, joinPath(p, 'filters'));
      bool(filters, 'category', joinPath(p, 'filters'));
      bool(filters, 'featured', joinPath(p, 'filters'));
      bool(filters, 'sort', joinPath(p, 'filters'));
    }
    if (tab.filter !== undefined) validateFilter(tab.filter, joinPath(p, 'filter'), false);

    const dup = object(tab, 'duplicate', p);
    if (dup) {
      const dp = joinPath(p, 'duplicate');
      unknownKeys(dup, DUPLICATE_KEYS, dp);
      if (dup.suffix !== undefined && !isStr(dup.suffix)) err(joinPath(dp, 'suffix'), 'Debe ser un texto.');
      strRecord(dup, 'reset', dp);
      strArray(dup, 'omitFields', dp);
    }

    const temporal = object(tab, 'temporal', p);
    if (temporal) validateTemporal(temporal, joinPath(p, 'temporal'), fieldNames);
    else if (tab.lifetime === 'temporal' && fieldNames.size > 0) {
      for (const k of ['publishedAt', 'expiresAt']) if (!fieldNames.has(k)) warn(p, `\`lifetime: "temporal"\` usa por defecto el campo "${k}", que no existe en \`fields\`.`);
    }
    if (temporal && tab.lifetime !== 'temporal') warn(joinPath(p, 'lifetime'), 'Hay un bloque `temporal` pero `lifetime` no es "temporal": no se aplica.');
    if (temporal && isObj(temporal.extend) && temporal.extend.via === 'endpoint') {
      const te = isObj(cfg.capabilities) ? cfg.capabilities.temporalEndpoints : undefined;
      if (!isObj(te)) err(joinPath(p, 'temporal.extend.via'), '"endpoint" requiere `capabilities.temporalEndpoints`.');
    }
  }

  function validateTemporal(t: Obj, p: string, fieldNames: Set<string>) {
    unknownKeys(t, TEMPORAL_KEYS, p);
    for (const k of ['startField', 'endField']) {
      const name = str(t, k, p);
      if (name && fieldNames.size > 0 && !fieldNames.has(name)) warn(joinPath(p, k), `No existe un campo "${name}" en \`fields\`.`);
    }
    for (const k of ['durationMonths', 'warningDays']) {
      const o = object(t, k, p);
      if (!o) continue;
      const kp = joinPath(p, k);
      unknownKeys(o, FROM_DEFAULT_KEYS, kp);
      str(o, 'from', kp, { pattern: /^data\.[^.\s]+(?:\.[^.\s]+)*$/, patternHint: 'ruta "data.<clave>"' });
      num(o, 'default', kp, { min: 1, integer: true });
    }
    num(t, 'minDays', p, { min: 0, integer: true });
    const ext = object(t, 'extend', p);
    if (ext) {
      const ep = joinPath(p, 'extend');
      unknownKeys(ext, EXTEND_KEYS, ep);
      if (ext.options !== undefined) {
        if (!Array.isArray(ext.options) || ext.options.length === 0) err(joinPath(ep, 'options'), 'Debe ser una lista no vacía de meses.');
        else
          ext.options.forEach((m, i) => {
            if (!isNum(m) || !Number.isInteger(m) || m < 1) err(joinPath(joinPath(ep, 'options'), i), `Debe ser un entero ≥ 1 (es ${describe(m)}).`);
          });
      }
      num(ext, 'max', ep, { min: 1, integer: true });
      oneOf(ext, 'via', ep, EXTEND_VIA);
    }
  }

  function validateCard(card: Obj, p: string, fieldNames: Set<string>) {
    unknownKeys(card, CARD_KEYS, p);
    str(card, 'title', p, { required: true });
    oneOf(card, 'subtitleFormat', p, SUBTITLE_FORMATS);
    str(card, 'emptySubtitle', p);
    for (const k of ['title', 'subtitle', 'image', 'chips', 'footer']) {
      const name = k === 'title' ? (isStr(card[k]) ? card[k] : undefined) : str(card, k, p);
      if (name && fieldNames.size > 0 && !fieldNames.has(name)) warn(joinPath(p, k), `No existe un campo "${name}" en \`fields\`.`);
    }
    if (card.subtitleFormat !== undefined && card.subtitle === undefined) warn(joinPath(p, 'subtitleFormat'), 'Sin `subtitle` no tiene efecto.');
    if (card.badges !== undefined) {
      if (!Array.isArray(card.badges)) err(joinPath(p, 'badges'), `Debe ser una lista (es ${describe(card.badges)}).`);
      else
        card.badges.forEach((b, i) => {
          const bp = joinPath(joinPath(p, 'badges'), i);
          if (!isObj(b)) return err(bp, `Debe ser un objeto (es ${describe(b)}).`);
          unknownKeys(b, BADGE_KEYS, bp);
          str(b, 'field', bp, { required: true });
          oneOf(b, 'tone', bp, BADGE_TONES);
          oneOf(b, 'position', bp, BADGE_POSITIONS);
          strRecord(b, 'map', bp);
          str(b, 'label', bp);
          if (b.map === undefined && b.label === undefined) err(bp, 'Necesita `label` (con `equals`) o `map` (valor -> texto).');
        });
    }
    strRecord(card, 'flags', p);
    strArray(card, 'dates', p);
    if (card.discount !== undefined) {
      const dp = joinPath(p, 'discount');
      const rules = Array.isArray(card.discount) ? card.discount : [card.discount];
      if (Array.isArray(card.discount) && rules.length === 0) err(dp, 'No puede estar vacía.');
      rules.forEach((rule, i) => {
        const rp = Array.isArray(card.discount) ? joinPath(dp, i) : dp;
        if (!isObj(rule)) return err(rp, `Debe ser un objeto { field, map?, basePrice? } (es ${describe(rule)}).`);
        unknownKeys(rule, DISCOUNT_KEYS, rp);
        str(rule, 'field', rp, { required: true });
        str(rule, 'basePrice', rp);
        if (rule.basePrice === undefined && card.subtitle === undefined) warn(rp, 'Sin `basePrice` ni `card.subtitle` no hay precio base: el descuento no se muestra.');
        if (rule.map === undefined) return;
        if (!isObj(rule.map)) return err(joinPath(rp, 'map'), `Debe ser un objeto valor -> porcentaje (es ${describe(rule.map)}).`);
        for (const [key, v] of Object.entries(rule.map)) {
          const mp = joinPath(joinPath(rp, 'map'), key);
          if (isNum(v)) {
            if (!(v > 0 && v < 100)) err(mp, `El porcentaje debe ser mayor que 0 y menor que 100 (es ${v}).`);
          } else if (!isStr(v) || !/^data\.[^.\s]+(\.[^.\s]+)*$/.test(v)) {
            err(mp, `Debe ser un número (0 a 100) o una ruta "data.<ruta>" (es ${describe(v)}).`);
          }
        }
      });
    }
  }

  function validateFilter(f: unknown, p: string, allowTemporal: boolean) {
    if (!isObj(f)) return err(p, `Debe ser un objeto (es ${describe(f)}).`);
    unknownKeys(f, VIEW_FILTER_KEYS, p);
    if ('temporal' in f) {
      if (!allowTemporal) err(joinPath(p, 'temporal'), 'Solo se admite en pestañas `view`.');
      if (!TEMPORAL_STATES.includes(f.temporal)) err(joinPath(p, 'temporal'), `Valor inválido ${q(f.temporal)}. Válidos: ${list(TEMPORAL_STATES)}.`);
      if ('field' in f || 'equals' in f || 'in' in f) err(p, '`temporal` no se combina con `field`/`equals`/`in`.');
      return;
    }
    str(f, 'field', p, { required: true });
    const hasEq = 'equals' in f;
    const hasIn = 'in' in f;
    if (hasEq === hasIn) err(p, hasEq ? 'Usá `equals` o `in`, no ambos.' : 'Necesita `equals` o `in` (o `temporal` en una vista).');
    if (hasIn && !Array.isArray(f.in)) err(joinPath(p, 'in'), 'Debe ser una lista.');
  }

  function validateSingle(tab: Obj, p: string) {
    str(tab, 'rootKey', p, { pattern: DOTTED_NAME_PATTERN, patternHint: 'ruta con puntos dentro de `data`, p. ej. "website" o "kitchen.shifts"' });
    if (tab.sections !== undefined) {
      if (!Array.isArray(tab.sections)) err(joinPath(p, 'sections'), `Debe ser una lista (es ${describe(tab.sections)}).`);
      else {
        if (Array.isArray(tab.fields) && tab.fields.length > 0) warn(joinPath(p, 'fields'), 'Con `sections` se ignoran los `fields` de la pestaña.');
        tab.sections.forEach((s, i) => validateSection(s, joinPath(joinPath(p, 'sections'), i)));
      }
    }
    validateFields(tab, p);
  }

  function validateSection(s: unknown, p: string) {
    if (!isObj(s)) return err(p, `Debe ser un objeto (es ${describe(s)}).`);
    unknownKeys(s, SECTION_KEYS, p);
    str(s, 'title', p, { required: true });
    str(s, 'description', p);
    const type = oneOf(s, 'type', p, SECTION_TYPES);
    if (s.type === undefined) err(joinPath(p, 'type'), `Es obligatorio. Válidos: ${list(SECTION_TYPES)}.`);
    str(s, 'rootKey', p, { required: type === 'object_list', pattern: DOTTED_NAME_PATTERN, patternHint: 'ruta con puntos dentro de `data`' });
    for (const k of ['itemLabel', 'displayField', 'secondaryTemplate', 'imageField', 'badgeField']) str(s, k, p);
    oneOf(s, 'newEntryPosition', p, POSITIONS);
    validateFields(s, p);
  }

  function validateObjectList(tab: Obj, p: string, bySlug: Map<string, Obj>) {
    str(tab, 'rootKey', p, { required: true, pattern: DOTTED_NAME_PATTERN, patternHint: 'ruta con puntos dentro de `data`, p. ej. "reviews"' });
    for (const k of ['itemLabel', 'secondaryTemplate']) str(tab, k, p);
    oneOf(tab, 'newEntryPosition', p, POSITIONS);
    oneOf(tab, 'onDelete', p, ON_DELETE);
    const names = validateFields(tab, p);
    for (const k of ['displayField', 'imageField', 'badgeField']) {
      const name = str(tab, k, p);
      if (name && names.size > 0 && !names.has(name)) warn(joinPath(p, k), `No existe un campo "${name}" en \`fields\`.`);
    }
    if (isStr(tab.secondaryTemplate) && names.size > 0) {
      for (const m of tab.secondaryTemplate.matchAll(/\{([^}]+)\}/g)) {
        if (!names.has(m[1]!)) warn(joinPath(p, 'secondaryTemplate'), `La plantilla usa {${m[1]}} pero no existe ese campo.`);
      }
    }
    refs(tab, 'referencedBy', p, bySlug);
  }

  function refs(tab: Obj, key: string, p: string, bySlug: Map<string, Obj>) {
    const v = tab[key];
    if (v === undefined) return;
    const kp = joinPath(p, key);
    if (!Array.isArray(v)) return err(kp, `Debe ser una lista de { tab, field } (es ${describe(v)}).`);
    v.forEach((r, i) => {
      const rp = joinPath(kp, i);
      if (!isObj(r)) return err(rp, `Debe ser { tab, field, separator? } (es ${describe(r)}).`);
      unknownKeys(r, ['tab', 'field', 'separator'], rp);
      const slug = str(r, 'tab', rp, { required: true });
      str(r, 'field', rp, { required: true });
      str(r, 'separator', rp);
      if (slug) {
        const target = bySlug.get(slug);
        if (!target) err(joinPath(rp, 'tab'), `No existe una pestaña con slug ${q(slug)}.`);
        else if (target.type !== 'collection' && target.type !== 'object_list') err(joinPath(rp, 'tab'), `La pestaña ${q(slug)} es de tipo ${q(target.type)}; debe ser \`collection\` u \`object_list\`.`);
      }
    });
  }

  function validateCategoryTree(tab: Obj, p: string, bySlug: Map<string, Obj>) {
    str(tab, 'treeKey', p, { pattern: DOTTED_NAME_PATTERN });
    str(tab, 'filtersKey', p, { pattern: DOTTED_NAME_PATTERN });
    oneOf(tab, 'onDelete', p, ON_DELETE);
    refs(tab, 'cascade', p, bySlug);
  }

  function validateView(tab: Obj, p: string, bySlug: Map<string, Obj>) {
    const of = str(tab, 'of', p, { required: true });
    let target: Obj | undefined;
    if (of) {
      target = bySlug.get(of);
      if (!target) err(joinPath(p, 'of'), `No existe una pestaña con slug ${q(of)}.`);
      else if (target.type !== 'collection') err(joinPath(p, 'of'), `La pestaña ${q(of)} es de tipo ${q(target.type)}; una vista solo puede apuntar a una \`collection\`.`);
    }
    if (tab.filter === undefined) err(joinPath(p, 'filter'), 'Es obligatorio en una vista: { field, equals | in } o { temporal }.');
    else {
      validateFilter(tab.filter, joinPath(p, 'filter'), true);
      if (isObj(tab.filter) && 'temporal' in tab.filter && target && target.lifetime !== 'temporal') {
        err(joinPath(p, 'filter.temporal'), `La pestaña ${q(of)} no tiene \`lifetime: "temporal"\`.`);
      }
    }
    if (tab.quickActions !== undefined) {
      const qp = joinPath(p, 'quickActions');
      if (!Array.isArray(tab.quickActions)) err(qp, `Debe ser una lista (es ${describe(tab.quickActions)}).`);
      else
        tab.quickActions.forEach((a, i) => {
          const ap = joinPath(qp, i);
          if (!isObj(a)) return err(ap, `Debe ser { label, set } (es ${describe(a)}).`);
          unknownKeys(a, ['label', 'set'], ap);
          str(a, 'label', ap, { required: true });
          if (!isObj(a.set) || Object.keys(a.set).length === 0) err(joinPath(ap, 'set'), 'Debe ser un objeto { campo: valor } no vacío.');
        });
    }
  }

  // --- campos -------------------------------------------------------------------

  /** Valida `owner.fields` y devuelve los nombres declarados (para chequear referencias). */
  function validateFields(owner: Obj, p: string): Set<string> {
    const names = new Set<string>();
    const fp = joinPath(p, 'fields');
    if (owner.fields === undefined) return names;
    if (!Array.isArray(owner.fields)) {
      err(fp, `Debe ser una lista (es ${describe(owner.fields)}).`);
      return names;
    }
    for (const f of owner.fields) if (isObj(f) && isStr(f.name)) names.add(f.name);
    const seen = new Set<string>();
    owner.fields.forEach((f, i) => validateField(f, joinPath(fp, i), names, seen));
    return names;
  }

  function validateField(f: unknown, p: string, siblings: Set<string>, seen: Set<string>) {
    if (!isObj(f)) return err(p, `Debe ser un objeto (es ${describe(f)}).`);
    unknownKeys(f, FIELD_KEYS, p);
    const name = str(f, 'name', p, { required: true, pattern: DOTTED_NAME_PATTERN, patternHint: 'nombre del dato, con puntos para rutas anidadas ("owners.main.phone")' });
    if (name) {
      if (seen.has(name)) err(joinPath(p, 'name'), `Nombre de campo repetido ${q(name)}.`);
      seen.add(name);
    }
    str(f, 'label', p);
    for (const k of ['hint', 'placeholder', 'unit', 'format', 'selectLabel', 'chipsLabel', 'emptyLabel', 'formattedName', 'fallbackName', 'avifName', 'preset']) str(f, k, p);
    for (const k of ['required', 'readonly', 'integer', 'multiple', 'validateOptions', 'allowUrl', 'immediate']) bool(f, k, p);

    if (f.showWhen !== undefined) {
      const sp = joinPath(p, 'showWhen');
      const sw = f.showWhen;
      if (!isObj(sw)) err(sp, `Debe ser { field, equals | in | notIn } (es ${describe(sw)}).`);
      else {
        unknownKeys(sw, SHOW_WHEN_KEYS, sp);
        const target = str(sw, 'field', sp, { required: true });
        const present = (['equals', 'in', 'notIn'] as const).filter((k) => k in sw);
        if (present.length !== 1) err(sp, present.length === 0 ? 'Necesita `equals`, `in` o `notIn`.' : 'Usá solo uno de `equals`, `in`, `notIn`.');
        for (const k of ['in', 'notIn'] as const) if (k in sw && !Array.isArray(sw[k])) err(joinPath(sp, k), 'Debe ser una lista.');
        if (target && siblings.size > 0 && !siblings.has(target)) warn(joinPath(sp, 'field'), `No existe un campo "${target}" en la misma lista de \`fields\`.`);
        if (target && target === name) err(joinPath(sp, 'field'), 'Un campo no puede depender de sí mismo.');
      }
    }

    const rawType = f.type;
    if (rawType === undefined) return err(joinPath(p, 'type'), `Es obligatorio. Válidos: ${list(FIELD_TYPES)} (alias: ${list(Object.keys(FIELD_TYPE_ALIASES))}).`);
    if (!isStr(rawType) || !FIELD_TYPE_INPUTS.includes(rawType)) {
      const hint = isStr(rawType) ? suggest(rawType, FIELD_TYPE_INPUTS) : undefined;
      return err(joinPath(p, 'type'), `Tipo de campo desconocido ${q(rawType)}${hint ? ` (¿"${hint}"?)` : ''}. Válidos: ${list(FIELD_TYPES)} (alias: ${list(Object.keys(FIELD_TYPE_ALIASES))}).`);
    }
    const type = (FIELD_TYPE_ALIASES as Record<string, string>)[rawType] ?? rawType;

    if (type === 'number') {
      const min = num(f, 'min', p);
      const max = num(f, 'max', p);
      num(f, 'step', p);
      if (isNum(f.step) && f.step <= 0) err(joinPath(p, 'step'), 'Debe ser > 0.');
      if (min !== undefined && max !== undefined && min > max) err(joinPath(p, 'min'), `min (${min}) no puede ser mayor que max (${max}).`);
      if (f.default !== undefined && !isNum(f.default)) err(joinPath(p, 'default'), `Debe ser un número (es ${describe(f.default)}).`);
    }
    if (type === 'textarea') num(f, 'rows', p, { min: 1, max: 40, integer: true });
    if (type === 'boolean') {
      const labels = object(f, 'labels', p);
      if (labels) {
        unknownKeys(labels, ['on', 'off'], joinPath(p, 'labels'));
        strRecord(f, 'labels', p);
      }
      if (f.default !== undefined && typeof f.default !== 'boolean') err(joinPath(p, 'default'), `Debe ser true o false (es ${describe(f.default)}).`);
    }
    if (type === 'date') {
      num(f, 'minDays', p, { min: 0, integer: true });
      if (f.default !== undefined && f.default !== 'today' && !(isStr(f.default) && ISO_DATE_PATTERN.test(f.default))) {
        err(joinPath(p, 'default'), `Debe ser "today" o una fecha AAAA-MM-DD (es ${q(f.default)}).`);
      }
    }
    if (type === 'time' && f.default !== undefined && !(isStr(f.default) && TIME_PATTERN.test(f.default))) {
      err(joinPath(p, 'default'), `Debe ser una hora HH:MM (es ${q(f.default)}).`);
    }
    if (type === 'color' && f.default !== undefined) color(f.default, joinPath(p, 'default'));
    if (type === 'select' || type === 'tags') validateOptions(f, p, type);
    if (type === 'string' && f.suggestionsSource !== undefined) validateSource(f.suggestionsSource, joinPath(p, 'suggestionsSource'));
    if (type === 'phone') strArray(f, 'syncTo', p);
    if (type === 'image' || type === 'image_list') {
      removeBg(f, p);
      str(f, 'uploadPrefix', p, { pattern: /^[A-Za-z0-9_-]+$/, patternHint: 'letras, números, "-" y "_"' });
      const oi = f.optimizeImages;
      if (oi !== undefined && typeof oi !== 'boolean') {
        if (!isObj(oi)) err(joinPath(p, 'optimizeImages'), `Debe ser true/false o un objeto (es ${describe(oi)}).`);
        else {
          const op = joinPath(p, 'optimizeImages');
          unknownKeys(oi, OPTIMIZE_KEYS, op);
          bool(oi, 'enabled', op);
          num(oi, 'maxSize', op, { min: 100, max: 8000, integer: true });
          num(oi, 'heroMaxSize', op, { min: 100, max: 8000, integer: true });
          num(oi, 'webpQuality', op, { min: 1, max: 100 });
          num(oi, 'avifQuality', op, { min: 1, max: 100 });
          formatList(oi, 'formats', joinPath(p, 'optimizeImages'));
          formatList(oi, 'heroFormats', joinPath(p, 'optimizeImages'));
        }
      }
      warnAvifWithoutName(f, p, type);
      if (type === 'image_list') num(f, 'max', p, { min: 1, integer: true });
      else if (f.max !== undefined) warn(joinPath(p, 'max'), '`max` solo aplica a `image_list`.');
    }
    if (type === 'variants') strArray(f, 'defaultVariants', p, { nonEmpty: true });
  }

  function validateOptions(f: Obj, p: string, type: string) {
    const hasOptions = f.options !== undefined;
    const hasSource = f.optionsSource !== undefined;
    if (type === 'select' && !hasOptions && !hasSource) err(p, 'Un `select` necesita `options` o `optionsSource`.');
    if (hasOptions) {
      const op = joinPath(p, 'options');
      if (!Array.isArray(f.options)) err(op, `Debe ser una lista (es ${describe(f.options)}).`);
      else
        f.options.forEach((o, i) => {
          const ip = joinPath(op, i);
          if (isStr(o)) return;
          if (!isObj(o)) return err(ip, `Debe ser un texto o { value, label } (es ${describe(o)}).`);
          unknownKeys(o, ['value', 'label'], ip);
          if (!isStr(o.value)) err(joinPath(ip, 'value'), `Debe ser un texto, puede ser vacío (es ${describe(o.value)}).`);
          if (!isStr(o.label) || o.label === '') err(joinPath(ip, 'label'), `Debe ser un texto no vacío (es ${describe(o.label)}).`);
        });
    }
    if (hasSource) validateSource(f.optionsSource, joinPath(p, 'optionsSource'));
  }

  function validateSource(v: unknown, p: string) {
    const items = Array.isArray(v) ? v : [v];
    if (Array.isArray(v) && v.length === 0) err(p, 'No puede estar vacía.');
    items.forEach((s, i) => {
      const sp = Array.isArray(v) ? joinPath(p, i) : p;
      if (!isStr(s)) return err(sp, `Debe ser un texto (es ${describe(s)}).`);
      if (!OPTIONS_SOURCE_PATTERN.test(s)) {
        err(sp, `Origen inválido ${q(s)}. Formatos: "data.<ruta>", "collection.<slug>.<campo>" o "tree:<treeKey>".`);
      }
    });
  }
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'una lista';
  if (typeof v === 'object') return 'un objeto';
  if (typeof v === 'string') return `el texto ${JSON.stringify(v)}`;
  return `${typeof v === 'number' ? 'el número' : 'el valor'} ${String(v)}`;
}

function suggest(word: string, options: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDist = 3;
  for (const o of options) {
    const d = distance(word.toLowerCase(), o.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = o;
    }
  }
  return best;
}

function distance(a: string, b: string): number {
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}
