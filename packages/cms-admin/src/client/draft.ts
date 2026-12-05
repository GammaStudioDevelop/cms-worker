/**
 * Borrador en localStorage, con prefijo por sitio `cms:<site.id>:` (decisión P6).
 *
 * Claves:
 * - `cms:<id>:draft`    { v, doc: { data?, collections }, base, dirty, savedAt } (documento + base juntos:
 *                       con dos pestañas gana la última entera, nunca mezcladas).
 * - `cms:<id>:entry`    ítem abierto en el editor sin "Aplicar" (formato del editor; opaco acá).
 * - `cms:<id>:backup`   copia del borrador descartado al traer lo del servidor tras un conflicto.
 * - `cms:<id>:migrated` "1" cuando ya se intentó migrar las claves viejas `gamma_cms_*`.
 *
 * Autoguardado: cada edición programa una escritura a los 600 ms (como el panel D1 actual); remoto/guardado/sesión
 * escriben en el momento. El borrador NO publica nada: "Guardar" (sync.ts) es lo que publica.
 */
import {
  cloneBase,
  isPlainObject,
  type CmsStore,
  type CollectionRef,
  type Dict,
  type SyncBase,
} from './store';

export interface DraftDoc {
  data?: Dict;
  collections: Record<string, Dict>;
}

export interface DraftRecord {
  v: 1;
  doc: DraftDoc;
  base: SyncBase | null;
  dirty: boolean;
  savedAt: number;
}

export const DRAFT_VERSION = 1 as const;

export function draftKeys(siteId: string) {
  const p = `cms:${siteId}:`;
  return { draft: `${p}draft`, entry: `${p}entry`, backup: `${p}backup`, migrated: `${p}migrated` };
}

