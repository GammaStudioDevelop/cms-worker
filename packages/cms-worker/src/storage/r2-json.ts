import type { CmsStorage, LoadResult, ProductsDoc, SaveInput, SaveResult, Settings, SiteData } from './types';

export interface R2JsonOptions {
  bucket: R2Bucket;
  /** Colecciones configuradas. `products` siempre se maneja; las demás van en `extra`. */
  collections: string[];
  /** Campos a quitar de la vista pública (req. 5). Default []. */
  internalFields: string[];
  /** Prefijo público de imágenes ('/images/' o '/media/'). */
  imagePrefix: string;
  /** Sella createdAt/updatedAt por ítem de `products` al guardar (default false). */
  stampDates?: boolean;
  /**
   * Hostnames propios (site.url, canonicalHost, ...). Las URLs absolutas de imagen solo cuentan si su host
   * está acá; las relativas ('/images/x') siempre. Sin esta lista, las absolutas se ignoran.
   */
  ownHosts?: string[];
  /** Default 'collapse-identical'. */
  duplicateIds?: 'allow' | 'collapse-identical' | 'reject';
}

/** Intentos máximos del CAS interno cuando el cliente no manda knownRev. */
const MAX_ATTEMPTS = 3;

export interface DuplicateIds {
  /** Ids repetidos cuyas copias son todas deep-equal. */
  identical: string[];
  /** Ids repetidos con contenido distinto entre copias. */
  conflicting: string[];
}

/** Función pura: detecta ids repetidos, separando copias idénticas de las que difieren. */
export function findDuplicateIds(items: readonly unknown[], idField = 'id'): DuplicateIds {
  const seen = new Map<string, { first: string; differs: boolean; count: number }>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const id = (item as Record<string, unknown>)[idField];
    if (id === undefined || id === null) continue;
    const k = String(id);
    const ser = stableStringify(item);
    const e = seen.get(k);
    if (!e) seen.set(k, { first: ser, differs: false, count: 1 });
    else {
      e.count++;
      if (e.first !== ser) e.differs = true;
    }
  }
  const out: DuplicateIds = { identical: [], conflicting: [] };
  for (const [id, e] of seen) if (e.count > 1) (e.differs ? out.conflicting : out.identical).push(id);
  return out;
}

function collapseIdentical(items: unknown[], idField = 'id'): unknown[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item || typeof item !== 'object') return true;
    const id = (item as Record<string, unknown>)[idField];
    if (id === undefined || id === null) return true;
    const k = String(id);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export const DATA_KEY = 'data/data.json';
export const SETTINGS_KEY = 'private/settings.json';
const collectionKey = (name: string): string => `data/${name}.json`;
const prevKey = (key: string): string => key.replace(/\.json$/, '.prev.json');

const JSON_META = { httpMetadata: { contentType: 'application/json' } } as const;

interface Slot {
  /** 'data' | nombre de colección. */
  name: string;
  key: string;
}

interface Read {
  doc: Record<string, unknown> | null;
  etag: string | null;
  raw: string | null;
}

/** JSON con claves ordenadas, para comparar ítems sin depender del orden de campos. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Réplica de un stampProductDates existente: createdAt se conserva, updatedAt solo
 * cambia si el contenido del ítem cambió. Muta `next`.
 */
export function stampDates(prev: ProductsDoc | null, next: ProductsDoc, collection = 'products', now = new Date().toISOString()): void {
  const prevItems = Array.isArray(prev?.[collection]) ? (prev![collection] as Record<string, unknown>[]) : [];
  const oldById = new Map(prevItems.map((p) => [String(p?.id), p]));
  const items = next[collection];
  if (!Array.isArray(items)) return;
  for (const product of items as Record<string, unknown>[]) {
    if (!product || typeof product !== 'object') continue;
    const old = oldById.get(String(product.id));
    if (!old) {
      product.createdAt = product.createdAt || now;
      product.updatedAt = now;
      continue;
    }
    const { createdAt: oldCreatedAt, updatedAt: oldUpdatedAt, ...oldContent } = old;
    const { createdAt: _c, updatedAt: _u, ...newContent } = product;
    const unchanged = stableStringify(oldContent) === stableStringify(newContent);
    if (oldCreatedAt) product.createdAt = oldCreatedAt;
    product.updatedAt = unchanged ? oldUpdatedAt : now;
    if (!product.updatedAt) delete product.updatedAt;
  }
}

