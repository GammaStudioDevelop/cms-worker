/**
 * Lógica pura de las pestañas `collection` y `view`: filtros, búsqueda, orden, modelo de la tarjeta,
 * alta y duplicado. Sin DOM: el dibujo está en `views/collection.ts`.
 */
import type { CardBadge, CardConfig, CardDiscountRule, CollectionTab, FieldConfig, TabFilter, ViewFilter } from '../config/types.ts';
import { interpolateLabel } from './fields/options';
import type { FieldContext } from './fields/types';
import { formatCurrency, formatDate, todayISO } from './format';
import { deletePath, getPath, setPath, type Dict } from './paths';
import { nextId } from './sync';
import { daysLeft, defaultEnd, relativeDays, temporalState } from './temporal';
import { clone, entryNoun } from './viewKit';

export type Item = Dict;

/**
 * Ítem de la respuesta de `itemEndpoint` / `temporalEndpoints.extend`. El backend D1 responde `{ success, product }`
 * (GET, PUT y extend); `item` es el nombre genérico. Sin ninguna de las dos claves no hay ítem.
 */
export function pickItem(json: unknown): Item | null {
  if (!json || typeof json !== 'object') return null;
  const body = json as Record<string, unknown>;
  for (const key of ['product', 'item']) {
    const v = body[key];
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Item;
  }
  return null;
}
export type SortKey = '' | 'name-asc' | 'name-desc' | 'price-asc' | 'price-desc' | 'date-desc';

// --- Filtros ------------------------------------------------------------------------------------

/** `filter` de la pestaña. Un campo ausente cuenta como `false`/vacío (un producto sin `hidden` no está oculto). */
export function matchesFilter(item: Item, filter: TabFilter): boolean {
  const raw = getPath(item, filter.field);
  const value = (raw === undefined || raw === null) && 'equals' in filter && filter.equals === false ? false : raw;
  return 'equals' in filter ? value === filter.equals : filter.in.includes(value);
}

export function matchesViewFilter(item: Item, filter: ViewFilter, source: CollectionTab, data: unknown, today: string): boolean {
  if ('temporal' in filter) return temporalState(item, source.temporal, data, today) === filter.temporal;
  return matchesFilter(item, filter);
}

// --- Búsqueda -----------------------------------------------------------------------------------

function asText(value: unknown): string {
  if (Array.isArray(value)) return value.map(asText).join(' ');
  if (value === null || value === undefined || typeof value === 'object') return '';
  return String(value);
}

/** Campos donde busca el buscador: `searchFields` (o título y categoría de la tarjeta) más el id. */
export function searchFieldsOf(tab: CollectionTab): string[] {
  const base = tab.searchFields.length ? tab.searchFields : [tab.card.title, tab.card.chips].filter((f): f is string => Boolean(f));
  return [...new Set([...base, 'id'])];
}

/** Subcadena sin distinguir mayúsculas (sin normalizar tildes, como el panel actual). */
export function matchesQuery(item: Item, query: string, fields: readonly string[]): boolean {
  const q = query.toLowerCase().trim();
  if (!q) return true;
  return fields.some((f) => asText(getPath(item, f)).toLowerCase().includes(q));
}

// --- Categorías y destacados --------------------------------------------------------------------

export const NO_CATEGORY = '__sin_categoria__';

export function categoriesOf(item: Item, field: string): string[] {
  const v = getPath(item, field);
  return (Array.isArray(v) ? v : [v]).filter((c) => c !== undefined && c !== null && c !== '').map(String);
}

/** Campo del filtro de categoría: el de los chips de la tarjeta o `category`. */
export function categoryFieldOf(tab: CollectionTab): string {
  return tab.card.chips || 'category';
}

/** Campo del filtro "Destacados": `carousel` o `featured`, el que tenga la colección. */
export function featuredFieldOf(tab: CollectionTab): string | null {
  return ['carousel', 'featured'].find((name) => tab.fields.some((f) => f.name === name)) ?? null;
}

export interface CategoryOption {
  value: string;
  label: string;
  count: number;
}

