/**
 * Carga y guardado contra `@gammastudio/cms-worker` (contrato: README raíz del monorepo, § `/api/admin/data`,
 * `/api/admin/save` y "Storage D1").
 *
 * Modo (autodetectado por la respuesta de `GET /data`, salvo que `capabilities.storage` lo fije):
 * - d1: la respuesta trae `dataRev` (string). Save = protocolo por ítem del panel D1 actual:
 *   `{ data, products: { products }, knownProducts: { id: _rev }, dataRev, force }`.
 * - r2: si no. Save = documento entero de los paneles R2: `{ data, products, [accessories...], rev?, force? }`
 *   (`rev` solo si se conoce: sin `rev` gana la última escritura, como hoy).
 *
 * Conflictos 409 (ambos modos): el borrador nunca se pierde. Se pregunta con `cmsConfirm` si pisar; si no,
 * se ofrece traer lo del servidor (con copia de respaldo del borrador en `cms:<id>:backup`).
 */
import type { CmsConfig } from '../config/types';
import {
  backupDraft,
  clearDraft,
  clearSavedCopies,
  migrateLegacyDraft,
  restoreDraft,
  type LegacyMigrationResult,
  type RestoreResult,
} from './draft';
import { adminFetch, CmsAccessError, CmsHttpError, CmsNetworkError, describeError } from './http';
import type { WorkTracker } from './session';
import {
  cloneBase,
  isPlainObject,
  normalizeDoc,
  snapshotOf,
  type CmsDoc,
  type CmsStore,
  type CollectionRef,
  type Dict,
  type StorageMode,
  type SyncBase,
} from './store';
import { cmsConfirm, type ConfirmOptions } from './ui/confirm';
import { showToast, type ToastType } from './ui/toast';

export type SyncConfig = Pick<CmsConfig, 'tabs' | 'capabilities'> & {
  site: Pick<CmsConfig['site'], 'id'> & Partial<Pick<CmsConfig['site'], 'legacyDraftKeys'>>;
};

// --- Colecciones ----------------------------------------------------------------------------

/**
 * Listas de colecciones que edita el panel, en el orden del JSON. `products` siempre está (los paneles
 * actuales siempre la mandan y el backend la espera); si ninguna pestaña la declara va primera.
 */
