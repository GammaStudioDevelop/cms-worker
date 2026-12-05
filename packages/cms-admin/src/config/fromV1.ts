/**
 * Migración en memoria v1 -> v2 (`collections[]` -> `tabs[]`).
 * Devuelve un objeto "v2 crudo" (sin defaults): `normalize.ts` le aplica los defaults y los alias.
 * Todo lo que se descarta o se asume se anota en `warnings`.
 */
import type { ConfigIssue, NormalizeOptions } from './types.ts';
import { isObj, isStr, joinPath, slugify } from './util.ts';
import type { Obj } from './util.ts';

const KNOWN_V1_COLLECTION_KEYS = new Set([
  'name',
  'label',
  'description',
  'icon',
  'file',
  'type',
  'listKey',
  'identifier',
  'displayField',
  'secondaryDisplayField',
  'badgeField',
  'chipsField',
  'entryLabel',
  'searchPlaceholder',
  'rootKey',
  'fields',
  'filter',
  'fieldsFrom',
  'newEntryPosition',
  'itemLabel',
  'secondaryTemplate',
  'imageField',
  'view',
]);

const fieldsOf = (c: Obj): Obj[] => (Array.isArray(c.fields) ? c.fields.filter(isObj) : []);
const hasField = (c: Obj, name: string, types?: string[]): boolean =>
  fieldsOf(c).some((f) => f.name === name && (!types || types.includes(f.type)));

