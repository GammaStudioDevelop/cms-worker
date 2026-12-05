/**
 * Estado del panel (sin framework): documento editable + metadatos de sincronización + suscripción.
 *
 * - `doc.data` = data.json; `doc.collections[<collection>]` = documento de cada colección del backend
 *   tal como viaja en `/data` y `/save` (p. ej. `{ products: [...] }`, `{ accessories: [...] }`).
 * - Las vistas y widgets mutan `doc` en el lugar (como el panel D1 actual) y llaman `notify()`,
 *   o usan `update(fn)` / `set(path, value)`, que notifican solos.
 * - `meta` guarda lo que hace falta para detectar cambios y conflictos (modo r2/d1, bases, snapshots).
 *   Es lo que viaja en la sesión entre páginas (`session.ts`) y en el borrador (`draft.ts`).
 */
import { getPath, setPath, type Dict } from './paths';

export type { Dict };

export type StorageMode = 'r2' | 'd1';

/** Una lista de una colección del backend (`collection` = clave en /data y /save; `listKey` = lista adentro). */
export interface CollectionRef {
  name: string;
  listKey: string;
  idStrategy: 'uuid' | 'increment';
}

export interface CmsDoc {
  data: Dict;
  collections: Record<string, Dict>;
}

/**
 * Versión del servidor sobre la que se armó el borrador.
 * - r2: `rev` del documento (null = desconocida: el guardado no manda `rev` y gana la última escritura).
 * - d1: `items` (id → `_rev`, '' = desconocida) de la colección por ítem y `dataRev` ('' = desconocida).
 */
export interface SyncBase {
  rev: string | null;
  dataRev: string;
  items: Record<string, string>;
}

export interface StoreMeta {
  /** null hasta la primera respuesta de `/data` (o si `capabilities.storage` lo fija). */
  mode: StorageMode | null;
  /** Snapshot de cómo está el servidor (null hasta que responde `/data`). */
  syncedSnapshot: string | null;
  /** Base que corresponde a `syncedSnapshot` (para "Restablecer"). */
  syncedBase: SyncBase | null;
  /** Base del borrador actual: viaja al guardar. */
  draftBase: SyncBase | null;
  /** true si el borrador tiene cambios que el servidor no tiene. */
  dirty: boolean;
  /** Snapshot del documento al abrir el panel (antes de saber qué tiene el servidor). */
  startupSnapshot: string | null;
  /** Datos del servidor con los que se abrió el panel ("Restablecer" vuelve acá si `/data` no respondió). */
  initialServerSnapshot: string | null;
}

/** Estado serializable completo (sesión entre páginas). */
export interface StoreState {
  doc: CmsDoc;
  meta: StoreMeta;
}

export type ChangeReason = 'edit' | 'remote' | 'draft' | 'session' | 'saved' | 'reset' | 'meta' | (string & {});
export type Listener = (store: CmsStore, reason: ChangeReason) => void;