/** Categorías con su cantidad: primero las de `data.filters` (orden del sitio) y luego las que solo están en los ítems. */
export function categoryOptions(items: Item[], field: string, known: unknown): { options: CategoryOption[]; uncategorized: number } {
  const counts = new Map<string, number>();
  let uncategorized = 0;
  for (const item of items) {
    const cats = categoriesOf(item, field);
    if (!cats.length) uncategorized++;
    for (const c of cats) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const order = Array.isArray(known) ? known.filter((k) => typeof k === 'string') : [];
  const names = [...order, ...[...counts.keys()].filter((c) => !order.includes(c)).sort((a, b) => a.localeCompare(b, 'es'))];
  return { options: names.map((name) => ({ value: name, label: name, count: counts.get(name) ?? 0 })), uncategorized };
}

export interface GridFilters {
  query: string;
  category: string;
  featuredOnly: boolean;
}

export function applyGridFilters(items: Item[], tab: CollectionTab, f: GridFilters): Item[] {
  const catField = categoryFieldOf(tab);
  const featured = featuredFieldOf(tab);
  const fields = searchFieldsOf(tab);
  return items.filter((item) => {
    if (f.featuredOnly && featured && !getPath(item, featured)) return false;
    if (f.category) {
      const cats = categoriesOf(item, catField);
      if (f.category === NO_CATEGORY ? cats.length > 0 : !cats.includes(f.category)) return false;
    }
    return matchesQuery(item, f.query, fields);
  });
}

// --- Orden --------------------------------------------------------------------------------------

export interface SortOption {
  value: SortKey;
  label: string;
}

/** Órdenes disponibles según lo que muestra la tarjeta ('' = orden de la lista, el del sitio). */
export function sortOptionsOf(tab: CollectionTab): SortOption[] {
  const out: SortOption[] = [
    { value: '', label: 'Orden del sitio' },
    { value: 'name-asc', label: 'Nombre (A a Z)' },
    { value: 'name-desc', label: 'Nombre (Z a A)' },
  ];
  if (tab.card.subtitle && tab.card.subtitleFormat === 'currency') {
    out.push({ value: 'price-asc', label: 'Precio: menor a mayor' }, { value: 'price-desc', label: 'Precio: mayor a menor' });
  }
  if (tab.card.dates?.length) out.push({ value: 'date-desc', label: 'Más recientes' });
  return out;
}

export function sortItems(items: Item[], key: SortKey, tab: CollectionTab): Item[] {
  if (!key) return items;
  const title = (i: Item) => asText(getPath(i, tab.card.title)).toLowerCase();
  const price = (i: Item) => {
    const n = Number(getPath(i, tab.card.subtitle ?? ''));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const date = (i: Item) => asText(getPath(i, tab.card.dates?.[0] ?? ''));
  const list = [...items];
  if (key === 'name-asc') list.sort((a, b) => title(a).localeCompare(title(b), 'es'));
  else if (key === 'name-desc') list.sort((a, b) => title(b).localeCompare(title(a), 'es'));
  else if (key === 'date-desc') list.sort((a, b) => date(b).localeCompare(date(a)));
  else {
    // Sin precio al final en ambos sentidos.
    const dir = key === 'price-asc' ? 1 : -1;
    list.sort((a, b) => {
      const pa = price(a);
      const pb = price(b);
      if (pa === null && pb === null) return 0;
      if (pa === null) return 1;
      if (pb === null) return -1;
      return (pa - pb) * dir;
    });
  }
  return list;
}

// --- Modelo de la tarjeta -----------------------------------------------------------------------

export type BadgeTone = NonNullable<CardBadge['tone']>;
export type BadgePosition = NonNullable<CardBadge['position']>;
export interface CardBadgeView {
  text: string;
  tone: BadgeTone;
  position: BadgePosition;
}

export interface CardModel {
  title: string;
  subtitle: string;
  /** URL sin resolver (la vista aplica `resolveImageUrl`). */
  image: string;
  chips: string[];
  badges: CardBadgeView[];
  /** Estados que atenúan la tarjeta (`Oculto`, ...). */
  flags: string[];
  dates: string;
  /** Precio con descuento (null = sin descuento). `subtitle` sigue siendo el precio original. */
  discount: CardDiscount | null;
}

export interface CardDiscount {
  original: string;
  final: string;
  percent: number;
  /** Texto para lectores de pantalla: "Precio: $135.000 (antes $180.000, 25% de descuento)". */
  label: string;
}

const firstOf = (v: unknown): string => {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === 'string' ? x : '';
};

/** Titulo del ítem según `card.title`. */
export function itemTitle(item: Item, tab: CollectionTab): string {
  return asText(getPath(item, tab.card.title)).trim();
}

function badgeText(badge: CardBadge, value: unknown, ctx: FieldContext): CardBadgeView | null {
  const tone: BadgeTone = badge.tone ?? 'accent';
  const position: BadgePosition = badge.position ?? 'top';
  // `{value}` = valor del propio campo (p. ej. "-{value}%" con el porcentaje de descuento).
  const view = (label: string): CardBadgeView => ({ text: interpolateLabel(label.replaceAll('{value}', asText(value).trim()), ctx), tone, position });
  if (badge.map) {
    if (value === undefined || value === null) return null;
    const hit = badge.map[String(value)];
    return hit ? view(hit) : null;
  }
  if ('equals' in badge && badge.equals !== undefined) {
    return value === badge.equals && badge.label ? view(badge.label) : null;
  }
  return value && badge.label ? view(badge.label) : null;
}

const positive = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Porcentaje de una regla para este ítem (null si no aplica). Las rutas `data.x.y` se leen de `ctx.getData()`. */
function discountPercent(item: Item, rule: CardDiscountRule, ctx: FieldContext): number | null {
  const raw = getPath(item, rule.field);
  let value: unknown = raw;
  if (rule.map) {
    if (raw === undefined || raw === null || !Object.prototype.hasOwnProperty.call(rule.map, String(raw))) return null;
    value = rule.map[String(raw)];
    if (typeof value === 'string' && value.startsWith('data.')) value = getPath(ctx.getData?.(), value.slice(5));
  }
  const pct = positive(value);
  return pct !== null && pct < 100 ? pct : null;
}

/**
 * Descuento de la tarjeta: la primera regla de `card.discount` con porcentaje válido (0 < pct < 100) y precio base
 * > 0 (`basePrice` o el campo de `card.subtitle`). Final = Math.round(base * (100 - pct) / 100), igual que la web pública.
 */
export function buildDiscount(item: Item, card: CardConfig, ctx: FieldContext = {}): CardDiscount | null {
  if (!card.discount) return null;
  const rules = Array.isArray(card.discount) ? card.discount : [card.discount];
  for (const rule of rules) {
    const pct = discountPercent(item, rule, ctx);
    if (pct === null) continue;
    const baseField = rule.basePrice && positive(getPath(item, rule.basePrice)) !== null ? rule.basePrice : card.subtitle;
    const base = baseField ? positive(getPath(item, baseField)) : null;
    if (base === null) continue;
    const original = formatCurrency(base);
    const final = formatCurrency(Math.round((base * (100 - pct)) / 100));
    return { original, final, percent: pct, label: `Precio: ${final} (antes ${original}, ${pct}% de descuento)` };
  }
  return null;
}

/** Precio para la cabecera del editor: el mismo de la tarjeta (con descuento si corresponde). */
export interface EditorPrice {
  price: string;
  discount: CardDiscount | null;
}

/** null si el ítem todavía no tiene precio (no se muestra nada en la cabecera). */
export function editorPrice(item: Item, tab: CollectionTab, ctx: FieldContext = {}): EditorPrice | null {
  const field = tab.card.subtitle;
  if (!field || !(Number(getPath(item, field)) > 0)) return null;
  return { price: formatCurrency(getPath(item, field)), discount: buildDiscount(item, tab.card, ctx) };
}

/**
 * Texto de `card.footer`: talles (`[{name, stock}]`) solo con stock, listas de textos unidas, texto o número tal cual.
 * Todo separado con " · ", como las fechas.
 */
function footerText(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((v) => (v && typeof v === 'object' ? ((v as Dict).stock === false ? '' : asText((v as Dict).name)) : asText(v)))
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' · ');
  }
  return value === undefined || value === null || typeof value === 'object' ? '' : asText(value).trim();
}

