/**
 * Funciones puras del protocolo por ítem (sin I/O). Las usa `d1.ts`; se exportan para que el sitio y
 * los tests las reutilicen. Reglas: docs/diseno-d1.md §1.4 (copiadas de la lógica actual del sitio de
 * referencia: plan de productos, plan del documento y sincronización).
 */
import { CmsValidationError } from './errors';
import type { D1ItemMapper, ItemConflict, ItemSyncStats } from './types';

/**
 * Copia exacta del hash del sitio de referencia: FNV-1a 32 bits sobre JSON con claves ordenadas
 * (`localeCompare`), resultado en base36. Debe coincidir byte a byte (vectores dorados en los tests):
 * los borradores del panel guardan estos valores en localStorage.
 */
export function stableHash(value: unknown): string {
  const json = JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
  let h = 0x811c9dc5;
  // JSON.stringify(undefined) es undefined: el sitio lanzaría; acá se trata como cadena vacía.
  const s = json ?? '';
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Lanza `CmsValidationError` con un detalle `ID duplicado: <id>` por cada id repetido (texto del sitio). */
export function assertUniqueIds<Item>(mapper: Pick<D1ItemMapper<Item, unknown>, 'id'>, items: Item[]): void {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const x of items) {
    const id = mapper.id(x);
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  if (dup.size) throw new CmsValidationError('Hay ítems con ID duplicado', [...dup].map((id) => `ID duplicado: ${id}`));
}

export interface ItemSyncPlan<Item> {
  /** Ítems a escribir (altas + modificaciones), ya pasados por `mapper.prepare`. */
  write: Item[];
  /** Ids a mandar a la papelera (`mapper.removeStatements`). */
  remove: string[];
  /** Ids enviados que quedan con lo del panel (todos los entrantes menos `keepServer`); de estos salen los `revs`. */
  sent: string[];
  /** Ids entrantes que no se reescriben (cambiaron en el servidor y el panel no los tocó, o ya no están activos). */
  keepServer: string[];
  conflicts: ItemConflict[];
  stats: ItemSyncStats;
}

/**
 * Reglas de la sección 1.4 del diseño. Base = `knownItems.get(id)`, actual = rev guardado:
 * - no está activo en el servidor y el panel lo conocía → no se reescribe (`trashedElsewhere`, keepServer);
 * - entrante == actual (sin `forceWrite`), o base == actual → se aplica;
 * - base (no vacía) == entrante sin `forceWrite` → se conserva el del servidor (`keptServer`);
 * - si no → conflicto `edited`;
 * - activo, no vino en la lista, base conocida y distinta de la actual → conflicto `deleted`.
 * Sin `knownItems` (modo clásico): sin conflictos ni keepServer; los faltantes van todos a la papelera.
 * Los conflictos se reportan siempre; quien llama decide (`force`) si los ignora: el plan ya incluye en
 * `write`/`remove` lo que se escribiría con `force` (como el sitio).
 */
export function planItemSync<Item, Stored>(args: {
  mapper: D1ItemMapper<Item, Stored>;
  /** Guardados. Solo cuentan los activos (`mapper.isActive`); el resto se ignora. */
  stored: Stored[];
  incoming: Item[];
  knownItems?: Map<string, string>;
  now: number;
}): ItemSyncPlan<Item> {
  const { mapper, incoming, knownItems, now } = args;
  assertUniqueIds(mapper, incoming);
  const rev = (x: Item | Stored) => stableHash(mapper.editable(x));
  const current = args.stored.filter((s) => mapper.isActive(s));
  const currentById = new Map(current.map((s) => [mapper.id(s), s]));
  const conflicts: ItemConflict[] = [];
  const keepServer = new Set<string>();
  let trashedElsewhere = 0;

  const prepared = incoming.map((raw) => {
    const id = mapper.id(raw);
    const stored = currentById.get(id);
    return { id, stored, ...mapper.prepare(raw, stored, now) };
  });

  if (knownItems) {
    for (const p of prepared) {
      const base = knownItems.get(p.id);
      if (!p.stored) {
        if (base !== undefined) {
          keepServer.add(p.id);
          trashedElsewhere++;
        }
        continue;
      }
      const storedRev = rev(p.stored);
      const incomingRev = rev(p.item);
      if (!p.forceWrite && incomingRev === storedRev) continue;
      if (base === storedRev) continue;
      if (base && !p.forceWrite && incomingRev === base) {
        keepServer.add(p.id);
        continue;
      }
      conflicts.push({ id: p.id, name: mapper.name(p.stored), reason: 'edited' });
    }
  }

  const incomingIds = new Set(prepared.map((p) => p.id));
  if (knownItems) {
    for (const s of current) {
      const id = mapper.id(s);
      const base = knownItems.get(id);
      if (incomingIds.has(id) || base === undefined || base === rev(s)) continue;
      conflicts.push({ id, name: mapper.name(s), reason: 'deleted' });
    }
  }

  const kept = prepared.filter((p) => !keepServer.has(p.id));
  const write = kept.filter((p) => !p.stored || p.forceWrite || rev(p.stored) !== rev(p.item));
  const missing = current.map((s) => mapper.id(s)).filter((id) => !incomingIds.has(id));
  const remove = missing.filter((id) => !knownItems || knownItems.has(id));

  return {
    write: write.map((p) => p.item),
    remove,
    sent: kept.map((p) => p.id),
    keepServer: [...keepServer],
    conflicts,
    stats: {
      created: write.filter((p) => !p.stored).length,
      updated: write.filter((p) => p.stored).length,
      deleted: remove.length,
      unchanged: kept.length - write.length,
      preserved: missing.length - remove.length,
      keptServer: keepServer.size - trashedElsewhere,
      trashedElsewhere,
    },
  };
}

export type DataSyncAction = 'apply' | 'skip' | 'conflict';

/**
 * apply (entrante == actual o base == actual), skip (entrante == base: el panel no lo tocó y cambió en
 * el servidor), conflict. Sin base (`knownDataRev` ausente) => apply (modo clásico).
 */
export function planDataSync(args: { currentRev: string; incomingRev: string; knownDataRev?: string }): DataSyncAction {
  const { currentRev, incomingRev, knownDataRev } = args;
  if (knownDataRev === undefined) return 'apply';
  if (incomingRev === currentRev || knownDataRev === currentRev) return 'apply';
  if (incomingRev === knownDataRev) return 'skip';
  return 'conflict';
}