export function fromV1(raw: Obj, options: NormalizeOptions, warnings: ConfigIssue[]): Obj {
  const warn = (path: string, message: string) => warnings.push({ path, message, severity: 'warning' });
  const collections: Obj[] = Array.isArray(raw.collections) ? raw.collections.filter(isObj) : [];
  if (!Array.isArray(raw.collections)) warn('collections', 'Falta `collections` (v1): la config queda sin pestañas.');
  warn('tabs[].slug', 'Cada slug sale del `name` de la colección v1: las URLs del panel pasan a ser /admin/cms/<slug> y pueden no coincidir con las de las páginas anteriores. Revisá los slugs (o usá `--slug nombre=slug` en migrate-config).');
  warn('site.adminTitle', 'v1 no tiene título del panel: queda el genérico "Panel de administración". Poné el nombre que ve la persona (p. ej. "Administrador de Productos").');
  warn('images.variants', 'v1 no declara variantes de imagen: `images.variants` queda vacío. Completalo con los sufijos que genera tu sitio (p. ej. ["-w600", "-w1200"]).');
  if (raw.navGroups !== undefined) warn('navGroups', 'La agrupación de pestañas en una sola página (`navGroups`) no se migra: usá `sections` en una pestaña `single` o `group` para el menú.');

  // --- site -----------------------------------------------------------------
  const v1Site = isObj(raw.site) ? raw.site : {};
  const siteName = isStr(v1Site.name) ? v1Site.name : undefined;
  let id = (isStr(v1Site.id) ? v1Site.id : undefined) ?? options.siteId;
  if (!id) {
    id = slugify(siteName ?? '') || 'site';
    warn('site.id', `v1 no tiene site.id: se derivó "${id}" de site.name. Fijalo a mano: es el prefijo de localStorage (cms:${id}:) y no debe cambiar.`);
  }
  const site: Obj = { id };
  if (siteName) site.name = siteName;

  // --- índices auxiliares -----------------------------------------------------
  const isSourceCollection = (c: Obj) => c.type === 'collection' && !isStr(c.fieldsFrom);
  const sourceCollections = collections.filter(isSourceCollection);
  const slugForListKey = (listKey: string | undefined): string | undefined => {
    const key = listKey ?? 'products';
    return (sourceCollections.find((c) => (c.listKey ?? c.name) === key) ?? sourceCollections[0])?.name;
  };
  const temporalSource =
    sourceCollections.find((c) => hasField(c, 'expiresAt') && hasField(c, 'publishedAt')) ?? sourceCollections[0];

  /** `{promoHigh}` en un label -> `{data.promotions.promoHigh}` (el nombre sale del `single` que define ese campo). */
  const singleFieldRoot = new Map<string, string>();
  for (const c of collections) {
    if (c.type === 'single' && isStr(c.rootKey)) {
      for (const f of fieldsOf(c)) if (isStr(f.name) && !singleFieldRoot.has(f.name)) singleFieldRoot.set(f.name, c.rootKey);
    }
  }
  const rewritePlaceholders = (label: string): string =>
    label.replace(/\{([A-Za-z_]\w*)\}/g, (m, name: string) => {
      if (name === 'count') return m;
      const root = singleFieldRoot.get(name);
      return root ? `{data.${root}.${name}}` : m;
    });

  const normalizeSource = (src: unknown, path: string): unknown => {
    if (!isStr(src)) return src;
    if (/^(data\.|collection\.|tree:)/.test(src)) return src;
    if (src === 'compatibleModels') {
      const out: string[] = [];
      const withModel = sourceCollections.find((c) => hasField(c, 'model'));
      if (withModel) out.push(`collection.${withModel.name}.model`);
      for (const c of sourceCollections) if (hasField(c, 'compatibleModels')) out.push(`collection.${c.name}.compatibleModels`);
      if (out.length) {
        warn(path, `optionsSource "compatibleModels" (lista calculada en v1) se expresa como ${JSON.stringify(out)}.`);
        return out.length === 1 ? out[0] : out;
      }
    }
    const resolved = `data.${src}`;
    warn(path, `optionsSource "${src}" sin prefijo: se interpreta como "${resolved}".`);
    return resolved;
  };

  const convertField = (f: unknown, path: string): unknown => {
    if (!isObj(f)) return f;
    const out: Obj = { ...f };
    for (const key of ['optionsSource', 'suggestionsSource']) {
      if (key in out) out[key] = normalizeSource(out[key], joinPath(path, key));
    }
    if (Array.isArray(out.options)) {
      out.options = out.options.map((o: unknown) =>
        isObj(o) && isStr(o.label) ? { ...o, label: rewritePlaceholders(o.label) } : o,
      );
    }
    // El texto de ayuda de "talles" de rugby-catalogo describe el estado extra "entrega inmediata".
    if (out.type === 'talles' && isStr(out.hint) && /inmediata/i.test(out.hint) && out.immediate === undefined) out.immediate = true;
    // Los paneles v1 trataban como portada (más grande, con AVIF) toda imagen cuyo nombre incluye "hero".
    if (out.type === 'image' && isStr(out.name) && /hero/i.test(out.name) && out.preset === undefined) {
      out.preset = 'hero';
      if (out.uploadPrefix === undefined) out.uploadPrefix = 'hero';
      warn(joinPath(path, 'preset'), `"${out.name}" se trata como imagen de portada (preset "hero"), como en el panel v1.`);
    }
    return out;
  };
  const convertFields = (c: Obj, path: string): Obj[] =>
    (Array.isArray(c.fields) ? c.fields : []).map((f: unknown, i: number) => convertField(f, joinPath(joinPath(path, 'fields'), i)) as Obj);

  // --- pestañas ---------------------------------------------------------------
  const dead = new Set<string>();
  const hiddenSources = new Set<string>();
  let hasLifecycle = false;
  let hasHidden = false;
  const tabs: Obj[] = [];

  collections.forEach((c, i) => {
    const path = joinPath('collections', i);
    for (const key of Object.keys(c)) {
      if (key === 'file' || key === 'identifier') dead.add(key);
      else if (!KNOWN_V1_COLLECTION_KEYS.has(key)) warn(joinPath(path, key), 'Clave desconocida de v1: se ignora.');
    }
    if (!isStr(c.name)) {
      warn(joinPath(path, 'name'), 'La colección no tiene `name`: se omite.');
      return;
    }
    const rawLabel = isStr(c.label) ? c.label : c.name;
    // Sufijos técnicos de v1 ("Ofertas (URLs)", "Config (JSON)"): no son para quien usa el panel.
    const label = rawLabel.replace(/\s*\((?:URLs?|JSON|API)\)\s*$/i, '').trim() || rawLabel;
    if (label !== rawLabel) warn(joinPath(path, 'label'), `Se quitó el sufijo técnico del título ("${rawLabel}" -> "${label}").`);
    // El título queda como en v1 (sin agregar emojis): el ícono va en `icon`.
    const base: Obj = { slug: c.name, title: label };
    if (isStr(c.description)) base.description = c.description;
    if (isStr(c.icon)) base.icon = c.icon;

    switch (c.type) {
      case 'collection': {
        if (isStr(c.fieldsFrom)) {
          tabs.push({ ...base, type: 'view', of: c.fieldsFrom, filter: c.filter });
          break;
        }
        const listKey = isStr(c.listKey) ? c.listKey : c.name;
        const tab: Obj = { ...base, type: 'collection', collection: listKey, listKey };
        tab.entryLabel = isStr(c.entryLabel) ? (/^nuev[oa]\b/i.test(c.entryLabel) ? c.entryLabel : `Nuevo ${c.entryLabel.toLowerCase()}`) : 'Nuevo producto';
        if (isStr(c.searchPlaceholder)) tab.searchPlaceholder = c.searchPlaceholder;
        if (isObj(c.filter)) tab.filter = c.filter;
        const fields = convertFields(c, path);
        tab.fields = fields;
        tab.card = buildCard(c, fields);
        // Barra de filtros: apagada por defecto (casi ningún panel v1 la tenía); se prende a mano al migrar.
        if (fields.some((f) => f.name === 'category' && (f.type === 'tags' || f.type === 'select'))) {
          warn(joinPath(path, 'filters'), 'La barra de filtros (categoría, destacados, orden) queda apagada; prendela con `filters` si el panel v1 la tenía.');
        }
        if (isStr(c.newEntryPosition)) tab.newEntryPosition = c.newEntryPosition;
        tabs.push(tab);
        break;
      }
      case 'single':
        tabs.push({ ...base, type: 'single', ...(isStr(c.rootKey) ? { rootKey: c.rootKey } : {}), fields: convertFields(c, path) });
        break;
      case 'object_list': {
        const tab: Obj = { ...base, type: 'object_list', rootKey: c.rootKey };
        for (const k of ['itemLabel', 'displayField', 'imageField', 'badgeField', 'newEntryPosition']) if (isStr(c[k])) tab[k] = c[k];
        if (isStr(c.secondaryTemplate)) tab.secondaryTemplate = c.secondaryTemplate;
        else if (isStr(c.secondaryDisplayField)) tab.secondaryTemplate = `{${c.secondaryDisplayField}}`;
        tab.fields = convertFields(c, path);
        tabs.push(tab);
        break;
      }
      case 'multi_root': {
        const fields = convertFields(c, path);
        const treeField = fields.find((f) => f.type === 'category_tree');
        if (treeField) {
          if (fields.length > 1) warn(joinPath(path, 'fields'), 'En v2 la pestaña `category_tree` solo edita el árbol: los demás campos de esta colección se descartan.');
          const target = sourceCollections.find((s) => hasField(s, 'category'));
          const cascade = target ? [{ tab: target.name, field: 'category' }] : [];
          if (!target) warn(joinPath(path, 'type'), 'No se encontró una colección con campo `category`: el árbol queda sin cascada de renombre.');
          tabs.push({ ...base, type: 'category_tree', treeKey: treeField.name, filtersKey: 'filters', cascade, onDelete: 'keep' });
        } else {
          // Varias claves sueltas de la raíz de `data`: un `single` sin rootKey.
          tabs.push({ ...base, type: 'single', fields });
        }
        break;
      }
      case 'hidden_products': {
        hasHidden = true;
        const of = slugForListKey(isStr(c.listKey) ? c.listKey : undefined);
        if (of) hiddenSources.add(of);
        tabs.push({
          ...base,
          type: 'view',
          of: of ?? 'products',
          filter: { field: 'hidden', equals: true },
          quickActions: [{ label: 'Mostrar', set: { hidden: false } }],
        });
        break;
      }
      case 'lifecycle': {
        hasLifecycle = true;
        if (c.view === 'trash') {
          tabs.push({ ...base, type: 'extension', extension: 'lifecycleTrash', options: { apiPath: '/lifecycle' } });
          warn(joinPath(path, 'view'), 'La papelera pasa a ser la extensión "lifecycleTrash": el sitio debe registrarla con `defineExtensions` (decisión P3).');
        } else {
          const of = temporalSource?.name ?? 'products';
          tabs.push({ ...base, type: 'view', of, filter: { temporal: c.view === 'expired' ? 'expired' : 'expiring' } });
        }
        break;
      }
      case 'guest_lists':
        tabs.push({ ...base, type: 'extension', extension: 'guestLists', options: { apiPath: '/invitados' } });
        warn(joinPath(path, 'type'), '`guest_lists` pasa a la extensión "guestLists": el sitio debe registrarla con `defineExtensions` (el módulo de invitados sigue siendo del sitio).');
        break;
      default:
        warn(joinPath(path, 'type'), `Tipo de colección de v1 desconocido (${JSON.stringify(c.type)}): se deja tal cual y la validación lo marcará.`);
        tabs.push({ ...base, type: c.type });
    }
  });

  // El catálogo solo lista los no ocultos; los ocultos van a la vista (como rugby-catalogo con `filter`).
  for (const t of tabs) {
    if (t.type === 'collection' && hiddenSources.has(t.slug) && t.filter === undefined) t.filter = { field: 'hidden', equals: false };
  }

  if (dead.size) {
    warn('collections[].' + [...dead].join('|'), `Claves de v1 sin uso en v2 (se ignoran): ${[...dead].map((k) => `\`${k}\``).join(', ')}. El backend decide dónde guarda y cómo identifica los ítems.`);
  }

  // --- antiguedades-d1: vencimiento -> `lifetime: "temporal"` + capacidades ---------------
  const capabilities: Obj = { storage: 'auto' };
  if (hasHidden) capabilities.itemEndpoint = '/products/{id}';
  if (hasLifecycle) {
    capabilities.temporalEndpoints = { list: '/lifecycle', extend: '/products/{id}/extend' };
    const target = tabs.find((t) => t.slug === temporalSource?.name);
    if (target && target.type === 'collection' && hasField(temporalSource!, 'publishedAt') && hasField(temporalSource!, 'expiresAt')) {
      const lifecycleTab = collections.find((c) => c.type === 'single' && c.rootKey === 'lifecycle');
      const monthsField = lifecycleTab ? fieldsOf(lifecycleTab).find((f) => f.name === 'expirationMonths') : undefined;
      const expiresField = fieldsOf(temporalSource!).find((f) => f.name === 'expiresAt');
      target.lifetime = 'temporal';
      target.temporal = {
        startField: 'publishedAt',
        endField: 'expiresAt',
        durationMonths: monthsField
          ? { from: 'data.lifecycle.expirationMonths', default: typeof monthsField.default === 'number' ? monthsField.default : 6 }
          : { default: 6 },
        warningDays: { default: 7 },
        minDays: typeof expiresField?.minDays === 'number' ? expiresField.minDays : 7,
        extend: { options: [1, 3, 6, 12], max: 36, via: 'endpoint' },
      };
      target.duplicate = { reset: { publishedAt: 'today' }, omitFields: ['expiresAt'] };
      target.card = { ...target.card, dates: ['publishedAt', 'expiresAt'] };
    } else {
      warn('collections', 'Hay pestañas `lifecycle` pero ninguna colección con `publishedAt` y `expiresAt`: no se activó `lifetime: "temporal"`.');
    }
  }

  // Los paneles v1 optimizaban siempre las fotos: se deja prendido explícitamente (en v2 el default es apagado).
  const out: Obj = { version: 2, site, images: { optimizeImages: { enabled: true } }, capabilities, tabs };
  return out;
}

/** Tarjeta equivalente al shape fijo de las tarjetas v1. */
function buildCard(c: Obj, fields: Obj[]): Obj {
  const byName = (name: string) => fields.find((f) => f.name === name);
  const numberish = (f?: Obj) => !!f && ['float', 'int', 'integer', 'number'].includes(f.type);
  const card: Obj = { title: isStr(c.displayField) ? c.displayField : 'name' };

  const subtitle = isStr(c.secondaryDisplayField) ? c.secondaryDisplayField : numberish(byName('price')) ? 'price' : undefined;
  if (subtitle) {
    card.subtitle = subtitle;
    const f = byName(subtitle);
    if (numberish(f) && /price|precio/i.test(subtitle)) {
      card.subtitleFormat = 'currency';
      card.emptySubtitle = 'Consultar';
    } else if (f?.type === 'date') card.subtitleFormat = 'date';
    else card.subtitleFormat = 'text';
  }

  const imageField = fields.find((f) => f.type === 'image_list') ?? fields.find((f) => f.type === 'image');
  if (imageField) card.image = imageField.name;

  const chips = isStr(c.chipsField) ? c.chipsField : isStr(c.badgeField) ? c.badgeField : byName('category')?.type === 'tags' ? 'category' : undefined;
  if (chips) card.chips = chips;

  const badges: Obj[] = [];
  const carousel = byName('carousel');
  if (carousel?.type === 'select' && Array.isArray(carousel.options)) {
    const map: Record<string, string> = {};
    for (const o of carousel.options) if (isObj(o) && isStr(o.value) && o.value !== '' && isStr(o.label)) map[o.value] = o.label;
    if (Object.keys(map).length) badges.push({ field: 'carousel', map });
  }
  if (byName('stock')?.type === 'boolean') badges.push({ field: 'stock', equals: false, label: 'Sin stock', tone: 'muted' });
  if (badges.length) card.badges = badges;

  if (byName('hidden')?.type === 'boolean') card.flags = { hidden: 'hidden' };
  return card;
}
