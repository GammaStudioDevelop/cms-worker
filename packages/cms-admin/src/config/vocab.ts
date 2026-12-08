/**
 * Vocabulario cerrado del esquema v2: tipos de pestaña, tipos de campo, alias y claves permitidas.
 * Lo comparten `normalize`, `validate` y el generador del JSON Schema (`schema/build.mjs`),
 * y un test comprueba que el schema publicado coincide con estas listas.
 */

export const CONFIG_VERSION = 2 as const;

export const SCHEMA_ID = 'https://raw.githubusercontent.com/GammaStudioDevelop/cms-worker/main/packages/cms-admin/schema/gammacms.config.schema.json';

export const TAB_TYPES = ['collection', 'single', 'object_list', 'category_tree', 'view', 'extension'] as const;

export const FIELD_TYPES = [
  'string',
  'textarea',
  'number',
  'boolean',
  'date',
  'time',
  'select',
  'tags',
  'color',
  'phone',
  'image',
  'image_list',
  'variants',
] as const;

/** Alias aceptados en `fields[].type`; `normalize` los resuelve al tipo canónico. */
export const FIELD_TYPE_ALIASES = {
  int: 'number',
  integer: 'number',
  float: 'number',
  string_list: 'tags',
  talles: 'variants',
} as const;

export const FIELD_TYPE_INPUTS = [...FIELD_TYPES, ...(Object.keys(FIELD_TYPE_ALIASES) as (keyof typeof FIELD_TYPE_ALIASES)[])] as readonly string[];

export const ROOT_KEYS = ['$schema', 'version', 'site', 'theme', 'images', 'capabilities', 'tabs'] as const;

export const SITE_KEYS = [
  'id',
  'name',
  'adminTitle',
  'homeUrl',
  'adminHost',
  'locale',
  'currency',
  'timeZone',
  'apiBase',
  'basePath',
  'imagePrefix',
  'imageUrls',
  'labels',
  'unsavedWarning',
  'poweredBy',
  'legacyDraftKeys',
] as const;

export const CAPABILITY_KEYS = ['storage', 'itemEndpoint', 'temporalEndpoints'] as const;

export const IMAGES_KEYS = ['optimizeImages', 'variants', 'removeBackground'] as const;
export const OPTIMIZE_KEYS = ['enabled', 'maxSize', 'heroMaxSize', 'webpQuality', 'formats', 'heroFormats', 'avifQuality'] as const;

export const THEME_KEYS = ['colors', 'text', 'fonts', 'googleHref', 'titleWeight', 'dark'] as const;
export const THEME_DARK_KEYS = ['colors', 'text'] as const;
export const FONT_KEYS = ['family', 'src', 'weight'] as const;

/** Claves comunes a todas las pestañas. */
export const TAB_COMMON_KEYS = ['slug', 'title', 'icon', 'group', 'description', 'type', 'default', 'lifetime'] as const;

export const TAB_KEYS_BY_TYPE = {
  collection: [
    'collection',
    'listKey',
    'idStrategy',
    'entryLabel',
    'searchPlaceholder',
    'searchFields',
    'card',
    'filters',
    'filter',
    'duplicate',
    'newEntryPosition',
    'temporal',
    'fields',
  ],
  single: ['rootKey', 'fields', 'sections'],
  object_list: [
    'rootKey',
    'itemLabel',
    'displayField',
    'secondaryTemplate',
    'imageField',
    'badgeField',
    'newEntryPosition',
    'referencedBy',
    'onDelete',
    'fields',
  ],
  category_tree: ['treeKey', 'filtersKey', 'cascade', 'onDelete'],
  view: ['of', 'filter', 'quickActions'],
  extension: ['extension', 'options', 'usesSave', 'count', 'searchable'],
} as const;

export const SECTION_KEYS = ['title', 'description', 'type', 'rootKey', 'itemLabel', 'displayField', 'secondaryTemplate', 'imageField', 'badgeField', 'newEntryPosition', 'fields'] as const;

