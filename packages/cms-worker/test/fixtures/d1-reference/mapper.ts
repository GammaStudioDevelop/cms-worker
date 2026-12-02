/**
 * Fixture de contrato (paso 0): mapper de REFERENCIA para el esquema de `migrations/0001_schema.sql`.
 * Escrito para los tests (no copia código de ningún sitio). Lo usan A (integración) y B (adaptador).
 * No tocar sin coordinar (ver docs/diseno-d1.md, "Contrato congelado").
 *
 * Formato del panel de un ítem (`toPanel`):
 *   { id, name, description, price, originalPrice?, category: string[], images: string[], stock,
 *     hidden, priority, publishedAt (ISO), expiresAt (ISO | null), deletedAt?, deletedReason?, ...attributes }
 * Documento (`D1DataMapper`): { website, promotions, lifecycle, categories: RefCategory[] }.
 *   - website/promotions/categories son la parte "estática" (cambian => deployNeeded).
 *   - lifecycle no redeploya (cambia => settingsChanged).
 *
 * Patrón de escritura: cada sentencia recibe UN parámetro JSON expandido con json_each (número
 * constante de sentencias por guardado, como el sitio real).
 */
import { CmsValidationError } from '../../../src/storage/errors';
import type { D1DataMapper, D1ItemMapper, ItemSaveContext, SiteData } from '../../../src/storage/types';

export const REF_SETTINGS_TABLE = 'site_settings';
export const REF_DEPLOY_STATUS_KEY = 'deploy_status';
export const REF_DOC_KEYS = ['website', 'promotions', 'lifecycle'] as const;
const STATIC_KEYS = ['website', 'promotions', 'categories'] as const;
const DAY_MS = 86_400_000;
const DEFAULT_EXPIRY_DAYS = 90;
const IMAGE_PATH = '/images/';

export interface RefImage {
  url: string;
  r2Key: string | null;
}

/** Ítem normalizado (lo que se escribe). */
export interface RefItem {
  id: string;
  name: string;
  description: string;
  price: number;
  originalPrice: number | null;
  inStock: boolean;
  hidden: boolean;
  priority: number;
  attributes: Record<string, unknown>;
  images: RefImage[];
  categories: string[];
  /** epoch ms; null = el servidor decide (alta: now). */
  publishedAt: number | null;
  /** epoch ms; null = el servidor decide. No nulo = override manual (forceWrite). */
  expiresAt: number | null;
}

/** Fila guardada (con campos del servidor). */
export interface RefStored extends Omit<RefItem, 'publishedAt' | 'expiresAt'> {
  publishedAt: number;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  deletedReason: 'manual' | 'expired' | null;
}

export interface RefCategory {
  id: number;
  name: string;
  parentId: number | null;
  position: number;
  isFilter: boolean;
  inMenu: boolean;
}

