/** Tipos de `gammacms.config.json` v2 (ya normalizado: con todos los defaults aplicados). */
import type { FIELD_TYPES, IMAGE_FORMATS, TAB_TYPES } from './vocab.ts';

export type TabType = (typeof TAB_TYPES)[number];
export type FieldType = (typeof FIELD_TYPES)[number];
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

export type Severity = 'error' | 'warning';

/** Un problema de configuración, con la ruta de la clave (`tabs[2].fields[0].type`). */
export interface ConfigIssue {
  path: string;
  message: string;
  severity: Severity;
}

export interface SiteConfig {
  /** Obligatorio y fijo: prefijo de localStorage `cms:<id>:`. Solo `[a-z0-9_-]`. */
  id: string;
  name: string;
  adminTitle: string;
  homeUrl: string;
  /** Subdominio propio del panel ("admin.ejemplo.com"). Sin esta clave el panel vive en el mismo dominio del sitio. */
  adminHost?: string;
  /** "Desarrollado por" + logo de Gamma Studio al pie del menú (default true; `false` lo oculta). */
  poweredBy?: boolean;
  locale: string;
  currency: string;
  timeZone: string;
  apiBase: string;
  basePath: string;
  imagePrefix: string;
  imageUrls: 'absolute' | 'relative';
  labels: Record<string, string>;
  unsavedWarning: boolean;
  legacyDraftKeys: string[];
}

export interface CapabilitiesConfig {
  storage: 'auto' | 'r2-json' | 'd1';
  itemEndpoint: false | string;
  temporalEndpoints: false | { list: string; extend: string };
}

export interface OptimizeImagesConfig {
  enabled: boolean;
  maxSize: number;
  heroMaxSize: number;
  webpQuality: number;
  /** Formatos de las imágenes comunes (no vacío, sin repetidos). WebP primero = principal; AVIF = versión extra en `avifName`. */
  formats: ImageFormat[];
  /** Igual que `formats`, para campos con `preset: "hero"`. */
  heroFormats: ImageFormat[];
  avifQuality: number;
}

export type RemoveBackgroundMode = false | 'browser' | 'server';

export interface ImagesConfig {
  optimizeImages: OptimizeImagesConfig;
  variants: string[];
  removeBackground: RemoveBackgroundMode;
}

export interface FontConfig {
  family: string;
  src?: string;
  /** `font-weight` del `@font-face`: "400" o el rango de una fuente variable ("200 800"). */
  weight?: string;
}

export interface ThemeConfig {
  colors: Record<string, string>;
  text: Record<string, string>;
  fonts: Record<string, FontConfig>;
  googleHref?: string;
  /** Peso de los títulos del panel (los que usan la fuente `display`): "700" para negrita. Por defecto, el peso normal. */
  titleWeight?: string;
  /** Modo oscuro (sigue al sistema). Por defecto usa neutros oscuros del paquete; `false` lo apaga. */
  dark?: false | { colors?: Record<string, string>; text?: Record<string, string> };
}

export type ShowWhen = { field: string; equals: unknown } | { field: string; in: unknown[] } | { field: string; notIn: unknown[] };

export interface SelectOption {
  value: string;
  label: string;
}

export interface FieldConfig {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  default?: unknown;
  readonly?: boolean;
  showWhen?: ShowWhen;
  // string
  suggestionsSource?: string | string[];
  format?: string;
  // textarea
  rows?: number;
  // number
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  integer?: boolean;
  // boolean
  labels?: { on?: string; off?: string };
  // date
  minDays?: number;
  // select / tags
  options?: (string | SelectOption)[];
  optionsSource?: string | string[];
  multiple?: boolean;
  validateOptions?: boolean;
  selectLabel?: string;
  chipsLabel?: string;
  emptyLabel?: string;
  // phone
  formattedName?: string;
  syncTo?: string[];
  fallbackName?: string;
  // image / image_list
  avifName?: string;
  preset?: string;
  uploadPrefix?: string;
  optimizeImages?: boolean | Partial<OptimizeImagesConfig>;
  removeBackground?: boolean | 'browser' | 'server';
  allowUrl?: boolean;
  // variants
  defaultVariants?: string[];
  immediate?: boolean;
}

export interface CardBadge {
  field: string;
  equals?: unknown;
  map?: Record<string, string>;
  label?: string;
  tone?: 'default' | 'accent' | 'muted' | 'danger' | 'warning' | 'info' | 'success';
  /** `top` (default): arriba a la izquierda, con las categorías. `bottom`: abajo a la derecha de la foto. */
  position?: 'top' | 'bottom';
}

/** Regla de descuento de la tarjeta: de dónde sale el porcentaje y sobre qué precio se aplica. */
export interface CardDiscountRule {
  /** Campo del ítem de donde sale el porcentaje (o la clave que busca `map`). */
  field: string;
  /** Valor del campo (comparado como texto) -> porcentaje: número o ruta `data.<ruta>` leída de los datos del sitio. */
  map?: Record<string, number | string>;
  /** Campo con el precio base; si falta o está vacío se usa el campo de `card.subtitle`. */
  basePrice?: string;
}