export const CARD_KEYS = ['title', 'subtitle', 'subtitleFormat', 'emptySubtitle', 'image', 'chips', 'badges', 'flags', 'dates', 'footer', 'discount'] as const;
export const DISCOUNT_KEYS = ['field', 'map', 'basePrice'] as const;
export const BADGE_KEYS = ['field', 'equals', 'map', 'label', 'tone', 'position'] as const;
export const DUPLICATE_KEYS = ['suffix', 'reset', 'omitFields'] as const;
export const FILTERS_KEYS = ['category', 'featured', 'sort'] as const;
export const TEMPORAL_KEYS = ['startField', 'endField', 'durationMonths', 'warningDays', 'minDays', 'extend'] as const;
export const EXTEND_KEYS = ['options', 'max', 'via'] as const;
export const FROM_DEFAULT_KEYS = ['from', 'default'] as const;

export const SUBTITLE_FORMATS = ['currency', 'text', 'date'] as const;
export const BADGE_TONES = ['default', 'accent', 'muted', 'danger', 'warning', 'info', 'success'] as const;
/** Dónde va el badge sobre la foto: arriba a la izquierda (con las categorías) o abajo a la derecha (frente al precio). */
export const BADGE_POSITIONS = ['top', 'bottom'] as const;
export const ID_STRATEGIES = ['uuid', 'increment'] as const;
export const POSITIONS = ['start', 'end'] as const;
export const STORAGE_MODES = ['auto', 'r2-json', 'd1'] as const;
export const IMAGE_URL_MODES = ['absolute', 'relative'] as const;
export const REMOVE_BG_MODES = ['browser', 'server'] as const;
/** Formatos de imagen que genera el optimizador. Con `webp` en la lista, WebP es la principal y AVIF la extra (`avifName`). */
export const IMAGE_FORMATS = ['webp', 'avif'] as const;
export const LIFETIMES = ['permanent', 'temporal'] as const;
export const TEMPORAL_STATES = ['active', 'expiring', 'expired'] as const;
export const EXTEND_VIA = ['draft', 'endpoint'] as const;
export const ON_DELETE = ['keep', 'remove'] as const;
export const SECTION_TYPES = ['single', 'object_list'] as const;

export const FIELD_KEYS = [
  'name',
  'label',
  'type',
  'required',
  'hint',
  'placeholder',
  'default',
  'readonly',
  'showWhen',
  // string
  'suggestionsSource',
  'format',
  // textarea
  'rows',
  // number
  'step',
  'min',
  'max',
  'unit',
  'integer',
  // boolean
  'labels',
  // date
  'minDays',
  // select / tags
  'options',
  'optionsSource',
  'multiple',
  'validateOptions',
  'selectLabel',
  'chipsLabel',
  'emptyLabel',
  // phone
  'formattedName',
  'syncTo',
  'fallbackName',
  // image / image_list
  'avifName',
  'preset',
  'uploadPrefix',
  'optimizeImages',
  'removeBackground',
  'allowUrl',
  // variants
  'defaultVariants',
  'immediate',
] as const;

export const SHOW_WHEN_KEYS = ['field', 'equals', 'in', 'notIn'] as const;
export const VIEW_FILTER_KEYS = ['field', 'equals', 'in', 'temporal'] as const;

/** Colores del tema con nombre conocido (cualquier otra clave alfanumérica también se acepta). */
export const THEME_COLOR_KEYS = ['bg', 'surface', 'surfaceAlt', 'border', 'accent', 'accentStrong', 'onAccent', 'danger', 'warning', 'info', 'success'] as const;
export const THEME_TEXT_KEYS = ['main', 'muted', 'inverse'] as const;
export const THEME_FONT_KEYS = ['sans', 'display'] as const;

export const SITE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const THEME_TOKEN_PATTERN = /^[A-Za-z][A-Za-z0-9-]*$/;
export const FONT_FAMILY_PATTERN = /^[A-Za-z0-9 ._'-]+$/;
export const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const FUNC_COLOR_PATTERN = /^(?:rgba?|hsla?|oklch|oklab|lab|lch)\([0-9a-zA-Z.,%\s/+-]+\)$/;

export const DEFAULT_VARIANTS = ['S', 'M', 'L'] as const;