export interface CmsStore {
  readonly doc: CmsDoc;
  readonly meta: StoreMeta;
  /** JSON del documento (comparación con el servidor / borrador). */
  snapshot(): string;
  /** Lee una ruta con puntos dentro de `data`. */
  get(path: string, fallback?: unknown): unknown;
  /** Escribe una ruta con puntos dentro de `data` y notifica. */
  set(path: string, value: unknown): void;
  /** Documento de una colección (lo crea vacío si falta). */
  collection(name: string, listKey?: string): Dict;
  /** Lista de una colección (la crea si falta). */
  list<T = Dict>(name: string, listKey?: string): T[];
  /** Muta el documento y notifica. */
  update(fn: (doc: CmsDoc) => void, reason?: ChangeReason): void;
  /** Reemplaza el documento entero y notifica. */
  replaceDoc(doc: CmsDoc, reason?: ChangeReason): void;
  /** Cambia metadatos (sin notificar salvo que se pida). */
  setMeta(patch: Partial<StoreMeta>, notify?: boolean): void;
  /** Recalcula `meta.dirty` (regla del panel D1 actual) y lo devuelve. */
  refreshDirty(): boolean;
  /** Marca el snapshot actual como el de arranque. */
  markStartup(): void;
  /** Copia profunda del estado (para la sesión). */
  exportState(): StoreState;
  /** Retoma un estado exportado (sesión) y notifica. */
  hydrate(state: StoreState, reason?: ChangeReason): void;
  notify(reason?: ChangeReason): void;
  subscribe(listener: Listener): () => void;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

export function isPlainObject(v: unknown): v is Dict {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function snapshotOf(doc: CmsDoc): string {
  return JSON.stringify({ data: doc.data, collections: doc.collections });
}

export function emptyMeta(): StoreMeta {
  return {
    mode: null,
    syncedSnapshot: null,
    syncedBase: null,
    draftBase: null,
    dirty: false,
    startupSnapshot: null,
    initialServerSnapshot: null,
  };
}

export function cloneBase(base: SyncBase | null | undefined): SyncBase | null {
  return base ? { rev: base.rev ?? null, dataRev: base.dataRev ?? '', items: { ...(base.items ?? {}) } } : null;
}

export function normalizeDoc(input: Partial<CmsDoc> | null | undefined): CmsDoc {
  const data = isPlainObject(input?.data) ? input!.data : {};
  const collections: Record<string, Dict> = {};
  if (isPlainObject(input?.collections)) {
    for (const [k, v] of Object.entries(input!.collections)) if (isPlainObject(v)) collections[k] = v;
  }
  return { data, collections };
}

export interface CreateStoreOptions {
  doc?: Partial<CmsDoc> | null;
  meta?: Partial<StoreMeta>;
  /** Si true (default), el documento inicial se toma también como "datos del servidor al abrir". */
  initialFromServer?: boolean;
}

export function createStore(options: CreateStoreOptions = {}): CmsStore {
  let doc = normalizeDoc(clone(options.doc ?? null));
  let meta: StoreMeta = { ...emptyMeta(), ...(options.meta ?? {}) };
  if (meta.initialServerSnapshot === null && options.initialFromServer !== false && options.doc) {
    meta.initialServerSnapshot = snapshotOf(doc);
  }
  const listeners = new Set<Listener>();

  const store: CmsStore = {
    get doc() {
      return doc;
    },
    get meta() {
      return meta;
    },
    snapshot: () => snapshotOf(doc),
    get: (path, fallback) => getPath(doc.data, path, fallback),
    set(path, value) {
      setPath(doc.data, path, value);
      store.notify('edit');
    },
    collection(name, listKey = name) {
      let c = doc.collections[name];
      if (!isPlainObject(c)) c = doc.collections[name] = {};
      if (!Array.isArray(c[listKey])) c[listKey] = [];
      return c;
    },
    list<T = Dict>(name: string, listKey = name): T[] {
      return store.collection(name, listKey)[listKey] as T[];
    },
    update(fn, reason = 'edit') {
      fn(doc);
      store.notify(reason);
    },
    replaceDoc(next, reason = 'remote') {
      doc = normalizeDoc(next);
      store.notify(reason);
    },
    setMeta(patch, notify = false) {
      meta = { ...meta, ...patch };
      if (notify) store.notify('meta');
    },
    refreshDirty() {
      const snap = snapshotOf(doc);
      meta.dirty =
        meta.syncedSnapshot === null
          ? meta.dirty || (meta.startupSnapshot !== null && snap !== meta.startupSnapshot)
          : snap !== meta.syncedSnapshot;
      return meta.dirty;
    },
    markStartup() {
      meta.startupSnapshot = snapshotOf(doc);
    },
    exportState: () => clone({ doc, meta }),
    hydrate(state, reason = 'session') {
      doc = normalizeDoc(clone(state.doc));
      meta = { ...emptyMeta(), ...clone(state.meta) };
      store.notify(reason);
    },
    notify(reason = 'edit') {
      for (const l of [...listeners]) {
        try {
          l(store, reason);
        } catch (err) {
          console.error('cms-admin: error en un suscriptor del store', err);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}