export function collectionRefs(config: Pick<CmsConfig, 'tabs'>): CollectionRef[] {
  const refs: CollectionRef[] = [];
  const seen = new Set<string>();
  for (const tab of config.tabs ?? []) {
    if (tab.type !== 'collection') continue;
    const name = tab.collection || 'products';
    const listKey = tab.listKey || name;
    const key = `${name}\u0000${listKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ name, listKey, idStrategy: tab.idStrategy === 'increment' ? 'increment' : 'uuid' });
  }
  if (!refs.some((r) => r.name === 'products')) refs.unshift({ name: 'products', listKey: 'products', idStrategy: 'uuid' });
  return refs;
}

const uniqueNames = (refs: CollectionRef[]) => [...new Set(refs.map((r) => r.name))];

/** `products` → `knownProducts` (misma regla que el worker). */
export function knownKey(collection: string): string {
  return `known${collection.charAt(0).toUpperCase()}${collection.slice(1)}`;
}

// --- Detección y conversión de respuestas -----------------------------------------------------

export function detectMode(body: unknown, preference: SyncConfig['capabilities']['storage'] = 'auto'): StorageMode {
  if (preference === 'd1') return 'd1';
  if (preference === 'r2-json') return 'r2';
  return isPlainObject(body) && typeof body.dataRev === 'string' ? 'd1' : 'r2';
}

/** Colección por ítem en modo d1: la primera declarada que venga en la respuesta (default la primera). */
export function d1CollectionName(refs: CollectionRef[], body?: unknown): string {
  if (isPlainObject(body)) {
    const hit = refs.find((r) => isPlainObject(body[r.name]));
    if (hit) return hit.name;
  }
  return refs[0]?.name ?? 'products';
}

/** Documento remoto (null si el backend no tiene datos todavía: `source: "empty"`). */
export function remoteDocFrom(body: unknown, refs: CollectionRef[]): CmsDoc | null {
  if (!isPlainObject(body) || !isPlainObject(body.data)) return null;
  const collections: Record<string, Dict> = {};
  for (const ref of refs) {
    const raw = body[ref.name];
    const doc: Dict = collections[ref.name] ?? (isPlainObject(raw) ? raw : {});
    if (!Array.isArray(doc[ref.listKey])) doc[ref.listKey] = [];
    collections[ref.name] = doc;
  }
  return { data: body.data, collections };
}

function itemList(doc: CmsDoc, collection: string): unknown[] {
  const c = doc.collections[collection];
  const list = c?.[collection];
  return Array.isArray(list) ? list : [];
}

/** `{ id: rev }` de la colección por ítem (rev '' si `unknown` o si el ítem no la trae). */
export function itemRevs(list: unknown[], revField = '_rev', unknown = false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of list) {
    if (!isPlainObject(p) || p.id === null || p.id === undefined) continue;
    const rev = p[revField];
    out[String(p.id).trim()] = unknown ? '' : typeof rev === 'string' ? rev : '';
  }
  return out;
}

export function remoteBaseFrom(body: unknown, mode: StorageMode, refs: CollectionRef[], revField = '_rev'): SyncBase {
  const b = isPlainObject(body) ? body : {};
  if (mode === 'r2') return { rev: typeof b.rev === 'string' ? b.rev : null, dataRev: '', items: {} };
  const col = d1CollectionName(refs, b);
  const doc = isPlainObject(b[col]) ? (b[col] as Dict) : {};
  const list = Array.isArray(doc[col]) ? (doc[col] as unknown[]) : [];
  return { rev: null, dataRev: typeof b.dataRev === 'string' ? b.dataRev : '', items: itemRevs(list, revField) };
}

/** Base desconocida (borrador sin base): r2 sin `rev`; d1 con todas las versiones en ''. */
export function unknownBase(doc: CmsDoc, mode: StorageMode, refs: CollectionRef[], revField = '_rev'): SyncBase {
  if (mode === 'r2') return { rev: null, dataRev: '', items: {} };
  return { rev: null, dataRev: '', items: itemRevs(itemList(doc, d1CollectionName(refs)), revField, true) };
}

// --- Payload de /save -----------------------------------------------------------------------

export interface SavePayloadOptions {
  mode: StorageMode;
  refs: CollectionRef[];
  base: SyncBase | null;
  force?: boolean;
  /** d1: colección por ítem (default: `d1CollectionName(refs)`). */
  d1Collection?: string;
}

/**
 * Cuerpo exacto de `POST /save`.
 * - r2 (= paneles R2 hoy, `cms.astro` → `persistState`): `{ data, products, accessories? }`
 *   + `rev` si se conoce + `force: true` solo al pisar tras un 409.
 * - d1 (= panel D1 hoy, `LayoutCMS.astro` → `persistStateNow`): `{ data, products, knownProducts, dataRev, force }`
 *   con `force` siempre presente (false / true).
 */
export function buildSavePayload(doc: CmsDoc, opts: SavePayloadOptions): Record<string, unknown> {
  if (opts.mode === 'd1') {
    const col = opts.d1Collection ?? d1CollectionName(opts.refs);
    const base = opts.base ?? { rev: null, dataRev: '', items: itemRevs(itemList(doc, col), '_rev', true) };
    return {
      data: doc.data,
      [col]: doc.collections[col] ?? { [col]: [] },
      [knownKey(col)]: base.items,
      dataRev: base.dataRev,
      force: opts.force === true,
    };
  }
  const body: Record<string, unknown> = { data: doc.data };
  for (const name of uniqueNames(opts.refs)) {
    const c = doc.collections[name];
    if (c) body[name] = c;
  }
  if (opts.base && typeof opts.base.rev === 'string' && opts.base.rev) body.rev = opts.base.rev;
  if (opts.force === true) body.force = true;
  return body;
}

// --- IDs repetidos --------------------------------------------------------------------------

function randomUuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Id nuevo para una lista: `increment` = máximo numérico + 1 (número si la lista usa números); `uuid` = UUID v4. */
export function nextId(list: unknown[], strategy: CollectionRef['idStrategy']): string | number {
  if (strategy !== 'increment') return randomUuid();
  let max = 0;
  let numeric = list.length === 0;
  for (const it of list) {
    if (!isPlainObject(it)) continue;
    if (typeof it.id === 'number') numeric = true;
    const n = Number(it.id);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return numeric ? max + 1 : String(max + 1);
}

export interface RepairResult {
  removed: number;
  renamed: number;
}

/**
 * Deja un solo ítem por id en cada lista (borradores hechos antes de corregir el doble "Aplicar"; el
 * servidor rechaza todo el guardado con `400 duplicate_id`). Copia idéntica → se quita. Copia distinta →
 * pasa a ser un ítem nuevo con otro id (sin `resetFields`, default `_rev`), así no se pierde nada.
 */
export function repairDuplicateIds(
  doc: CmsDoc,
  refs: CollectionRef[],
  opts: { resetFields?: string[]; resetFieldsBy?: Record<string, string[]> } = {},
): RepairResult {
  const result: RepairResult = { removed: 0, renamed: 0 };
  for (const ref of refs) {
    const list = doc.collections[ref.name]?.[ref.listKey];
    if (!Array.isArray(list)) continue;
    const resetFields = opts.resetFieldsBy?.[ref.name] ?? opts.resetFields ?? ['_rev'];
    const firstById = new Map<string, unknown>();
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!isPlainObject(p) || p.id === null || p.id === undefined) continue;
      const id = String(p.id).trim();
      const first = firstById.get(id);
      if (first === undefined) {
        firstById.set(id, p);
        continue;
      }
      if (JSON.stringify(first) === JSON.stringify(p)) {
        list.splice(i--, 1);
        result.removed++;
      } else {
        const copy: Dict = { ...p, id: nextId(list, ref.idStrategy) };
        for (const f of resetFields) delete copy[f];
        list[i] = copy;
        firstById.set(String(copy.id), copy);
        result.renamed++;
      }
    }
  }
  return result;
}

export function describeRepair(r: RepairResult): string {
  const parts: string[] = [];
  if (r.removed) parts.push(`se quitaron ${r.removed} copia(s) idéntica(s)`);
  if (r.renamed) parts.push(`${r.renamed} copia(s) con cambios quedaron como elemento aparte (revisalas)`);
  return `Había elementos repetidos: ${parts.join('; ')}.`;
}

// --- Mensajes de guardado -------------------------------------------------------------------

const OFFLINE_SAVE = 'Sin conexión: tus cambios quedan en este navegador. Tocá «Guardar» cuando vuelva internet.';

export interface SaveResponse {
  success?: boolean;
  rev?: string;
  revs?: Record<string, string> | null;
  dataRev?: string;
  dataSkipped?: boolean;
  siteChanged?: boolean;
  stats?: { created?: number; updated?: number; deleted?: number; preserved?: number; keptServer?: number; trashedElsewhere?: number } | null;
  deletedImages?: unknown[];
  hasDeployHook?: boolean;
  redeployTriggered?: boolean;
  redeployStatus?: unknown;
  [k: string]: unknown;
}

/** Mensaje principal de un guardado exitoso (los mismos textos que los paneles actuales). */
export function describeSaveResult(json: SaveResponse, mode: StorageMode): { message: string; type: ToastType } {
  const s = json.stats;
  const summary = s ? ` (${s.created ?? 0} nuevos, ${s.updated ?? 0} editados, ${s.deleted ?? 0} a la papelera)` : '';
  if (mode === 'd1' && !json.siteChanged) return { message: `Guardado y publicado al instante${summary}`, type: 'success' };
  if (json.redeployTriggered) {
    return mode === 'd1'
      ? { message: `Guardado${summary}. Se está publicando en la web (tarda 1 o 2 minutos).`, type: 'success' }
      : { message: 'Guardado. Se está publicando en la web (tarda 1 o 2 minutos).', type: 'success' };
  }
  if (!json.hasDeployHook) {
    return { message: 'Guardado. La web no se actualiza sola todavía: avisale a quien administra el sitio.', type: 'warning' };
  }
  // El código de estado es para quien administra el sitio: va a la consola, no al cartel.
  const status = typeof json.redeployStatus === 'string' || typeof json.redeployStatus === 'number' ? String(json.redeployStatus) : 'sin código';
  console.error(`cms-admin: el guardado se hizo pero la publicación automática falló (${status}).`);
  return { message: 'Guardado, pero no se pudo publicar en la web. Probá de nuevo con «Publicar».', type: 'error' };
}

// --- Sincronizador ----------------------------------------------------------------------------

export type LoadStatus = 'synced' | 'kept-draft' | 'empty' | 'offline' | 'error' | 'disposed';
export interface LoadResult {
  status: LoadStatus;
  mode: StorageMode | null;
  error?: unknown;
}

export type SaveStatus = 'saved' | 'conflict' | 'error' | 'offline' | 'busy' | 'disposed';
export interface SaveResult {
  status: SaveStatus;
  response?: SaveResponse;
  /** En conflicto: qué eligió el usuario. */
  choice?: 'keep' | 'reload' | 'overwrite-failed';
  code?: string;
  error?: unknown;
  repaired?: RepairResult;
}

export interface SyncOptions {
  store: CmsStore;
  config: SyncConfig;
  work?: WorkTracker;
  /** Avisos de arranque ("sincronizado", "se recuperaron cambios"): solo al abrir el panel. Default true. */
  announce?: boolean;
  /** Toast de éxito al guardar (default true). */
  notifySuccess?: boolean;
  /** Campo de versión por ítem del worker (`storage.revField`, default `_rev`). */
  revField?: string;
  /**
   * Campos que se quitan a la copia renombrada por `repairDuplicateIds`. Default: `_rev` más los `duplicate.omitFields`
   * de cada pestaña `collection` (los mismos que se limpian al duplicar, p. ej. `expiresAt`).
   */
  repairResetFields?: string[];
  /** Después de un guardado exitoso (deploy, ciclo de vida, caché de imágenes...). */
  onSaved?: (json: SaveResponse, mode: StorageMode) => void;
  /** Inyectables (tests / extensiones). */
  toast?: (message: string, type?: ToastType) => void;
  confirm?: (opts: ConfirmOptions) => Promise<boolean>;
  storage?: Storage | null;
}

export interface CmsSync {
  readonly mode: StorageMode | null;
  readonly refs: CollectionRef[];
  /** Al abrir el panel sin sesión: migra claves viejas, retoma el borrador y repara ids repetidos. */
  restoreLocal(): RestoreResult & { migration: LegacyMigrationResult; repaired: RepairResult };
  /** `GET /data` y merge con el borrador. */
  load(): Promise<LoadResult>;
  /** `POST /save` con manejo de 409 / duplicate_id. */
  save(): Promise<SaveResult>;
  /**
   * Vuelve a traer los datos del servidor (`GET /data`) y reemplaza el documento SOLO si no hay cambios sin guardar
   * (antes ni durante el pedido). Con cambios pendientes devuelve 'dirty' sin tocar nada. Sin aviso de "datos al día".
   * Para extensiones que cambian datos del servidor por su cuenta (restaurar de la papelera, importar...).
   */
  refreshData(): Promise<'synced' | 'dirty' | 'error'>;
  /** Detecta el modo sin aplicar datos (si todavía no se sabe). */
  ensureMode(): Promise<StorageMode | null>;
  /** "Restablecer": vuelve a lo último que se sabe del servidor y borra el borrador local. */
  discardDraft(): void;
  /** El servidor confirmó un cambio puntual: si no había otros pendientes, lo local vuelve a coincidir. */
  applyServerChange(fn: () => void): void;
  /** El servidor cambió un ítem a pedido del panel (p. ej. "Mostrar" con `itemEndpoint`): actualiza las bases. */
  rememberServerItem(item: Dict, previousRev?: string): void;
  /** Lo que termine después ya no toca el store (se dejó la página). */
  dispose(): void;
}

export function createSync(opts: SyncOptions): CmsSync {
  const { store, config } = opts;
  const refs = collectionRefs(config);
  const siteId = config.site.id;
  const revField = opts.revField ?? '_rev';
  const toast = opts.toast ?? ((m: string, t?: ToastType) => void showToast(m, t, t === 'warning' || t === 'error' ? 5000 : 3500));
  const confirm = opts.confirm ?? cmsConfirm;
  const track = <T>(p: Promise<T>, write = false) => (opts.work ? opts.work.track(p, { write }) : p);
  let disposed = false;
  let saving = false;
  const repairOpts: { resetFields?: string[]; resetFieldsBy?: Record<string, string[]> } = opts.repairResetFields
    ? { resetFields: opts.repairResetFields }
    : {
        resetFieldsBy: Object.fromEntries(
          refs.map((ref) => {
            const omit = (config.tabs ?? []).flatMap((t) => (t.type === 'collection' && (t.collection || 'products') === ref.name ? (t.duplicate?.omitFields ?? []) : []));
            return [ref.name, [...new Set([revField, ...omit])]];
          }),
        ),
      };

  const preference = config.capabilities?.storage ?? 'auto';
  if (!store.meta.mode && preference !== 'auto') store.setMeta({ mode: preference === 'd1' ? 'd1' : 'r2' });

  function applyRemote(body: Dict, replace: boolean, silent = false): LoadStatus {
    const mode = detectMode(body, preference);
    store.setMeta({ mode });
    const remote = remoteDocFrom(body, refs);
    const remoteBase = remoteBaseFrom(body, mode, refs, revField);
    if (!remote) {
      // Backend vacío: se sigue con lo local; la base (rev) igual sirve para el primer guardado.
      if (!store.meta.syncedBase) store.setMeta({ syncedBase: remoteBase, draftBase: store.meta.draftBase ?? cloneBase(remoteBase) });
      return 'empty';
    }
    const remoteSnapshot = snapshotOf(remote);
    // r2 con `migrated` (sitio con accesorios separados por el worker): queda pendiente guardar.
    const syncedSnapshot = body.migrated === true ? '' : remoteSnapshot;
    // Lo escrito mientras llegaba la respuesta cuenta como cambio.
    const dirty = store.refreshDirty();
    if (!replace && dirty && store.snapshot() !== remoteSnapshot) {
      store.setMeta({
        syncedSnapshot: remoteSnapshot,
        syncedBase: remoteBase,
        // Borrador sin base: no se sabe sobre qué versión se editó (r2: sin rev; d1: versiones '').
        draftBase: store.meta.draftBase ?? unknownBase(store.doc, mode, refs, revField),
      });
      store.notify('draft');
      if (opts.announce !== false) {
        toast('Se recuperaron cambios sin guardar de la vez anterior. Tocá «Guardar» para conservarlos o «Restablecer» para descartarlos.', 'warning');
      }
      return 'kept-draft';
    }
    store.setMeta({ syncedSnapshot, syncedBase: remoteBase, draftBase: cloneBase(remoteBase), dirty: syncedSnapshot !== remoteSnapshot });
    store.replaceDoc(remote, 'remote');
    if (body.migrated === true) {
      toast('Se reorganizó información del sitio. Tocá «Guardar» para confirmarlo.', 'warning');
    } else if (opts.announce !== false && !silent) {
      toast('Datos al día', 'success');
    }
    return 'synced';
  }

  async function fetchData(): Promise<Dict | null> {
    const json = await adminFetch<unknown>('/data');
    return isPlainObject(json) ? json : null;
  }

  async function loadNow(replace = false): Promise<LoadResult> {
    try {
      const body = await fetchData();
      if (disposed) return { status: 'disposed', mode: store.meta.mode };
      if (!body || body.success === false) return { status: 'error', mode: store.meta.mode };
      return { status: applyRemote(body, replace), mode: store.meta.mode };
    } catch (error) {
      if (error instanceof CmsNetworkError) {
        console.warn('cms-admin: API no disponible, se sigue con el borrador local.', error);
        return { status: 'offline', mode: store.meta.mode, error };
      }
      return { status: 'error', mode: store.meta.mode, error };
    }
  }

  async function refreshNow(): Promise<'synced' | 'dirty' | 'error'> {
    if (store.refreshDirty()) return 'dirty';
    try {
      const body = await fetchData();
      if (disposed || !body || body.success === false) return 'error';
      // Si se editó algo mientras llegaba la respuesta, no se pisa.
      if (store.refreshDirty()) return 'dirty';
      const status = applyRemote(body, true, true);
      return status === 'synced' || status === 'empty' ? 'synced' : 'error';
    } catch (error) {
      console.warn('cms-admin: no se pudieron actualizar los datos.', error);
      return 'error';
    }
  }

  async function ensureMode(): Promise<StorageMode | null> {
    if (store.meta.mode) return store.meta.mode;
    try {
      const body = await fetchData();
      if (!body) return null;
      const mode = detectMode(body, preference);
      store.setMeta({ mode });
      if (!store.meta.syncedBase && remoteDocFrom(body, refs) === null) store.setMeta({ syncedBase: remoteBaseFrom(body, mode, refs, revField) });
      return mode;
    } catch {
      return null;
    }
  }

  function conflictLines(body: Record<string, unknown> | null): string[] {
    const lines: string[] = [];
    const conflicts = Array.isArray(body?.conflicts) ? (body!.conflicts as Array<Record<string, unknown>>) : [];
    const label: Record<string, string> = { edited: 'editado', deleted: 'lo eliminaste acá, pero lo editaron' };
    for (const c of conflicts.slice(0, 10)) {
      const reason = String(c?.reason ?? '');
      lines.push(`• ${String(c?.name ?? c?.id ?? '')} (${label[reason] ?? reason})`);
    }
    if (conflicts.length > 10) lines.push(`• …y ${conflicts.length - 10} más`);
    if (body?.dataConflict === true) lines.push('• Configuración del sitio (textos, categorías, promociones o vencimiento)');
    if (body?.concurrent === true && !lines.length) lines.push('• Otro guardado se cruzó con este');
    return lines;
  }

  /** Segunda pregunta cuando no se quiere pisar: traer la última versión guardada (con copia de respaldo) o conservar lo local. */
  async function askReload(): Promise<'reload' | false> {
    const reload = await confirm({
      title: '¿Traer la última versión guardada?',
      message:
        'Podés cargar la última versión guardada (se descartan los cambios que no guardaste) o conservar tus cambios y decidir después.',
      confirmLabel: 'Traer la última versión',
      cancelLabel: 'Conservar mis cambios',
    });
    return reload ? 'reload' : false;
  }

  /** 409: true = pisar; 'reload' = traer lo guardado; false = conservar el borrador sin guardar. */
  async function resolveConflict(body: Record<string, unknown> | null): Promise<true | false | 'reload'> {
    const lines = conflictLines(body);
    const overwrite = await confirm({
      title: 'Cambios desde otro lugar',
      message:
        'Se guardaron cambios desde otro lugar (otra pestaña u otro dispositivo) después de que empezaste a editar' +
        (lines.length ? `:\n\n${lines.join('\n')}` : '.') +
        '\n\nGuardar tu versión PISA esos cambios. Si no, tus cambios quedan en este navegador.',
      confirmLabel: 'Guardar mi versión',
      cancelLabel: 'No guardar',
      destructive: true,
    });
    return overwrite ? true : askReload();
  }

  /** Borrador que no sabe sobre qué versión se hizo (modo r2, el sitio ya tiene una): guardarlo pisaría lo del sitio sin aviso. */
  async function resolveUnknownBase(): Promise<true | false | 'reload'> {
    const overwrite = await confirm({
      title: 'Estos cambios son de una versión anterior',
      message:
        'Estos cambios quedaron guardados en este navegador y no se sabe sobre qué versión del sitio se hicieron. Si los guardás, reemplazan lo que hay ahora publicado, incluso lo que se haya cambiado desde otro lugar.',
      confirmLabel: 'Guardar de todos modos',
      cancelLabel: 'No guardar',
      destructive: true,
    });
    return overwrite ? true : askReload();
  }

  function errorDetails(body: Record<string, unknown> | null): string {
    const details = Array.isArray(body?.details) ? (body!.details as unknown[]) : [];
    return details.length ? `: ${details.slice(0, 3).map(String).join(' · ')}` : '';
  }

  async function saveNow(): Promise<SaveResult> {
    if (saving) return { status: 'busy' };
    saving = true;
    try {
      const repaired = repairDuplicateIds(store.doc, refs, repairOpts);
      if (repaired.removed || repaired.renamed) {
        store.notify('edit');
        toast(describeRepair(repaired), 'warning');
      }
      store.refreshDirty();
      const mode = await ensureMode();
      if (disposed) return { status: 'disposed' };
      if (!mode) {
        toast(OFFLINE_SAVE, 'warning');
        return { status: 'offline', repaired };
      }
      const sentSnapshot = store.snapshot();
      const d1Col = d1CollectionName(refs);
      const sentIds = Object.keys(itemRevs(itemList(store.doc, d1Col), revField));
      let base = store.meta.draftBase ?? unknownBase(store.doc, mode, refs, revField);
      let forceFirst = false;
      const serverRev = store.meta.syncedBase?.rev;
      if (mode === 'r2' && !base.rev && typeof serverRev === 'string' && serverRev) {
        // Sin versión de base, el servidor aceptaría el documento viejo y pisaría lo de otros dispositivos sin avisar.
        const choice = await resolveUnknownBase();
        if (disposed) return { status: 'disposed' };
        if (choice === 'reload') {
          backupDraft(siteId, opts.storage);
          const loaded = await loadNow(true);
          if (loaded.status === 'synced') toast('Se trajo la última versión guardada.', 'info');
          return { status: 'conflict', choice: 'reload', code: 'unknown_base', repaired };
        }
        if (!choice) {
          toast('No se guardó nada. Tus cambios siguen en este navegador.', 'warning');
          return { status: 'conflict', choice: 'keep', code: 'unknown_base', repaired };
        }
        base = { ...base, rev: serverRev };
        forceFirst = true;
      }
      const send = (force: boolean) =>
        adminFetch<SaveResponse>('/save', {
          method: 'POST',
          json: buildSavePayload(store.doc, { mode, refs, base, force, d1Collection: d1Col }),
        });

      let json: SaveResponse;
      try {
        json = await send(forceFirst);
      } catch (err) {
        if (!(err instanceof CmsHttpError) || err.status !== 409) throw err;
        if (disposed) return { status: 'disposed' };
        const choice = await resolveConflict(err.body);
        if (choice === 'reload') {
          backupDraft(siteId, opts.storage);
          const loaded = await loadNow(true);
          if (loaded.status === 'synced') toast('Se trajo la última versión guardada.', 'info');
          return { status: 'conflict', choice: 'reload', code: err.code };
        }
        if (!choice) {
          toast('No se guardó nada. Tus cambios siguen en este navegador.', 'warning');
          return { status: 'conflict', choice: 'keep', code: err.code };
        }
        try {
          json = await send(true);
        } catch (err2) {
          if (err2 instanceof CmsHttpError && err2.status === 409) {
            toast('Otro guardado se cruzó con el tuyo. Tus cambios siguen en este navegador: probá de nuevo.', 'error');
            return { status: 'conflict', choice: 'overwrite-failed', code: err2.code };
          }
          throw err2;
        }
      }
      if (disposed) return { status: 'disposed', response: json };

      // Lo enviado ya está en el servidor (si se editó algo durante el guardado, sigue pendiente).
      let newBase: SyncBase;
      if (mode === 'd1') {
        const revs = json.revs ?? {};
        newBase = {
          rev: null,
          items: Object.fromEntries(sentIds.map((id) => [id, revs[id] ?? base.items[id] ?? ''])),
          dataRev: json.dataSkipped ? base.dataRev : typeof json.dataRev === 'string' ? json.dataRev : '',
        };
      } else {
        newBase = { rev: typeof json.rev === 'string' ? json.rev : null, dataRev: '', items: {} };
      }
      store.setMeta({ syncedSnapshot: sentSnapshot, syncedBase: newBase, draftBase: cloneBase(newBase) });
      store.refreshDirty();
      store.notify('saved');

      const notes: string[] = [];
      const st = json.stats ?? {};
      if ((st.preserved ?? 0) > 0) notes.push(`${st.preserved} producto(s) cargados desde otro lugar se conservaron`);
      if ((st.keptServer ?? 0) > 0) notes.push(`${st.keptServer} producto(s) editados desde otro lugar se conservaron (no los habías tocado)`);
      if ((st.trashedElsewhere ?? 0) > 0) notes.push(`${st.trashedElsewhere} producto(s) ya estaban en la Papelera y no se revivieron`);
      if (json.dataSkipped) notes.push('la configuración del sitio cambió desde otro lugar y se conservó (no la habías tocado)');
      if (notes.length) {
        toast(`Guardado. Además: ${notes.join('; ')}. Sincronizando…`, 'warning');
        void track(loadNow());
      } else if (opts.notifySuccess !== false) {
        const d = describeSaveResult(json, mode);
        toast(d.message, d.type);
      }
      if (Array.isArray(json.deletedImages) && json.deletedImages.length) {
        toast(`Se eliminaron ${json.deletedImages.length} foto(s) de elementos borrados`, 'info');
      }
      // Sin cambios pendientes ya no hace falta dejar el documento (ni su respaldo) en este navegador.
      if (!store.refreshDirty()) clearSavedCopies(siteId, opts.storage);
      opts.onSaved?.(json, mode);
      return { status: 'saved', response: json, repaired };
    } catch (error) {
      if (error instanceof CmsHttpError) {
        if (error.code === 'duplicate_id') {
          const ids = Array.isArray(error.body?.ids) ? ` (${(error.body!.ids as unknown[]).slice(0, 5).map(String).join(', ')})` : '';
          toast(`No se guardó: hay elementos repetidos${ids}. Revisalos y volvé a guardar.`, 'error');
        } else {
          console.error(`cms-admin: falló el guardado (${error.status}${error.code ? ` ${error.code}` : ''})`, error.body);
          toast(`No se pudo guardar. ${describeError(error)}${errorDetails(error.body)}`, 'error');
        }
        return { status: 'error', code: error.code, error };
      }
      if (error instanceof CmsNetworkError) {
        toast(OFFLINE_SAVE, 'warning');
        return { status: 'offline', error };
      }
      if (error instanceof CmsAccessError) return { status: 'error', code: 'access', error };
      console.error(error);
      toast('No se pudo guardar. Tus cambios siguen en este navegador.', 'error');
      return { status: 'error', error };
    } finally {
      saving = false;
    }
  }

  return {
    get mode() {
      return store.meta.mode;
    },
    refs,
    restoreLocal() {
      const migration = migrateLegacyDraft({
        siteId,
        collections: refs,
        legacyKeys: config.site.legacyDraftKeys,
        storage: opts.storage,
      });
      const restored = restoreDraft(store, { siteId, collections: refs, storage: opts.storage });
      const repaired = repairDuplicateIds(store.doc, refs, repairOpts);
      if (repaired.removed || repaired.renamed) {
        store.notify('edit');
        toast(describeRepair(repaired), 'warning');
      }
      return { ...restored, migration, repaired };
    },
    load: () => track(loadNow()),
    save: () => track(saveNow(), true),
    refreshData: () => track(refreshNow()),
    ensureMode,
    discardDraft() {
      const m = store.meta;
      const source = m.syncedSnapshot || m.initialServerSnapshot || m.startupSnapshot;
      if (source) {
        const parsed = JSON.parse(source) as Partial<CmsDoc>;
        store.setMeta({ draftBase: cloneBase(m.syncedBase), dirty: false });
        clearDraft(siteId, opts.storage);
        store.replaceDoc(normalizeDoc(parsed), 'reset');
      } else {
        store.setMeta({ dirty: false });
        clearDraft(siteId, opts.storage);
        store.notify('reset');
      }
    },
    applyServerChange(fn) {
      const synced = store.meta.syncedSnapshot;
      const wasDirty = synced !== null && store.snapshot() !== synced;
      fn();
      if (synced !== null && !wasDirty) store.setMeta({ syncedSnapshot: store.snapshot() });
      store.refreshDirty();
      store.notify('remote');
    },
    rememberServerItem(item, previousRev) {
      if (!item || item.id === null || item.id === undefined) return;
      const id = String(item.id).trim();
      const rev = typeof item[revField] === 'string' ? (item[revField] as string) : '';
      for (const base of [store.meta.draftBase, store.meta.syncedBase]) {
        if (base && (previousRev === undefined || base.items[id] === previousRev)) base.items[id] = rev;
      }
    },
    dispose() {
      disposed = true;
    },
  };
}