const KNOWN_PANEL_FIELDS = new Set([
  'id', 'name', 'description', 'price', 'originalPrice', 'category', 'images', 'stock', 'hidden', 'priority',
  'publishedAt', 'expiresAt', 'deletedAt', 'deletedReason', '_rev',
]);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function toMs(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const ms = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(ms) ? ms : NaN;
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** JSON con claves ordenadas (solo para comparar dentro del mapper; el rev lo calcula la librería). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

function imageFromUrl(raw: unknown, ctx: ItemSaveContext): RefImage | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const url = raw.trim();
  try {
    const u = new URL(url, ctx.imageOrigin);
    const own = ctx.ownHosts.includes(u.host);
    if (own && u.pathname.startsWith(IMAGE_PATH)) {
      const key = decodeURIComponent(u.pathname.slice(1));
      return { url: `${ctx.imageOrigin}${u.pathname}`, r2Key: key };
    }
    return { url: u.toString(), r2Key: null };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------- ítems

function refToPanel(s: RefStored): Record<string, unknown> {
  return {
    ...s.attributes,
    id: s.id,
    name: s.name,
    description: s.description,
    price: s.price,
    ...(s.originalPrice !== null ? { originalPrice: s.originalPrice } : {}),
    category: s.categories,
    images: s.images.map((i) => i.url),
    stock: s.inStock,
    hidden: s.hidden,
    priority: s.priority,
    publishedAt: iso(s.publishedAt),
    expiresAt: iso(s.expiresAt),
    ...(s.deletedAt !== null ? { deletedAt: iso(s.deletedAt), deletedReason: s.deletedReason } : {}),
  };
}

export function createReferenceItemMapper(): D1ItemMapper<RefItem, RefStored> {
  return {
    collection: 'products',

    id: (x) => x.id,
    name: (s) => s.name,

    normalize(raw, ctx) {
      const details: string[] = [];
      const out: RefItem[] = [];
      const seen = new Set<string>();
      raw.forEach((p, i) => {
        const at = `products[${i}]`;
        if (!isObj(p)) {
          details.push(`${at}: debe ser un objeto`);
          return;
        }
        const id = typeof p.id === 'string' ? p.id.trim() : typeof p.id === 'number' ? String(p.id) : '';
        if (!id) details.push(`${at}: falta id`);
        else if (seen.has(id)) details.push(`${at}: id repetido "${id}"`);
        seen.add(id);
        const name = typeof p.name === 'string' ? p.name.trim() : '';
        if (!name) details.push(`${at}: falta name`);
        const price = Number(p.price ?? 0);
        if (!Number.isInteger(price) || price < 0) details.push(`${at}: price debe ser un entero >= 0`);
        const op = p.originalPrice === undefined || p.originalPrice === null || p.originalPrice === '' ? null : Number(p.originalPrice);
        if (op !== null && (!Number.isInteger(op) || op < 0)) details.push(`${at}: originalPrice inválido`);
        const publishedAt = toMs(p.publishedAt);
        const expiresAt = toMs(p.expiresAt);
        if (Number.isNaN(publishedAt)) details.push(`${at}: publishedAt inválida`);
        if (Number.isNaN(expiresAt)) details.push(`${at}: expiresAt inválida`);
        const images = (Array.isArray(p.images) ? p.images : []).map((u) => imageFromUrl(u, ctx)).filter((x): x is RefImage => x !== null);
        const categories = (Array.isArray(p.category) ? p.category : [])
          .filter((c): c is string => typeof c === 'string' && c.trim() !== '')
          .map((c) => c.trim());
        const attributes: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(p)) if (!KNOWN_PANEL_FIELDS.has(k)) attributes[k] = v;
        out.push({
          id,
          name,
          description: typeof p.description === 'string' ? p.description : '',
          price,
          originalPrice: op,
          inStock: p.stock !== false,
          hidden: p.hidden === true,
          priority: Number.isInteger(p.priority) ? (p.priority as number) : 0,
          attributes,
          images,
          categories: [...new Set(categories)],
          publishedAt,
          expiresAt,
        });
      });
      if (details.length) throw new CmsValidationError('Hay productos inválidos', details);
      return out;
    },

    async load(db, ids) {
      const where = ids ? 'p.id IN (SELECT value FROM json_each(?1))' : 'p.deleted_at IS NULL';
      const bind = ids ? [JSON.stringify(ids)] : [];
      const [rows, imgs, cats] = await db.batch<Record<string, unknown>>([
        db.prepare(`SELECT p.* FROM products p WHERE ${where} ORDER BY p.created_at DESC, p.id DESC`).bind(...bind),
        db
          .prepare(`SELECT i.product_id, i.url, i.r2_key FROM product_images i JOIN products p ON p.id = i.product_id WHERE ${where} ORDER BY i.product_id, i.position`)
          .bind(...bind),
        db
          .prepare(
            `SELECT pc.product_id, c.name FROM product_categories pc JOIN categories c ON c.id = pc.category_id JOIN products p ON p.id = pc.product_id WHERE ${where} ORDER BY pc.product_id, pc.position`,
          )
          .bind(...bind),
      ]);
      const imagesBy = new Map<string, RefImage[]>();
      for (const r of imgs!.results) {
        const list = imagesBy.get(String(r.product_id)) ?? [];
        list.push({ url: String(r.url), r2Key: r.r2_key === null ? null : String(r.r2_key) });
        imagesBy.set(String(r.product_id), list);
      }
      const catsBy = new Map<string, string[]>();
      for (const r of cats!.results) {
        const list = catsBy.get(String(r.product_id)) ?? [];
        list.push(String(r.name));
        catsBy.set(String(r.product_id), list);
      }
      return rows!.results.map((r): RefStored => ({
        id: String(r.id),
        name: String(r.name),
        description: String(r.description ?? ''),
        price: Number(r.price),
        originalPrice: r.original_price === null ? null : Number(r.original_price),
        inStock: Number(r.in_stock) === 1,
        hidden: Number(r.hidden) === 1,
        priority: Number(r.priority),
        attributes: JSON.parse(String(r.attributes ?? '{}')) as Record<string, unknown>,
        images: imagesBy.get(String(r.id)) ?? [],
        categories: catsBy.get(String(r.id)) ?? [],
        createdAt: Number(r.created_at),
        updatedAt: Number(r.updated_at),
        publishedAt: Number(r.published_at),
        expiresAt: r.expires_at === null ? null : Number(r.expires_at),
        deletedAt: r.deleted_at === null ? null : Number(r.deleted_at),
        deletedReason: (r.deleted_reason as RefStored['deletedReason']) ?? null,
      }));
    },

    isActive: (s) => s.deletedAt === null,

    editable: (x) => ({
      id: x.id,
      name: x.name,
      description: x.description,
      price: x.price,
      originalPrice: x.originalPrice,
      inStock: x.inStock,
      hidden: x.hidden,
      priority: x.priority,
      images: x.images.map((i) => ({ url: i.url, r2Key: i.r2Key })),
      categories: x.categories,
      attributes: x.attributes,
      publishedAt: x.publishedAt,
    }),

    prepare(item, stored, now) {
      const publishedAt = item.publishedAt ?? stored?.publishedAt ?? now;
      const forceWrite = item.expiresAt !== null;
      const expiresAt = item.expiresAt ?? stored?.expiresAt ?? publishedAt + DEFAULT_EXPIRY_DAYS * DAY_MS;
      return { item: { ...item, publishedAt, expiresAt }, forceWrite };
    },

    toPanel: refToPanel,

    async upsertStatements(db, items, now) {
      if (items.length === 0) return [];
      const payload = JSON.stringify(
        items.map((x) => ({
          ...x,
          inStock: x.inStock ? 1 : 0,
          hidden: x.hidden ? 1 : 0,
          attributes: JSON.stringify(x.attributes),
          taxonomy: x.categories.join(' '),
        })),
      );
      return [
        db
          .prepare(
            `INSERT INTO products (id, name, description, price, original_price, in_stock, hidden, priority, attributes,
               created_at, updated_at, published_at, expires_at, deleted_at, deleted_reason)
             SELECT j.value->>'id', j.value->>'name', j.value->>'description', j.value->>'price', j.value->>'originalPrice',
               j.value->>'inStock', j.value->>'hidden', j.value->>'priority', j.value->>'attributes',
               ?2, ?2, j.value->>'publishedAt', j.value->>'expiresAt', NULL, NULL
             FROM json_each(?1) j WHERE true
             ON CONFLICT (id) DO UPDATE SET
               name = excluded.name, description = excluded.description, price = excluded.price,
               original_price = excluded.original_price, in_stock = excluded.in_stock, hidden = excluded.hidden,
               priority = excluded.priority, attributes = excluded.attributes, updated_at = excluded.updated_at,
               published_at = excluded.published_at, expires_at = excluded.expires_at,
               deleted_at = NULL, deleted_reason = NULL`,
          )
          .bind(payload, now),
        db.prepare(`DELETE FROM product_images WHERE product_id IN (SELECT value->>'id' FROM json_each(?1))`).bind(payload),
        db
          .prepare(
            `INSERT INTO product_images (product_id, position, url, r2_key)
             SELECT p.value->>'id', i.key, i.value->>'url', i.value->>'r2Key'
             FROM json_each(?1) p, json_each(p.value, '$.images') i`,
          )
          .bind(payload),
        db.prepare(`DELETE FROM product_categories WHERE product_id IN (SELECT value->>'id' FROM json_each(?1))`).bind(payload),
        db
          .prepare(
            `INSERT INTO product_categories (product_id, category_id, position)
             SELECT p.value->>'id', c.id, n.key
             FROM json_each(?1) p, json_each(p.value, '$.categories') n
             JOIN categories c ON c.name = n.value`,
          )
          .bind(payload),
        db.prepare(`DELETE FROM products_fts WHERE product_id IN (SELECT value->>'id' FROM json_each(?1))`).bind(payload),
        db
          .prepare(
            `INSERT INTO products_fts (product_id, name, description, taxonomy)
             SELECT j.value->>'id', j.value->>'name', j.value->>'description', j.value->>'taxonomy' FROM json_each(?1) j`,
          )
          .bind(payload),
      ];
    },

    removeStatements(db, ids, now) {
      if (ids.length === 0) return [];
      return [
        db
          .prepare(
            `UPDATE products SET deleted_at = ?2, deleted_reason = 'manual', updated_at = ?2
             WHERE id IN (SELECT value FROM json_each(?1)) AND deleted_at IS NULL`,
          )
          .bind(JSON.stringify(ids), now),
      ];
    },

    cleanupStatements: (db) => [
      db.prepare(`DELETE FROM products_fts WHERE product_id IN (SELECT id FROM products WHERE deleted_at IS NOT NULL)`),
    ],

    async referencedImageKeys(db) {
      const { results } = await db
        .prepare(`SELECT DISTINCT r2_key FROM product_images WHERE r2_key IS NOT NULL`)
        .all<{ r2_key: string }>();
      return new Set(results.map((r) => r.r2_key));
    },

    publicView(s) {
      const { deletedAt: _d, deletedReason: _r, ...rest } = refToPanel(s);
      return rest;
    },

    versionColumn: { table: 'products', id: 'id', column: 'updated_at' },
  };
}

// ---------------------------------------------------------------------------- documento

function readCategories(raw: unknown, details: string[]): RefCategory[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    details.push('categories debe ser un array');
    return [];
  }
  const out: RefCategory[] = [];
  const ids = new Set<number>();
  const names = new Set<string>();
  raw.forEach((c, i) => {
    if (!isObj(c) || !Number.isInteger(c.id) || typeof c.name !== 'string' || !c.name.trim()) {
      details.push(`categories[${i}]: requiere id entero y name`);
      return;
    }
    const id = c.id as number;
    const name = c.name.trim();
    if (ids.has(id)) details.push(`categories[${i}]: id repetido ${id}`);
    if (names.has(name.toLowerCase())) details.push(`categories[${i}]: nombre repetido "${name}"`);
    ids.add(id);
    names.add(name.toLowerCase());
    out.push({
      id,
      name,
      parentId: Number.isInteger(c.parentId) ? (c.parentId as number) : null,
      position: Number.isInteger(c.position) ? (c.position as number) : i,
      isFilter: c.isFilter === true,
      inMenu: c.inMenu === true,
    });
  });
  for (const c of out) if (c.parentId !== null && !ids.has(c.parentId)) details.push(`categories: padre inexistente ${c.parentId}`);
  return out;
}