/** Datos para el aviso de vigencia de la tarjeta (pestañas temporales). */
export interface CardTemporal {
  data: unknown;
  today: string;
}

export function buildCard(item: Item, tab: CollectionTab, ctx: FieldContext = {}, temporal?: CardTemporal): CardModel {
  const card = tab.card;
  let subtitle = '';
  if (card.subtitle) {
    const raw = getPath(item, card.subtitle);
    const empty = raw === undefined || raw === null || raw === '' || (card.subtitleFormat === 'currency' && !(Number(raw) > 0));
    if (empty) subtitle = card.emptySubtitle ?? '';
    else if (card.subtitleFormat === 'currency') subtitle = formatCurrency(raw);
    else if (card.subtitleFormat === 'date') subtitle = formatDate(raw);
    else subtitle = asText(raw);
  }
  const chips = card.chips ? categoriesOf(item, card.chips) : [];
  const badges = (card.badges ?? [])
    .map((b) => badgeText(b, getPath(item, b.field), ctx))
    .filter((b): b is CardBadgeView => b !== null);
  if (temporal && tab.temporal) {
    const state = temporalState(item, tab.temporal, temporal.data, temporal.today);
    const left = daysLeft(item, tab.temporal, temporal.today);
    if (state === 'expired') badges.push({ text: 'Vencido', tone: 'danger', position: 'top' });
    else if (state === 'expiring' && left !== null) badges.push({ text: `Vence ${relativeDays(left)}`, tone: 'warning', position: 'top' });
  }
  const flags = Object.entries(card.flags ?? {})
    .filter(([, field]) => Boolean(getPath(item, field)))
    .map(([key]) => (key === 'hidden' ? 'Oculto' : key));
  let dates = '';
  if (card.dates?.length) {
    const parts = card.dates
      .map((name) => {
        const text = formatDate(getPath(item, name));
        if (!text) return '';
        const label = tab.fields.find((f) => f.name === name)?.label;
        return label ? `${label}: ${text}` : text;
      })
      .filter(Boolean);
    dates = parts.length ? parts.join(' · ') : 'Nuevo (sin guardar)';
  }
  const footer = card.footer ? footerText(getPath(item, card.footer)) : '';
  if (footer) dates = dates ? `${dates} · ${footer}` : footer;
  return {
    title: itemTitle(item, tab) || 'Sin título',
    subtitle,
    image: card.image ? firstOf(getPath(item, card.image)) : '',
    chips,
    badges,
    flags,
    dates,
    discount: buildDiscount(item, card, ctx),
  };
}

