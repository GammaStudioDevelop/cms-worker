/**
 * Renombre / borrado en cascada genérico (diseño § 4).
 *
 * Un valor "referenciado" (categoría, marca, ...) vive en un origen (el árbol de categorías o una lista
 * de objetos) y otros ítems lo guardan por nombre en un campo. Al renombrar o borrar el origen, los
 * destinos declarados en la config (`cascade` / `referencedBy`: `{ tab, field }`) se actualizan en el lugar.
 *
 * - Destino: pestaña `collection` (ítems en `doc.collections[collection][listKey]`) u `object_list`
 *   (lista en `doc.data` bajo `rootKey`). El campo puede ser simple (string) o lista (string[]), se
 *   detecta por el valor guardado; admite rutas con puntos.
 * - Jerarquía: con `separator` (p. ej. " > ") el valor guardado es la ruta completa ("Muebles > Sillas");
 *   renombrar un nodo reescribe también los valores de sus descendientes (prefijo). Sin `separator`
 *   el valor es solo el nombre del nodo.
 * - La comparación ignora mayúsculas (como el panel D1 actual).
 * Las funciones mutan `store.doc` pero NO notifican: quien llama hace un único `store.notify()`.
 */
import { getPath, setPath, type Dict } from './paths';
import type { CmsConfig } from '../config/types.ts';
import type { CmsStore } from './store';

export interface CascadeTarget {
  tab: string;
  field: string;
  /** Separador de jerarquía del valor guardado (opcional). */
  separator?: string;
}

export interface CascadeContext {
  config: Pick<CmsConfig, 'tabs'>;
  store: CmsStore;
}

export interface CascadeResult {
  /** Ítems distintos modificados (suma de todos los destinos). */
  items: number;
  byTarget: { tab: string; field: string; items: number }[];
}

/** Ruta jerárquica del valor: `['Muebles', 'Sillas']` (la última posición es el valor renombrado). */
export type CascadePath = readonly string[];

const key = (s: unknown): string => String(s).trim().toLowerCase();

/** Valor tal como se guarda en el destino: la ruta unida con el separador, o solo el nombre. */
export function storedValue(path: CascadePath, separator?: string): string {
  return separator ? path.join(separator) : (path[path.length - 1] ?? '');
}

/** Ítems del destino (sin crear nada). Vacío si la pestaña no existe o no es collection/object_list. */
export function targetItems(ctx: CascadeContext, target: Pick<CascadeTarget, 'tab'>): Dict[] {
  const tab = ctx.config.tabs.find((t) => t.slug === target.tab);
  if (!tab) return [];
  let list: unknown;
  if (tab.type === 'collection') list = (ctx.store.doc.collections[tab.collection] as Dict | undefined)?.[tab.listKey];
  else if (tab.type === 'object_list') list = getPath(ctx.store.doc.data, tab.rootKey);
  else return [];
  return Array.isArray(list) ? (list.filter((i) => typeof i === 'object' && i !== null) as Dict[]) : [];
}

/** Cómo se relaciona un valor guardado con una referencia: igual, descendiente (prefijo + separador) o nada. */
function relation(value: string, ref: string, separator?: string): 'exact' | 'child' | null {
  const v = key(value);
  const r = key(ref);
  if (!r) return null;
  if (v === r) return 'exact';
  if (separator && v.startsWith(r + separator.toLowerCase())) return 'child';
  return null;
}

function usedBy(item: Dict, target: CascadeTarget, refs: string[], subtree: boolean): boolean {
  const raw = getPath(item, target.field);
  const values = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  return values.some((v) =>
    refs.some((r) => {
      const rel = relation(String(v), r, target.separator);
      return rel === 'exact' || (subtree && rel === 'child');
    }),
  );
}

/**
 * Cuántos ítems usan alguno de los valores (por destino y en total).
 * `subtree: true` cuenta también a los descendientes cuando hay separador.
 */