async function loadDoc(db: D1Database): Promise<SiteData> {
  const [settings, cats] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT key, value FROM ${REF_SETTINGS_TABLE} WHERE key IN ('website', 'promotions', 'lifecycle')`),
    db.prepare(`SELECT id, name, parent_id, position, is_filter, in_menu FROM categories ORDER BY position, id`),
  ]);
  const doc: SiteData = { website: {}, promotions: {}, lifecycle: {} };
  for (const r of settings!.results) doc[String(r.key)] = JSON.parse(String(r.value)) as unknown;
  doc.categories = cats!.results.map(
    (r): RefCategory => ({
      id: Number(r.id),
      name: String(r.name),
      parentId: r.parent_id === null ? null : Number(r.parent_id),
      position: Number(r.position),
      isFilter: Number(r.is_filter) === 1,
      inMenu: Number(r.in_menu) === 1,
    }),
  );
  return doc;
}

export function createReferenceDataMapper(): D1DataMapper {
  return {
    load: loadDoc,

    async plan(db, data, now) {
      const details: string[] = [];
      for (const k of REF_DOC_KEYS) if (data[k] !== undefined && !isObj(data[k])) details.push(`${k} debe ser un objeto`);
      const categories = readCategories(data.categories, details);
      if (details.length) throw new CmsValidationError('El documento del sitio es inválido', details);

      const current = await loadDoc(db);
      const next: SiteData = { ...current };
      for (const k of REF_DOC_KEYS) if (data[k] !== undefined) next[k] = data[k];
      if (data.categories !== undefined) next.categories = categories;

      const changedKeys = [...REF_DOC_KEYS, 'categories' as const].filter((k) => canonical(next[k]) !== canonical(current[k]));
      const statements: D1PreparedStatement[] = [];
      for (const k of REF_DOC_KEYS) {
        if (!changedKeys.includes(k)) continue;
        statements.push(
          db
            .prepare(
              `INSERT INTO ${REF_SETTINGS_TABLE} (key, value, updated_at) VALUES (?1, ?2, ?3)
               ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            )
            .bind(k, JSON.stringify(next[k]), now),
        );
      }
      if (changedKeys.includes('categories')) {
        const payload = JSON.stringify(categories.map((c) => ({ ...c, isFilter: c.isFilter ? 1 : 0, inMenu: c.inMenu ? 1 : 0 })));
        statements.push(
          // Primero se sueltan los padres (evita violar la FK al borrar/reordenar).
          db.prepare(`UPDATE categories SET parent_id = NULL`),
          db.prepare(`DELETE FROM categories WHERE id NOT IN (SELECT value->>'id' FROM json_each(?1))`).bind(payload),
          db
            .prepare(
              `INSERT INTO categories (id, name, parent_id, position, is_filter, in_menu)
               SELECT j.value->>'id', j.value->>'name', NULL, j.value->>'position', j.value->>'isFilter', j.value->>'inMenu'
               FROM json_each(?1) j WHERE true
               ON CONFLICT (id) DO UPDATE SET name = excluded.name, position = excluded.position,
                 is_filter = excluded.is_filter, in_menu = excluded.in_menu`,
            )
            .bind(payload),
          db
            .prepare(
              `UPDATE categories SET parent_id = (SELECT j.value->>'parentId' FROM json_each(?1) j WHERE j.value->>'id' = categories.id)`,
            )
            .bind(payload),
        );
      }
      return {
        statements,
        changed: changedKeys.length > 0,
        deployNeeded: changedKeys.some((k) => (STATIC_KEYS as readonly string[]).includes(k)),
        settingsChanged: changedKeys.includes('lifecycle'),
      };
    },

    versionQuery: {
      sql: `SELECT
        (SELECT ifnull(group_concat(key || ':' || updated_at, ','), '')
           FROM (SELECT key, updated_at FROM ${REF_SETTINGS_TABLE} WHERE key IN ('website', 'promotions', 'lifecycle') ORDER BY key))
        || '|' ||
        (SELECT ifnull(group_concat(id || ':' || name || ':' || ifnull(parent_id, '') || ':' || position || ':' || is_filter || ':' || in_menu, ','), '')
           FROM (SELECT * FROM categories ORDER BY id))
        AS v`,
    },
  };
}

/** Los dos mappers listos para `storage: { kind: 'd1', ...createReferenceMappers() }`. */
export function createReferenceMappers(): { items: D1ItemMapper<RefItem, RefStored>; data: D1DataMapper } {
  return { items: createReferenceItemMapper(), data: createReferenceDataMapper() };
}