// --- Alta y duplicado ---------------------------------------------------------------------------

/** Valor inicial de un campo en un ítem nuevo (solo si el campo define `default`). */
function defaultOf(field: FieldConfig, today: string): unknown {
  if (field.default === undefined) return undefined;
  return field.type === 'date' && field.default === 'today' ? today : clone(field.default);
}

/** Objeto con los valores por defecto de los campos (sin el id). */
export function fieldDefaults(fields: readonly FieldConfig[], today: string = todayISO()): Item {
  const item: Item = {};
  for (const field of fields) {
    if (field.name === 'id') continue;
    const v = defaultOf(field, today);
    if (v !== undefined) setPath(item, field.name, v);
  }
  return item;
}

/** Ítem nuevo: defaults de los campos, id propio, fecha de inicio de la vigencia y valor que lo deja visible en esta pestaña. */
export function newItem(tab: CollectionTab, list: unknown[], today: string = todayISO(), data?: unknown): Item {
  const item = fieldDefaults(tab.fields, today);
  const temporal = tab.lifetime === 'temporal' ? tab.temporal : undefined;
  if (temporal?.startField && getPath(item, temporal.startField) === undefined) setPath(item, temporal.startField, today);
  if (temporal?.endField && getPath(item, temporal.endField) === undefined) {
    setPath(item, temporal.endField, defaultEnd(String(getPath(item, temporal.startField) ?? today).slice(0, 10), temporal, data));
  }
  if (tab.filter && 'equals' in tab.filter && getPath(item, tab.filter.field) === undefined) setPath(item, tab.filter.field, tab.filter.equals);
  item.id = nextId(list, tab.idStrategy);
  return item;
}

/** Copia de un ítem: id nuevo, sin `_rev` ni `omitFields`, título con sufijo y `reset` aplicado. */
export function duplicateItem(item: Item, tab: CollectionTab, list: unknown[], today: string = todayISO()): Item {
  const copy = clone(item);
  copy.id = nextId(list, tab.idStrategy);
  delete copy._rev;
  for (const field of tab.duplicate.omitFields) {
    deletePath(copy, field);
  }
  const titlePath = tab.card.title;
  const title = asText(getPath(copy, titlePath)).trim();
  setPath(copy, titlePath, `${title || entryNoun(tab.entryLabel)}${tab.duplicate.suffix}`);
  for (const [field, value] of Object.entries(tab.duplicate.reset)) setPath(copy, field, value === 'today' ? today : value);
  return copy;
}