/** localStorage sin romper si no existe o está bloqueado. */
export function getStorage(storage?: Storage | null): Storage | null {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readJson(storage: Storage | null, key: string): unknown {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function parseBase(v: unknown): SyncBase | null {
  if (!isPlainObject(v)) return null;
  // Formato nuevo { rev, dataRev, items } o el del panel D1 actual { products: { id: rev }, dataRev }.
  const rawItems = isPlainObject(v.items) ? v.items : isPlainObject(v.products) ? v.products : {};
  const items: Record<string, string> = {};
  for (const [id, rev] of Object.entries(rawItems)) items[id] = typeof rev === 'string' ? rev : '';
  return {
    rev: typeof v.rev === 'string' ? v.rev : null,
    dataRev: typeof v.dataRev === 'string' ? v.dataRev : '',
    items,
  };
}

export function readDraft(siteId: string, storage?: Storage | null): DraftRecord | null {
  const v = readJson(getStorage(storage), draftKeys(siteId).draft);
  if (!isPlainObject(v) || !isPlainObject(v.doc)) return null;
  const doc: DraftDoc = { collections: {} };
  if (isPlainObject(v.doc.data)) doc.data = v.doc.data;
  if (isPlainObject(v.doc.collections)) {
    for (const [k, c] of Object.entries(v.doc.collections)) if (isPlainObject(c)) doc.collections[k] = c;
  }
  return {
    v: DRAFT_VERSION,
    doc,
    base: parseBase(v.base),
    dirty: v.dirty === true,
    savedAt: typeof v.savedAt === 'number' ? v.savedAt : 0,
  };
}

/** Escribe el borrador. false si no se pudo (cuota llena, storage bloqueado). */
export function writeDraft(siteId: string, record: Omit<DraftRecord, 'v' | 'savedAt'> & { savedAt?: number }, storage?: Storage | null): boolean {
  const s = getStorage(storage);
  if (!s) return false;
  try {
    const full: DraftRecord = { v: DRAFT_VERSION, savedAt: record.savedAt ?? Date.now(), doc: record.doc, base: record.base, dirty: record.dirty };
    s.setItem(draftKeys(siteId).draft, JSON.stringify(full));
    return true;
  } catch {
    return false;
  }
}

export function readEntry(siteId: string, storage?: Storage | null): unknown {
  return readJson(getStorage(storage), draftKeys(siteId).entry);
}

export function writeEntry(siteId: string, entry: unknown, storage?: Storage | null): boolean {
  const s = getStorage(storage);
  if (!s) return false;
  try {
    if (entry === null || entry === undefined) s.removeItem(draftKeys(siteId).entry);
    else s.setItem(draftKeys(siteId).entry, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

/** Borra borrador y editor abierto (después de "Restablecer" o al "Salir"). */
export function clearDraft(siteId: string, storage?: Storage | null): void {
  const s = getStorage(storage);
  if (!s) return;
  const k = draftKeys(siteId);
  try {
    s.removeItem(k.draft);
    s.removeItem(k.entry);
  } catch {
    // storage bloqueado: nada que limpiar
  }
}

/** Borra todo lo que el panel dejó en este navegador (borrador, editor abierto y respaldo). Para "Salir" en una compu compartida. */
export function clearAllLocal(siteId: string, storage?: Storage | null): void {
  const s = getStorage(storage);
  if (!s) return;
  const k = draftKeys(siteId);
  for (const key of [k.draft, k.entry, k.backup]) {
    try {
      s.removeItem(key);
    } catch {
      // storage bloqueado: nada que limpiar
    }
  }
}

/** Tras un guardado sin cambios pendientes: ya no hace falta ninguna copia del documento en el navegador. */
export function clearSavedCopies(siteId: string, storage?: Storage | null): void {
  const s = getStorage(storage);
  if (!s) return;
  const k = draftKeys(siteId);
  for (const key of [k.draft, k.backup]) {
    try {
      s.removeItem(key);
    } catch {
      // storage bloqueado: nada que limpiar
    }
  }
}

/** Guarda una copia del borrador actual antes de descartarlo (conflicto → "traer lo del servidor"). */
export function backupDraft(siteId: string, storage?: Storage | null): boolean {
  const s = getStorage(storage);
  if (!s) return false;
  const k = draftKeys(siteId);
  try {
    const raw = s.getItem(k.draft);
    if (raw === null) return false;
    s.setItem(k.backup, raw);
    return true;
  } catch {
    return false;
  }
}

// --- Restaurar en el store --------------------------------------------------------------------

export interface RestoreResult {
  restored: boolean;
  record: DraftRecord | null;
}

/**
 * Al abrir el panel (sin sesión): retoma el borrador de este navegador. Cada parte se toma solo si
 * tiene la forma esperada (data = objeto; colección = objeto con su lista). Fija el snapshot de arranque.
 */
export function restoreDraft(
  store: CmsStore,
  opts: { siteId: string; collections: CollectionRef[]; storage?: Storage | null },
): RestoreResult {
  const record = readDraft(opts.siteId, opts.storage);
  let restored = false;
  if (record) {
    const doc = store.doc;
    if (record.doc.data) {
      doc.data = record.doc.data;
      restored = true;
    }
    for (const ref of opts.collections) {
      const c = record.doc.collections[ref.name];
      if (isPlainObject(c) && Array.isArray(c[ref.listKey])) {
        doc.collections[ref.name] = c;
        restored = true;
      }
    }
    if (restored) {
      store.setMeta({ dirty: record.dirty, draftBase: cloneBase(record.base) });
    }
  }
  store.markStartup();
  if (restored) store.notify('draft');
  return { restored, record };
}

// --- Migración de claves viejas ---------------------------------------------------------------

export interface LegacyMigrationResult {
  migrated: boolean;
  reason: 'migrated' | 'already' | 'none' | 'existing-draft' | 'write-failed';
  /** Claves viejas que se leyeron (y se borraron si `migrated`). */
  sourceKeys: string[];
}

const META_PATTERNS: Array<[RegExp, 'dirty' | 'base' | 'entry']> = [
  [/^gamma_cms_draft_dirty_v\d+$/, 'dirty'],
  [/^gamma_cms_draft_base_v\d+$/, 'base'],
  [/^gamma_cms_draft_entry_v\d+$/, 'entry'],
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface LegacyGroup {
  prefix: string;
  version: number;
  parts: Map<string, string>; // 'data' | <collection> → clave
}

function listKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k !== null) keys.push(k);
  }
  return keys;
}

/**
 * Migra una sola vez el borrador del panel anterior (`gamma_cms_<x>_data_vN`, `gamma_cms_<x>_<colección>_vN`
 * y, del panel D1 actual, `gamma_cms_draft_{dirty,base,entry}_v1`) a `cms:<site.id>:*`.
 *
 * - `legacyKeys` (= `site.legacyDraftKeys`) limita las claves candidatas; vacío = autodetecta `gamma_cms_*`.
 * - Si hay varios prefijos (restos de otro cliente), gana el de versión más alta (luego, el que tenga más partes).
 * - Las claves viejas se borran solo después de escribir la nueva. Si ya hay borrador nuevo, no se pisa ni
 *   se borra nada. Sin flag de "sucio" (paneles R2), el borrador migrado cuenta como sucio: el panel lo
 *   compara con el servidor y, si difiere, lo conserva y avisa (nunca se pierde en silencio).
 */
export function migrateLegacyDraft(opts: {
  siteId: string;
  collections: CollectionRef[];
  legacyKeys?: string[];
  storage?: Storage | null;
}): LegacyMigrationResult {
  const s = getStorage(opts.storage);
  const k = draftKeys(opts.siteId);
  if (!s) return { migrated: false, reason: 'none', sourceKeys: [] };
  try {
    if (s.getItem(k.migrated) === '1') return { migrated: false, reason: 'already', sourceKeys: [] };
  } catch {
    return { migrated: false, reason: 'none', sourceKeys: [] };
  }
  const markDone = () => {
    try {
      s.setItem(k.migrated, '1');
    } catch {
      // sin espacio: se reintenta la próxima vez
    }
  };

  const explicit = (opts.legacyKeys ?? []).filter((x) => typeof x === 'string' && x);
  const candidates = explicit.length ? explicit : listKeys(s).filter((key) => key.startsWith('gamma_cms_'));
  const partNames = ['data', ...new Set(opts.collections.map((c) => c.name))];
  const partRe = new RegExp(`^gamma_cms_(.+?)_(${partNames.map(escapeRe).join('|')})(?:_v(\\d+))?$`);

  const meta = new Map<'dirty' | 'base' | 'entry', string>();
  const groups = new Map<string, LegacyGroup>();
  for (const key of candidates) {
    let raw: string | null;
    try {
      raw = s.getItem(key);
    } catch {
      raw = null;
    }
    if (raw === null) continue;
    const m = META_PATTERNS.find(([re]) => re.test(key));
    if (m) {
      meta.set(m[1], key);
      continue;
    }
    const pm = partRe.exec(key);
    if (!pm) continue;
    const [, prefix, part, ver] = pm as unknown as [string, string, string, string | undefined];
    const version = ver ? Number(ver) : 0;
    const id = `${prefix}@${version}`;
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { prefix, version, parts: new Map() }));
    g.parts.set(part, key);
  }

  const best = [...groups.values()].sort(
    (a, b) => b.version - a.version || b.parts.size - a.parts.size || a.prefix.localeCompare(b.prefix),
  )[0];
  if (!best) {
    markDone();
    return { migrated: false, reason: 'none', sourceKeys: [] };
  }

  const sourceKeys = [...best.parts.values(), ...meta.values()];
  if (readDraft(opts.siteId, s)) {
    markDone();
    return { migrated: false, reason: 'existing-draft', sourceKeys };
  }

  const doc: DraftDoc = { collections: {} };
  let any = false;
  const dataKey = best.parts.get('data');
  if (dataKey) {
    const v = readJson(s, dataKey);
    if (isPlainObject(v)) {
      doc.data = v;
      any = true;
    }
  }
  for (const ref of opts.collections) {
    const key = best.parts.get(ref.name);
    if (!key || doc.collections[ref.name]) continue;
    const v = readJson(s, key);
    if (isPlainObject(v) && Array.isArray(v[ref.listKey])) {
      doc.collections[ref.name] = v;
      any = true;
    }
  }
  if (!any) {
    markDone();
    return { migrated: false, reason: 'none', sourceKeys: [] };
  }

  const dirtyKey = meta.get('dirty');
  let dirtyRaw: string | null;
  try {
    dirtyRaw = dirtyKey ? s.getItem(dirtyKey) : null;
  } catch {
    dirtyRaw = null;
  }
  const dirty = dirtyRaw === null ? true : dirtyRaw === '1';
  const baseKey = meta.get('base');
  const base = baseKey ? parseBase(readJson(s, baseKey)) : null;

  if (!writeDraft(opts.siteId, { doc, base, dirty }, s)) {
    return { migrated: false, reason: 'write-failed', sourceKeys };
  }
  const entryKey = meta.get('entry');
  if (entryKey) {
    const entry = readJson(s, entryKey);
    // Si no entra, el documento ya está a salvo: el editor abierto es lo único que se pierde.
    if (entry !== null) writeEntry(opts.siteId, { legacy: true, value: entry }, s);
  }
  for (const key of sourceKeys) {
    try {
      s.removeItem(key);
    } catch {
      // ignorar
    }
  }
  markDone();
  return { migrated: true, reason: 'migrated', sourceKeys };
}

// --- Autoguardado -----------------------------------------------------------------------------

export interface DraftAutosaverOptions {
  store: CmsStore;
  siteId: string;
  /** Espera tras una edición (default 600 ms, como el panel D1 actual). */
  delayMs?: number;
  /** Escritura periódica (cubre cambios asíncronos, p. ej. subidas). Default 5000; 0 = sin intervalo. */
  intervalMs?: number;
  /** Ítem abierto en el editor sin "Aplicar" (null si no hay). Sin esta opción la clave del editor no se toca: la maneja el editor. */
  getEntry?: () => unknown;
  /** No entró en localStorage (se avisa una vez). */
  onQuotaError?: () => void;
  /** Otra pestaña escribió el borrador de este sitio (se avisa una vez). */
  onOtherTab?: () => void;
  /** Se llama después de cada escritura (p. ej. el indicador "borrador"). */
  onWritten?: (dirty: boolean) => void;
  /** Escuchar pagehide/visibilitychange/storage en window (default true). */
  listenWindow?: boolean;
  storage?: Storage | null;
}

export interface DraftAutosaver {
  /** Programa una escritura (debounce). */
  schedule(): void;
  /** Escribe ya (si cambió algo). Devuelve true si escribió. */
  flush(): boolean;
  /** Corta timers y listeners; escribe lo último antes. */
  dispose(): void;
  readonly disposed: boolean;
}

export function createDraftAutosaver(opts: DraftAutosaverOptions): DraftAutosaver {
  const { store, siteId } = opts;
  const delay = opts.delayMs ?? 600;
  const keys = draftKeys(siteId);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastWritten = '';
  let quotaWarned = false;
  let otherTabWarned = false;
  let disposed = false;
  const controller = new AbortController();

  const flush = (): boolean => {
    if (disposed) return false;
    if (timer) clearTimeout(timer);
    timer = null;
    const dirty = store.refreshDirty();
    const snap = store.snapshot();
    const entry = opts.getEntry?.() ?? null;
    const entryJson = entry ? JSON.stringify(entry) : '';
    const base = store.meta.draftBase;
    const baseJson = base ? JSON.stringify(base) : '';
    const signature = `${dirty ? 1 : 0}|${entryJson}|${baseJson}|${snap}`;
    if (signature === lastWritten) return false;
    if (!dirty) {
      // Sin cambios pendientes el servidor ya tiene todo: no queda una copia del documento en el navegador.
      try {
        const s = getStorage(opts.storage);
        s?.removeItem(keys.draft);
        if (opts.getEntry) {
          if (!entry) s?.removeItem(keys.entry);
          else writeEntry(siteId, entry, opts.storage);
        }
      } catch {
        // storage bloqueado: nada que limpiar
      }
      lastWritten = signature;
      opts.onWritten?.(dirty);
      return true;
    }
    const doc = store.doc;
    const ok =
      writeDraft(siteId, { doc: { data: doc.data, collections: doc.collections }, base, dirty }, opts.storage) &&
      (!opts.getEntry || writeEntry(siteId, entry, opts.storage));
    if (!ok) {
      if (!quotaWarned) {
        quotaWarned = true;
        opts.onQuotaError?.();
      }
      return false;
    }
    lastWritten = signature;
    opts.onWritten?.(dirty);
    return true;
  };

  const schedule = () => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, delay);
  };

  const unsubscribe = store.subscribe((_s, reason) => {
    if (reason === 'edit') schedule();
    else flush();
  });
  const interval = (opts.intervalMs ?? 5000) > 0 ? setInterval(flush, opts.intervalMs ?? 5000) : null;

  if (opts.listenWindow !== false && typeof window !== 'undefined') {
    const { signal } = controller;
    window.addEventListener('pagehide', flush, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') flush();
      },
      { signal },
    );
    window.addEventListener(
      'storage',
      (e: StorageEvent) => {
        if (otherTabWarned || e.key !== keys.draft) return;
        otherTabWarned = true;
        opts.onOtherTab?.();
      },
      { signal },
    );
  }

  return {
    schedule,
    flush,
    dispose() {
      if (disposed) return;
      flush();
      disposed = true;
      if (timer) clearTimeout(timer);
      if (interval) clearInterval(interval);
      unsubscribe();
      controller.abort();
    },
    get disposed() {
      return disposed;
    },
  };
}
