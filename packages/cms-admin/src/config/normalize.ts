/**
 * `normalizeConfig`: lleva cualquier `gammacms.config.json` (v1 o v2, completo o mínimo) a un `CmsConfig` v2
 * con todos los defaults aplicados y los alias resueltos. No valida: si la forma es irreconocible deja la
 * clave como vino y `validateConfig` la marca con su ruta.
 */
import { ConfigError } from './errors.ts';
import { fromV1 } from './fromV1.ts';
import type { CmsConfig, ConfigIssue, NormalizeOptions, NormalizeResult, TabType } from './types.ts';
import { humanize, isNum, isObj, isStr, ordered } from './util.ts';
import type { Obj } from './util.ts';
import { CONFIG_VERSION, DEFAULT_VARIANTS, FIELD_TYPE_ALIASES, ROOT_KEYS, SCHEMA_ID, TAB_KEYS_BY_TYPE } from './vocab.ts';

export const DEFAULT_SITE = {
  adminTitle: 'Panel de administración',
  homeUrl: '/',
  locale: 'es-AR',
  currency: 'ARS',
  timeZone: 'America/Argentina/Buenos_Aires',
  apiBase: '/api/admin',
  basePath: '/admin/cms',
  imagePrefix: '/images/',
  imageUrls: 'absolute',
  unsavedWarning: false,
} as const;

/** Ajustes de optimización. Apagada por defecto: se prende con `true` en `images.optimizeImages` o en el campo. */
export const DEFAULT_OPTIMIZE_IMAGES = {
  enabled: false,
  maxSize: 1600,
  heroMaxSize: 1920,
  webpQuality: 80,
  formats: ['webp'],
  heroFormats: ['webp', 'avif'],
  avifQuality: 55,
} as const;

export const DEFAULT_TEMPORAL = {
  startField: 'publishedAt',
  endField: 'expiresAt',
  durationMonths: { default: 6 },
  warningDays: { default: 14 },
  minDays: 7,
  extend: { options: [1, 3, 6, 12], max: 36, via: 'draft' },
} as const;

const TAB_ORDER = ['slug', 'title', 'description', 'icon', 'group', 'default', 'type', 'lifetime'];
const FIELD_ORDER = ['name', 'label', 'type'];

/** Normaliza v1 o v2. Lanza `ConfigError` solo si la entrada no es un objeto o la versión no existe. */
export function normalizeConfig(input: unknown, options: NormalizeOptions = {}): NormalizeResult {
  if (!isObj(input)) throw new ConfigError([{ path: '', message: 'La config debe ser un objeto JSON.', severity: 'error' }]);
  const raw: Obj = structuredClone(input);
  const warnings: ConfigIssue[] = [];
  let migrated = false;
  let v2: Obj;

  const version = raw.version;
  if (version === undefined && Array.isArray(raw.tabs) && !('collections' in raw)) {
    warnings.push({ path: 'version', message: 'Falta `version`: se asume 2 porque trae `tabs`.', severity: 'warning' });
    v2 = raw;
  } else if (version === undefined || version === 1) {
    v2 = fromV1(raw, options, warnings);
    migrated = true;
  } else if (version === CONFIG_VERSION) {
    v2 = raw;
  } else {
    throw new ConfigError([{ path: 'version', message: `Versión no soportada (${JSON.stringify(version)}). Usá 2, o quitá la clave para leer una config v1.`, severity: 'error' }]);
  }

  return { config: applyDefaults(v2, options), warnings, migrated };
}