export interface CardConfig {
  title: string;
  subtitle?: string;
  subtitleFormat?: 'currency' | 'text' | 'date';
  emptySubtitle?: string;
  image?: string;
  chips?: string;
  badges?: CardBadge[];
  flags?: Record<string, string>;
  dates?: string[];
  /** Campo que se muestra abajo a la izquierda, separado con " · " (talles con stock, lista de textos o texto). */
  footer?: string;
  /** Una regla o una lista: gana la primera que da un porcentaje válido (0 a 100 sin incluir). */
  discount?: CardDiscountRule | CardDiscountRule[];
}

/** `equals: false` también coincide con ítems que no tienen la clave (ausente = false). */
export type TabFilter = { field: string; equals: unknown } | { field: string; in: unknown[] };
export type ViewFilter = TabFilter | { temporal: 'active' | 'expiring' | 'expired' };

export interface TemporalConfig {
  startField: string;
  endField: string;
  durationMonths: { from?: string; default: number };
  warningDays: { from?: string; default: number };
  minDays: number;
  extend: { options: number[]; max: number; via: 'draft' | 'endpoint' };
}

export interface TabBase {
  slug: string;
  /** Texto del menú y de la barra, tal cual (el sitio decide si lleva emoji). `{count}` pide el badge con el número en el menú (se quita del texto). */
  title: string;
  description?: string;
  /** Ícono SVG de la pestaña (ver `ICON_NAMES` en icons.ts), a la izquierda del título. */
  icon?: string;
  group?: string;
  default?: boolean;
  lifetime: 'permanent' | 'temporal';
}

export interface CollectionTab extends TabBase {
  type: 'collection';
  collection: string;
  listKey: string;
  idStrategy: 'uuid' | 'increment';
  entryLabel: string;
  searchPlaceholder?: string;
  searchFields: string[];
  card: CardConfig;
  /** Barra de filtros de la grilla; todo apagado por defecto. */
  filters: { category: boolean; featured: boolean; sort: boolean };
  filter?: TabFilter;
  duplicate: { suffix: string; reset: Record<string, string>; omitFields: string[] };
  newEntryPosition: 'start' | 'end';
  temporal?: TemporalConfig;
  fields: FieldConfig[];
}

/** Bloque titulado de una pestaña `single` con varias secciones. */
export interface SectionConfig {
  title: string;
  description?: string;
  type: 'single' | 'object_list';
  rootKey?: string;
  itemLabel?: string;
  displayField?: string;
  secondaryTemplate?: string;
  imageField?: string;
  badgeField?: string;
  newEntryPosition?: 'start' | 'end';
  fields: FieldConfig[];
}

export interface SingleTab extends TabBase {
  type: 'single';
  /** Ruta con puntos al objeto en `data`; sin `rootKey` edita la raíz de `data`. */
  rootKey?: string;
  fields: FieldConfig[];
  sections?: SectionConfig[];
}

export interface ObjectListTab extends TabBase {
  type: 'object_list';
  rootKey: string;
  itemLabel: string;
  displayField?: string;
  secondaryTemplate?: string;
  imageField?: string;
  badgeField?: string;
  newEntryPosition: 'start' | 'end';
  referencedBy?: { tab: string; field: string; separator?: string }[];
  onDelete?: 'keep' | 'remove';
  fields: FieldConfig[];
}

export interface CategoryTreeTab extends TabBase {
  type: 'category_tree';
  treeKey: string;
  filtersKey: string;
  cascade: { tab: string; field: string; separator?: string }[];
  onDelete: 'keep' | 'remove';
}

export interface ViewTab extends TabBase {
  type: 'view';
  of: string;
  filter: ViewFilter;
  quickActions: { label: string; set: Record<string, unknown> }[];
}

export interface ExtensionTab extends TabBase {
  type: 'extension';
  extension: string;
  options: Record<string, unknown>;
  usesSave: boolean;
  /** Número del menú lateral: se pide a un endpoint del sitio (sin esto, la extensión lo informa con `ctx.setCount`). */
  count?: ExtensionCount;
  /** Muestra el buscador de la barra superior; la extensión lo lee con `ctx.search`. */
  searchable?: boolean;
}

export interface ExtensionCount {
  /** Ruta relativa a `site.apiBase` (empieza con "/"), p. ej. "/lifecycle". */
  endpoint: string;
  /** Ruta con puntos dentro de la respuesta JSON ("trash", "stats.total"). Sin ella cuenta la respuesta entera. */
  path?: string;
}

export type TabConfig = CollectionTab | SingleTab | ObjectListTab | CategoryTreeTab | ViewTab | ExtensionTab;

export interface CmsConfig {
  $schema?: string;
  version: 2;
  site: SiteConfig;
  theme: ThemeConfig;
  images: ImagesConfig;
  capabilities: CapabilitiesConfig;
  tabs: TabConfig[];
}

export interface NormalizeOptions {
  /** `site.id` a usar si el JSON (v1) no lo trae. Por defecto se deriva de `site.name`. */
  siteId?: string;
}

export interface NormalizeResult {
  config: CmsConfig;
  /** Cosas que se ignoraron, se asumieron o no se pudieron mapear. */
  warnings: ConfigIssue[];
  /** `true` si la entrada era v1 y se migró. */
  migrated: boolean;
}