/** Convierte un string (path o URL absoluta) bajo el prefijo de imágenes en su key de R2; null si no lo es. */
export function imageKeyFromString(value: string, imagePrefix: string, ownHosts: readonly string[] = []): string | null {
  const prefix = imagePrefix.startsWith('/') ? imagePrefix : `/${imagePrefix}`;
  let pathname: string;
  if (value.startsWith('/')) {
    pathname = value.split(/[?#]/)[0]!;
  } else if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      if (!ownHosts.some((h) => h.toLowerCase() === u.hostname.toLowerCase())) return null;
      pathname = u.pathname;
    } catch {
      return null;
    }
  } else {
    return null;
  }
  if (!pathname.startsWith(prefix)) return null;
  let key: string;
  try {
    key = decodeURIComponent(pathname.slice(1));
  } catch {
    return null;
  }
  return key.length > prefix.length - 1 && !key.includes('..') ? key : null;
}

function collectStrings(value: unknown, out: (s: string) => void): void {
  if (typeof value === 'string') out(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Storage R2 (data.json + products.json + colecciones extra). Cubre req. 5 (internalFields) y rev opcional con etag/onlyIf. */
export function createR2JsonStorage(options: R2JsonOptions): CmsStorage {
  const { bucket, internalFields, imagePrefix } = options;
  const ownHosts = options.ownHosts ?? [];
  const collections = options.collections.length ? options.collections : ['products'];
  const extraNames = collections.filter((c) => c !== 'products');
  const dataSlot: Slot = { name: 'data', key: DATA_KEY };
  const productsSlot: Slot = { name: 'products', key: collectionKey('products') };
  const extraSlots: Slot[] = extraNames.map((name) => ({ name, key: collectionKey(name) }));
  /** Orden fijo de los slots; el rev se arma en este orden. */
  const allSlots: Slot[] = [dataSlot, productsSlot, ...extraSlots];

  async function read(key: string): Promise<Read> {
    const obj = await bucket.get(key);
    if (!obj) return { doc: null, etag: null, raw: null };
    const raw = await obj.text();
    const parsed: unknown = JSON.parse(raw);
    return { doc: isPlainObject(parsed) ? parsed : null, etag: obj.etag, raw };
  }

  const composeRev = (reads: Map<string, Read>): string => allSlots.map((s) => reads.get(s.name)?.etag ?? '-').join('.');

  async function readAll(): Promise<Map<string, Read>> {
    const results = await Promise.all(allSlots.map(async (s) => [s.name, await read(s.key)] as const));
    return new Map(results);
  }

  function parseRev(rev: string): Map<string, string> | null {
    const parts = rev.split('.');
    if (parts.length !== allSlots.length) return null;
    return new Map(allSlots.map((s, i) => [s.name, parts[i]!]));
  }

  function stripInternal(doc: ProductsDoc, name: string): ProductsDoc {
    if (!internalFields.length) return doc;
    const items = doc[name];
    if (!Array.isArray(items)) return doc;
    return {
      ...doc,
      [name]: items.map((item) => {
        if (!isPlainObject(item)) return item;
        const copy = { ...item };
        for (const f of internalFields) delete copy[f];
        return copy;
      }),
    };
  }

  /** Keys de imágenes de los ítems de `old` cuyo id ya no está en `next`. */
  function collectRemovedImages(old: Record<string, unknown> | null, next: Record<string, unknown>, name: string, out: Set<string>): void {
    const oldItems = old?.[name];
    if (!Array.isArray(oldItems)) return;
    const nextItems = Array.isArray(next[name]) ? (next[name] as unknown[]) : [];
    const nextIds = new Set(nextItems.map((i) => (isPlainObject(i) && i.id != null ? String(i.id) : null)));
    for (const item of oldItems) {
      if (!isPlainObject(item) || item.id == null || nextIds.has(String(item.id))) continue;
      collectStrings(item, (str) => { const k = imageKeyFromString(str, imagePrefix, ownHosts); if (k) out.add(k); });
    }
  }

  return {
    async load(): Promise<LoadResult> {
      const reads = await readAll();
      const data = (reads.get('data')!.doc as SiteData | null) ?? null;
      const products = reads.get('products')!.doc;
      const extra: Record<string, ProductsDoc | null> = {};
      for (const s of extraSlots) extra[s.name] = reads.get(s.name)!.doc;
      return { data, products, extra, rev: composeRev(reads), source: data && products ? 'r2' : 'empty' };
    },

    async save(input: SaveInput): Promise<SaveResult> {
      const dupMode = options.duplicateIds ?? 'collapse-identical';
      const writes: { slot: Slot; doc: Record<string, unknown> }[] = [];
      if (input.data !== undefined) writes.push({ slot: dataSlot, doc: input.data });
      if (input.products !== undefined) writes.push({ slot: productsSlot, doc: input.products });
      for (const s of extraSlots) {
        const doc = input.extra?.[s.name];
        if (doc !== undefined) writes.push({ slot: s, doc });
      }

      // IDs duplicados por colección (no se toca `data`).
      if (dupMode !== 'allow') {
        for (const w of writes) {
          if (w.slot === dataSlot) continue;
          const items = w.doc[w.slot.name];
          if (!Array.isArray(items)) continue;
          const dup = findDuplicateIds(items);
          const bad = dupMode === 'reject' ? [...dup.conflicting, ...dup.identical] : dup.conflicting;
          if (bad.length) return { ok: false, duplicate: true, collection: w.slot.name, ids: bad };
          if (dup.identical.length) w.doc = { ...w.doc, [w.slot.name]: collapseIdentical(items) };
        }
      }

      const checkRev = input.knownRev !== undefined && !input.force;
      const known = checkRev ? parseRev(input.knownRev!) : null;
      const conflict = async (): Promise<SaveResult> => ({ ok: false, conflict: true, currentRev: composeRev(await readAll()) });
      if (checkRev && !known) return conflict();

      // L1: verificar los etags de TODOS los archivos involucrados antes de escribir cualquiera.
      if (checkRev) {
        const pre = await Promise.all(writes.map((w) => read(w.slot.key)));
        if (writes.some((w, i) => (pre[i]!.etag ?? '-') !== known!.get(w.slot.name))) return conflict();
      }

      const removedCandidates = new Set<string>();
      let written = false;

      for (const { slot, doc } of writes) {
        let done = false;
        for (let attempt = 0; attempt < MAX_ATTEMPTS && !done; attempt++) {
          const cur = await read(slot.key);
          if (checkRev && (cur.etag ?? '-') !== known!.get(slot.name)) return conflict();

          let toWrite: Record<string, unknown> = doc;
          if (options.stampDates && slot.name === 'products') {
            toWrite = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
            stampDates(cur.doc, toWrite);
          }
          // CAS: solo gana si el objeto sigue en la versión leída (o sigue sin existir).
          const onlyIf: R2Conditional = cur.etag ? { etagMatches: cur.etag } : { etagDoesNotMatch: '*' };
          const res = await bucket.put(slot.key, JSON.stringify(toWrite, null, 2), { ...JSON_META, onlyIf });
          if (res === null) {
            if (checkRev) return conflict();
            continue; // last-write-wins: se relee y se reintenta
          }
          done = true;
          written = true;
          // Backup de la versión exacta sobre la que ganó el put.
          if (cur.raw !== null) await bucket.put(prevKey(slot.key), cur.raw, JSON_META);
          if (slot !== dataSlot) collectRemovedImages(cur.doc, toWrite, slot.name, removedCandidates);
        }
        if (!done) return conflict();
      }

      const reads = await readAll();
      let removedImageKeys: string[] = [];
      if (removedCandidates.size) {
        const still = new Set<string>();
        for (const r of reads.values()) collectStrings(r.doc, (str) => { const k = imageKeyFromString(str, imagePrefix, ownHosts); if (k) still.add(k); });
        removedImageKeys = [...removedCandidates].filter((k) => !still.has(k));
      }
      return { ok: true, rev: composeRev(reads), written, removedImageKeys };
    },

    async publicData() {
      const reads = await readAll();
      const data = (reads.get('data')!.doc as SiteData | null) ?? null;
      const productsDoc = reads.get('products')!.doc;
      const products = productsDoc ? stripInternal(productsDoc, 'products') : null;
      const extra: Record<string, ProductsDoc | null> = {};
      for (const s of extraSlots) {
        const doc = reads.get(s.name)!.doc;
        extra[s.name] = doc ? stripInternal(doc, s.name) : null;
      }
      const source = reads.get('data')!.doc && productsDoc ? 'r2' : 'empty';
      return { data, products, extra, source } as const;
    },

    async getSettings(): Promise<Settings> {
      try {
        return (await read(SETTINGS_KEY)).doc ?? {};
      } catch {
        return {};
      }
    },

    async saveSettings(patch: Partial<Settings>): Promise<void> {
      let current: Settings = {};
      try {
        current = (await read(SETTINGS_KEY)).doc ?? {};
      } catch {
        current = {};
      }
      const merged: Record<string, unknown> = { ...current, ...patch };
      for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
      await bucket.put(SETTINGS_KEY, JSON.stringify(merged, null, 2), JSON_META);
    },

    async referencedImageKeys(): Promise<Set<string>> {
      const reads = await readAll();
      const keys = new Set<string>();
      for (const r of reads.values()) {
        collectStrings(r.doc, (s) => {
          const k = imageKeyFromString(s, imagePrefix, ownHosts);
          if (k) keys.add(k);
        });
      }
      return keys;
    },
  };
}