export function countUsage(ctx: CascadeContext, targets: readonly CascadeTarget[], paths: readonly CascadePath[], opts: { subtree?: boolean } = {}): CascadeResult {
  const byTarget = targets.map((t) => {
    const refs = paths.map((p) => storedValue(p, t.separator));
    const items = targetItems(ctx, t).filter((it) => usedBy(it, t, refs, opts.subtree === true)).length;
    return { tab: t.tab, field: t.field, items };
  });
  return { items: byTarget.reduce((n, t) => n + t.items, 0), byTarget };
}

function dedupe(list: unknown[]): unknown[] {
  const seen = new Set<string>();
  return list.filter((v) => {
    if (typeof v !== 'string') return true;
    const k = key(v);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Renombra `from` -> `to` (rutas) en los destinos. Con separador reescribe también los descendientes. */
export function renameInTargets(ctx: CascadeContext, targets: readonly CascadeTarget[], from: CascadePath, to: CascadePath): CascadeResult {
  const byTarget = targets.map((t) => {
    const oldRef = storedValue(from, t.separator);
    const newRef = storedValue(to, t.separator);
    let items = 0;
    const rewrite = (v: unknown): unknown => {
      if (typeof v !== 'string') return v;
      const rel = relation(v, oldRef, t.separator);
      if (rel === 'exact') return newRef;
      if (rel === 'child') return newRef + v.slice(oldRef.length);
      return v;
    };
    for (const item of targetItems(ctx, t)) {
      const raw = getPath(item, t.field);
      if (Array.isArray(raw)) {
        const mapped = raw.map(rewrite);
        if (mapped.some((v, i) => v !== raw[i])) {
          const next = dedupe(mapped);
          setPath(item, t.field, next);
          items++;
        }
      } else if (typeof raw === 'string') {
        const next = rewrite(raw);
        if (next !== raw) {
          setPath(item, t.field, next);
          items++;
        }
      }
    }
    return { tab: t.tab, field: t.field, items };
  });
  return { items: byTarget.reduce((n, t) => n + t.items, 0), byTarget };
}

/**
 * Borrado: `keep` deja los ítems como están (conservan la etiqueta); `remove` quita el valor
 * (lista: lo saca de la lista; campo simple: lo deja vacío). Con separador alcanza también a los descendientes.
 */
export function deleteInTargets(ctx: CascadeContext, targets: readonly CascadeTarget[], paths: readonly CascadePath[], mode: 'keep' | 'remove'): CascadeResult {
  if (mode === 'keep') return { items: 0, byTarget: targets.map((t) => ({ tab: t.tab, field: t.field, items: 0 })) };
  const byTarget = targets.map((t) => {
    const refs = paths.map((p) => storedValue(p, t.separator));
    const hit = (v: unknown) => typeof v === 'string' && refs.some((r) => relation(v, r, t.separator) !== null);
    let items = 0;
    for (const item of targetItems(ctx, t)) {
      const raw = getPath(item, t.field);
      if (Array.isArray(raw)) {
        const next = raw.filter((v) => !hit(v));
        if (next.length !== raw.length) {
          setPath(item, t.field, next);
          items++;
        }
      } else if (hit(raw)) {
        setPath(item, t.field, '');
        items++;
      }
    }
    return { tab: t.tab, field: t.field, items };
  });
  return { items: byTarget.reduce((n, t) => n + t.items, 0), byTarget };
}

/** Destinos de una pestaña `category_tree` (`cascade`) u `object_list` (`referencedBy`), con `separator` si lo trae. */
export function targetsOf(source: { cascade?: readonly object[]; referencedBy?: readonly object[] }): CascadeTarget[] {
  const raw = (source.cascade ?? source.referencedBy ?? []) as { tab?: unknown; field?: unknown; separator?: unknown }[];
  return raw
    .filter((r) => typeof r.tab === 'string' && typeof r.field === 'string')
    .map((r) => ({ tab: r.tab as string, field: r.field as string, ...(typeof r.separator === 'string' && r.separator ? { separator: r.separator } : {}) }));
}