function applyDefaults(raw: Obj, options: NormalizeOptions): CmsConfig {
  const out: Obj = { ...raw };

  if (!isStr(out.$schema)) out.$schema = SCHEMA_ID;
  out.version = CONFIG_VERSION;

  // site
  const site: Obj = isObj(out.site) ? { ...out.site } : {};
  if (!isStr(site.id) && options.siteId) site.id = options.siteId;
  if (!isStr(site.name) && isStr(site.id)) site.name = site.id;
  for (const [k, v] of Object.entries(DEFAULT_SITE)) if (site[k] === undefined) site[k] = v;
  if (!isObj(site.labels)) site.labels = {};
  if (!Array.isArray(site.legacyDraftKeys)) site.legacyDraftKeys = [];
  out.site = ordered(site, ['id', 'name', 'adminTitle']);

  // theme
  const theme: Obj = isObj(out.theme) ? { ...out.theme } : {};
  for (const k of ['colors', 'text', 'fonts']) if (!isObj(theme[k])) theme[k] = {};
  out.theme = theme;

  // images
  const images: Obj = isObj(out.images) ? { ...out.images } : {};
  const opt = images.optimizeImages;
  images.optimizeImages = {
    ...DEFAULT_OPTIMIZE_IMAGES,
    ...(isObj(opt) ? opt : {}),
    ...(typeof opt === 'boolean' ? { enabled: opt } : {}),
  };
  const oi = images.optimizeImages as Obj;
  if (Array.isArray(oi.formats)) oi.formats = [...oi.formats];
  if (Array.isArray(oi.heroFormats)) oi.heroFormats = [...oi.heroFormats];
  if (!Array.isArray(images.variants)) images.variants = [];
  images.removeBackground = normalizeRemoveBackground(images.removeBackground);
  out.images = ordered(images, ['optimizeImages', 'variants', 'removeBackground']);

  // capabilities
  const caps: Obj = isObj(out.capabilities) ? { ...out.capabilities } : {};
  if (caps.storage === undefined) caps.storage = 'auto';
  if (caps.itemEndpoint === undefined) caps.itemEndpoint = false;
  if (caps.temporalEndpoints === undefined) caps.temporalEndpoints = false;
  out.capabilities = ordered(caps, ['storage', 'itemEndpoint', 'temporalEndpoints']);

  // tabs
  if (Array.isArray(out.tabs)) out.tabs = out.tabs.map(normalizeTab);

  return ordered(out, ROOT_KEYS) as unknown as CmsConfig;
}

function normalizeRemoveBackground(v: unknown): unknown {
  if (v === true) return 'server';
  if (v === undefined || v === null) return false;
  return v;
}

// --- pestañas -----------------------------------------------------------------

function normalizeTab(input: unknown): unknown {
  if (!isObj(input)) return input;
  const tab: Obj = { ...input };

  switch (tab.type) {
    case 'collection': {
      if (!isStr(tab.collection)) tab.collection = isStr(tab.listKey) ? tab.listKey : 'products';
      if (!isStr(tab.listKey)) tab.listKey = tab.collection;
      if (tab.idStrategy === undefined) tab.idStrategy = 'uuid';
      if (!isStr(tab.entryLabel)) tab.entryLabel = 'Nuevo ítem';
      if (tab.newEntryPosition === undefined) tab.newEntryPosition = 'start';
      tab.fields = normalizeFields(tab.fields);
      tab.card = { title: 'name', ...(isObj(tab.card) ? tab.card : {}) };
      tab.filters = { category: false, featured: false, sort: false, ...(isObj(tab.filters) ? tab.filters : {}) };
      tab.duplicate = { suffix: ' (Copia)', reset: {}, omitFields: [], ...(isObj(tab.duplicate) ? tab.duplicate : {}) };
      if (!Array.isArray(tab.searchFields)) tab.searchFields = defaultSearchFields(tab);
      if (isObj(tab.temporal) || tab.lifetime === 'temporal') {
        tab.lifetime = 'temporal';
        tab.temporal = normalizeTemporal(tab.temporal);
      }
      break;
    }
    case 'single':
      tab.fields = normalizeFields(tab.fields);
      if (Array.isArray(tab.sections)) tab.sections = tab.sections.map(normalizeSection);
      break;
    case 'object_list':
      if (!isStr(tab.itemLabel)) tab.itemLabel = 'ítem';
      if (tab.newEntryPosition === undefined) tab.newEntryPosition = 'start';
      if (tab.onDelete === undefined) tab.onDelete = 'keep';
      tab.fields = normalizeFields(tab.fields);
      break;
    case 'category_tree':
      if (!isStr(tab.treeKey)) tab.treeKey = 'categoryTree';
      if (!isStr(tab.filtersKey)) tab.filtersKey = 'filters';
      if (!Array.isArray(tab.cascade)) tab.cascade = [];
      if (tab.onDelete === undefined) tab.onDelete = 'keep';
      break;
    case 'view':
      if (!Array.isArray(tab.quickActions)) tab.quickActions = [];
      break;
    case 'extension':
      if (!isObj(tab.options)) tab.options = {};
      if (tab.usesSave === undefined) tab.usesSave = false;
      break;
  }
  if (tab.lifetime === undefined) tab.lifetime = 'permanent';
  const typeKeys = isStr(tab.type) && tab.type in TAB_KEYS_BY_TYPE ? TAB_KEYS_BY_TYPE[tab.type as TabType] : [];
  return ordered(tab, [...TAB_ORDER, ...typeKeys]);
}

function normalizeSection(input: unknown): unknown {
  if (!isObj(input)) return input;
  const s: Obj = { ...input };
  if (s.type === 'object_list' && s.newEntryPosition === undefined) s.newEntryPosition = 'start';
  s.fields = normalizeFields(s.fields);
  return ordered(s, ['title', 'description', 'type']);
}

function normalizeTemporal(input: unknown): Obj {
  const t: Obj = isObj(input) ? input : {};
  const d = DEFAULT_TEMPORAL;
  return {
    startField: isStr(t.startField) ? t.startField : d.startField,
    endField: isStr(t.endField) ? t.endField : d.endField,
    durationMonths: ordered({ ...d.durationMonths, ...(isObj(t.durationMonths) ? t.durationMonths : {}) }, ['from', 'default']),
    warningDays: ordered({ ...d.warningDays, ...(isObj(t.warningDays) ? t.warningDays : {}) }, ['from', 'default']),
    minDays: isNum(t.minDays) ? t.minDays : d.minDays,
    extend: { ...d.extend, options: [...d.extend.options], ...(isObj(t.extend) ? t.extend : {}) },
  };
}

function defaultSearchFields(tab: Obj): string[] {
  const names = (Array.isArray(tab.fields) ? tab.fields : [])
    .filter((f: Obj) => isObj(f) && isStr(f.name) && !f.name.includes('.') && isSearchable(f))
    .map((f: Obj) => f.name as string);
  if (names.length) return names;
  return [isObj(tab.card) && isStr(tab.card.title) ? tab.card.title : 'name'];
}

/** string y tags siempre; select solo si sus opciones son textos u origen de datos (los `{value,label}` suelen ser códigos). */
function isSearchable(f: Obj): boolean {
  if (f.type === 'string' || f.type === 'tags') return true;
  if (f.type !== 'select') return false;
  if (Array.isArray(f.options) && f.options.some(isObj)) return false;
  return true;
}

// --- campos -------------------------------------------------------------------

function normalizeFields(fields: unknown): unknown[] {
  return Array.isArray(fields) ? fields.map(normalizeField) : [];
}

export function normalizeField(input: unknown): unknown {
  if (!isObj(input)) return input;
  const f: Obj = { ...input };
  const alias = isStr(f.type) ? (FIELD_TYPE_ALIASES as Record<string, string>)[f.type] : undefined;
  if (alias) {
    const original = f.type as string;
    f.type = alias;
    if (alias === 'number' && f.integer === undefined) f.integer = original === 'int' || original === 'integer';
  }
  if (f.type === 'number' && f.integer === undefined) f.integer = false;
  if (f.type === 'variants' && !Array.isArray(f.defaultVariants)) f.defaultVariants = [...DEFAULT_VARIANTS];
  if (f.type === 'phone' && f.format === undefined) f.format = 'phone-ar';
  if (f.removeBackground === true) f.removeBackground = 'server';
  if (!isStr(f.label) && isStr(f.name)) f.label = humanize(f.name);
  return ordered(f, FIELD_ORDER);
}
