/**
 * Storage D1 sobre el esquema del sitio vía mappers (docs/diseno-d1.md §4 y §10).
 *
 * Reglas del contrato:
 * - `{ kind: 'd1' }` sin mappers: `createD1Storage` NO lanza; `getSettings`/`saveSettings` funcionan sobre
 *   `settingsTable`; `load`/`save`/`publicData`/`loadItems`/`saveItems`/`referencedImageKeys` lanzan
 *   `Error('cms-worker: storage d1 sin mapper')` (el router lo traduce a 500 sin filtrar el mensaje).
 * - Settings: `lastDeploy` ⇄ fila `deployStatusKey` con la forma `{ lastDeployAt, lastDeployStatus }`;
 *   `deployHookUrl` nunca se lee ni se escribe; UPSERT con `ON CONFLICT(key) DO UPDATE`.
 * - `saveItems`: plan (`d1-plan.ts`) + un solo `db.batch` (guard + documento + remove + upsert + cleanup).
 *   Guard atómico: los tokens de versión (`versionColumn` de los ítems y `versionQuery` del documento) se
 *   leen ANTES de cargar y se re-verifican como primeras sentencias del batch; si alguno cambió, la
 *   sentencia guard falla (`json()` de un texto inválido) y D1 revierte el batch entero. Se replanifica una
 *   vez; si vuelve a fallar => `{ ok:false, conflict:true, concurrent:true, ... }`.
 * - `save()` clásico: no soportado (no hay contexto para normalizar URLs); `removedImageKeys` no aplica.
 *   Las imágenes no se borran desde el save d1 (se borran en la purga del sitio).
 *
 * SQL: los únicos identificadores interpolados son `settingsTable` y `versionColumn.*` (validados en
 * `validateConfig` y otra vez acá); todo valor viaja por bind.
 */
import { assertUniqueIds, stableHash, planDataSync, planItemSync } from './d1-plan';
import type { DataSyncAction, ItemSyncPlan } from './d1-plan';
import { isCmsValidationError } from './errors';
import type {
  CmsStorage,
  D1DataMapper,
  D1ItemMapper,
  ItemConflict,
  ItemLoadResult,
  ItemSaveInput,
  ItemSaveResult,
  LoadResult,
  Settings,
  SiteData,
} from './types';

export interface D1StorageOptions {
  db: D1Database;
  /** R2 para imágenes (no se borra nada desde el save d1). */
  bucket: R2Bucket;
  imagePrefix: string;
  /** Ambos o ninguno (lo garantiza validateConfig). */
  items?: D1ItemMapper<any, any>;
  data?: D1DataMapper;
  /** Ya validados como identificadores SQL simples (defaults en `D1_STORAGE_DEFAULTS`). */
  settingsTable: string;
  deployStatusKey: string;
  revField: string;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const NO_MAPPER = 'cms-worker: storage d1 sin mapper';

function ident(name: string, what: string): string {
  if (!IDENT.test(name)) throw new Error(`cms-worker: identificador SQL inválido en ${what}`);
  return `"${name}"`;
}

/** Sentencia que solo falla (y revierte el batch) cuando la condición es falsa. */
const GUARD_FAIL = `json('cms-worker: guard')`;

interface VersionTokens {
  items: string;
  doc: unknown;
}

const GUARD_ABORTED = Symbol('guard-aborted');

/** Storage D1 sobre el esquema del sitio vía mappers. */
export function createD1Storage(options: D1StorageOptions): CmsStorage {
  const { db, revField } = options;
  const settingsTable = ident(options.settingsTable, 'settingsTable');
  const deployStatusKey = options.deployStatusKey;

  const need = (): { items: D1ItemMapper<any, any>; data: D1DataMapper } => {
    if (!options.items || !options.data) throw new Error(NO_MAPPER);
    return { items: options.items, data: options.data };
  };

  // ------------------------------------------------------------------ versiones (guard)

  const itemTokenSql = (m: D1ItemMapper<any, any>) => {
    const t = ident(m.versionColumn.table, 'versionColumn.table');
    const id = ident(m.versionColumn.id, 'versionColumn.id');
    const col = ident(m.versionColumn.column, 'versionColumn.column');
    // Todas las filas (activas y en papelera): cualquier alta, baja o escritura cambia el token.
    return `SELECT json_group_array(json_array(${id}, ${col})) AS v FROM (SELECT ${id}, ${col} FROM ${t} ORDER BY ${id})`;
  };

  /**
   * `versionQuery.sql` sin `;` final. Se embebe entre saltos de línea (un comentario `-- ...` al final no
   * se come el resto). `v` debería ser TEXT: un INTEGER mayor que 2^53 pierde precisión al ir y volver
   * por JS y el guard abortaría siempre.
   */
  const docSql = (d: D1DataMapper) => d.versionQuery.sql.trim().replace(/;+\s*$/, '');

  const tokenStatements = (m: D1ItemMapper<any, any>, d: D1DataMapper): D1PreparedStatement[] => [
    db.prepare(itemTokenSql(m)),
    db.prepare(`SELECT v FROM (\n${docSql(d)}\n)`).bind(...(d.versionQuery.params ?? [])),
  ];

  const tokensFrom = (it: D1Result<{ v: unknown }> | undefined, doc: D1Result<{ v: unknown }> | undefined): VersionTokens => ({
    items: String(it?.results[0]?.v ?? '[]'),
    doc: doc?.results[0]?.v ?? null,
  });

  const sameTokens = (a: VersionTokens, b: VersionTokens) => a.items === b.items && Object.is(a.doc, b.doc);

  async function readTokens(m: D1ItemMapper<any, any>, d: D1DataMapper): Promise<VersionTokens> {
    // Un batch = una transacción: ambos tokens del mismo instante.
    let res: D1Result<{ v: unknown }>[];
    try {
      res = await db.batch<{ v: unknown }>(tokenStatements(m, d));
    } catch (err) {
      // Error de configuración del sitio (SQL o cantidad de `params` que no coincide con los `?`).
      // Se loguea solo el tipo: el mensaje podría incluir datos.
      console.error('cms-worker: falló la lectura de versiones d1 (revisar versionColumn y versionQuery.sql/params)', err instanceof Error ? err.name : 'error');
      throw new Error('cms-worker: no se pudieron leer las versiones d1 (versionColumn / versionQuery)', { cause: err });
    }
    return tokensFrom(res[0], res[1]);
  }

  function guardStatements(m: D1ItemMapper<any, any>, d: D1DataMapper, t: VersionTokens): D1PreparedStatement[] {
    return [
      db.prepare(`SELECT CASE WHEN (SELECT v FROM (${itemTokenSql(m)})) IS ?1 THEN 1 ELSE ${GUARD_FAIL} END AS ok`).bind(t.items),
      // La consulta del sitio va primero (CTE) para que sus `?` se numeren antes que el del token.
      db
        .prepare(`WITH cms_guard_doc AS (\n${docSql(d)}\n) SELECT CASE WHEN (SELECT v FROM cms_guard_doc) IS ? THEN 1 ELSE ${GUARD_FAIL} END AS ok`)
        .bind(...(d.versionQuery.params ?? []), t.doc),
    ];
  }

  // ------------------------------------------------------------------ helpers

  const revOf = (m: D1ItemMapper<any, any>, x: unknown) => stableHash(m.editable(x));

  function panelItem(m: D1ItemMapper<any, any>, s: unknown): Record<string, unknown> {
    return { ...m.toPanel(s), [revField]: revOf(m, s) };
  }

  function invalid(err: unknown): ItemSaveResult | null {
    if (!isCmsValidationError(err)) return null;
    const details = (err as { details?: unknown }).details;
    return {
      ok: false,
      invalid: true,
      error: err.message,
      ...(Array.isArray(details) && details.length ? { details: details.map(String) } : {}),
    };
  }

  /** Flags del documento del intento que falló (por si el batch sí se había aplicado; ver L3 abajo). */
  interface DocFlags {
    deployNeeded: boolean;
    siteChanged: boolean;
    settingsChanged: boolean;
  }

  type Attempt =
    | ItemSaveResult
    | { [GUARD_ABORTED]: true; conflicts: ItemConflict[]; dataConflict: boolean; flags: DocFlags };

  async function attemptSave(
    m: D1ItemMapper<any, any>,
    d: D1DataMapper,
    input: ItemSaveInput,
    incoming: unknown[] | undefined,
    /** Flags del intento anterior si su batch falló con los tokens cambiados. */
    prevAborted?: DocFlags,
  ): Promise<Attempt> {
    const now = Date.now();
    const tokens = await readTokens(m, d);
    const [current, stored] = await Promise.all([
      input.data ? d.load(db) : Promise.resolve(null),
      incoming ? m.load(db) : Promise.resolve([] as unknown[]),
    ]);

    const plan: ItemSyncPlan<unknown> | null = incoming
      ? planItemSync({ mapper: m, stored, incoming, ...(input.knownItems ? { knownItems: input.knownItems } : {}), now })
      : null;
    const dataAction: DataSyncAction | null = input.data
      ? planDataSync({
          currentRev: stableHash(current),
          incomingRev: stableHash(input.data),
          ...(input.knownDataRev !== undefined ? { knownDataRev: input.knownDataRev } : {}),
        })
      : null;
    const conflicts = plan?.conflicts ?? [];
    const dataConflict = dataAction === 'conflict';
    if (!input.force && (conflicts.length > 0 || dataConflict)) {
      return { ok: false, conflict: true, conflicts, dataConflict };
    }

    let doc: Awaited<ReturnType<D1DataMapper['plan']>> | null = null;
    if (input.data && dataAction !== 'skip') {
      try {
        doc = await d.plan(db, input.data, now);
      } catch (err) {
        const inv = invalid(err);
        if (inv) return inv;
        throw err;
      }
    }

    const docStatements = doc?.changed ? doc.statements : [];
    const writes: D1PreparedStatement[] = [
      ...docStatements,
      ...(plan && plan.remove.length ? m.removeStatements(db, plan.remove, now) : []),
      ...(plan && plan.write.length ? await m.upsertStatements(db, plan.write, now) : []),
    ];

    const flags: DocFlags = {
      deployNeeded: Boolean(doc?.changed && doc.deployNeeded),
      // Igual que el sitio: `siteChanged` = cambió la parte estática (el panel lo usa para avisar del
      // deploy); `settingsChanged` = lo que diga el mapper o, si no lo dice, que cambió el documento.
      siteChanged: Boolean(doc?.changed && doc.deployNeeded),
      settingsChanged: Boolean(doc?.changed && (doc.settingsChanged ?? true)),
    };

    let written = false;
    // Tokens tras la escritura, leídos dentro del mismo batch (o los iniciales si no se escribe).
    let expected = tokens;
    if (writes.length > 0) {
      const batch = [...guardStatements(m, d, tokens), ...writes, ...(m.cleanupStatements?.(db) ?? []), ...tokenStatements(m, d)];
      try {
        const res = await db.batch<{ v: unknown }>(batch);
        written = true;
        expected = tokensFrom(res[res.length - 2], res[res.length - 1]);
      } catch (err) {
        // ¿Abortó el guard? Se confirma comparando los tokens (no se depende del mensaje de error).
        let after: VersionTokens;
        try {
          after = await readTokens(m, d);
        } catch {
          throw err;
        }
        if (!sameTokens(after, tokens)) {
          return { [GUARD_ABORTED]: true, conflicts, dataConflict, flags };
        }
        throw err;
      }
    }

    // revs/dataRev se recalculan fuera del batch: solo valen si nadie escribió entre el batch (o la
    // lectura inicial, si no se escribió) y la recarga. Si alguien escribió, se devuelve '' (versión
    // desconocida): el próximo save del panel da conflicto en vez de pisar la escritura ajena.
    const [after, docAfter] = await Promise.all([
      plan && plan.sent.length ? m.load(db, plan.sent) : Promise.resolve([] as unknown[]),
      d.load(db),
    ]);
    const now2 = await readTokens(m, d);
    const itemsOk = now2.items === expected.items;
    const docOk = Object.is(now2.doc, expected.doc);
    let revs: Record<string, string> | null = null;
    if (plan) {
      revs = Object.fromEntries(after.filter((s) => m.isActive(s)).map((s) => [m.id(s), itemsOk ? revOf(m, s) : '']));
    }

    // L3: el intento anterior falló con los tokens cambiados y este no tiene nada que escribir. Puede
    // ser que el batch anterior SÍ se haya aplicado (error en la respuesta). Se informa como escrito
    // con sus flags: a lo sumo sobra un onWrite / una evaluación de deploy, nunca falta.
    const committedBefore = !written && writes.length === 0 && prevAborted !== undefined;
    const f = written ? flags : committedBefore ? prevAborted : { deployNeeded: false, siteChanged: false, settingsChanged: false };
    return {
      ok: true,
      written: written || committedBefore,
      deployNeeded: f.deployNeeded,
      siteChanged: f.siteChanged,
      settingsChanged: f.settingsChanged,
      dataSkipped: dataAction === 'skip',
      stats: plan?.stats ?? null,
      revs,
      dataRev: docOk ? stableHash(docAfter) : '',
    };
  }

  // ------------------------------------------------------------------ settings

  async function readSettingsRow(key: string): Promise<unknown> {
    const row = await db.prepare(`SELECT value FROM ${settingsTable} WHERE key = ?1`).bind(key).first<{ value: string }>();
    if (!row) return null;
    try {
      return JSON.parse(row.value) as unknown;
    } catch {
      return null;
    }
  }

  // Los métodos que requieren mapper llaman `need()` de forma síncrona (antes de crear la promesa), igual
  // que el stub previo: el error se propaga como rechazo del llamador sin promesas intermedias rechazadas.
  function loadItems(): Promise<ItemLoadResult> {
    return loadItemsWith(need());
  }

  async function loadItemsWith({ items: m, data: d }: { items: D1ItemMapper<any, any>; data: D1DataMapper }): Promise<ItemLoadResult> {
    const [data, stored] = await Promise.all([d.load(db), m.load(db)]);
    return { data, dataRev: stableHash(data), items: (stored as unknown[]).map((s) => panelItem(m, s)) };
  }

  async function loadWith(mm: { items: D1ItemMapper<any, any>; data: D1DataMapper }): Promise<LoadResult> {
    const r = await loadItemsWith(mm);
    const revs = Object.fromEntries(r.items.map((x) => [String(x.id ?? ''), String(x[revField] ?? '')]));
    return {
      data: r.data,
      products: { [mm.items.collection]: r.items },
      extra: {},
      rev: stableHash({ dataRev: r.dataRev, revs }),
      source: 'd1',
    };
  }

  async function publicDataWith({ items: m, data: d }: { items: D1ItemMapper<any, any>; data: D1DataMapper }) {
    const [data, stored] = await Promise.all([d.load(db), m.load(db)]);
    // Solo activos y nunca ocultos; con `publicView` la vista la decide el sitio.
    const visible = (stored as unknown[]).filter((s) => m.isActive(s) && m.toPanel(s).hidden !== true);
    const items = visible.map((s) => {
      if (m.publicView) return m.publicView(s);
      const { deletedAt: _d, deletedReason: _r, ...rest } = m.toPanel(s);
      delete rest[revField];
      return rest;
    });
    return { data: data as SiteData, products: { [m.collection]: items }, extra: {}, source: 'd1' as const };
  }

  // ------------------------------------------------------------------ API

  return {
    load(): Promise<LoadResult> {
      const mm = need();
      return loadWith(mm);
    },

    save(): Promise<never> {
      need();
      return Promise.reject(new Error('cms-worker: storage d1 no soporta save() clásico (usar saveItems)'));
    },

    publicData() {
      return publicDataWith(need());
    },

    async getSettings(): Promise<Settings> {
      let raw: unknown;
      try {
        raw = await readSettingsRow(deployStatusKey);
      } catch {
        return {};
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const { lastDeployAt, lastDeployStatus } = raw as { lastDeployAt?: unknown; lastDeployStatus?: unknown };
      if (typeof lastDeployAt !== 'string' || !lastDeployAt) return {};
      const status = typeof lastDeployStatus === 'number' ? lastDeployStatus : undefined;
      return {
        lastDeploy: {
          at: lastDeployAt,
          ok: status !== undefined && status >= 200 && status < 300,
          ...(status !== undefined ? { status } : {}),
        },
      };
    },

    async saveSettings(patch: Partial<Settings>): Promise<void> {
      // Solo `lastDeploy` se persiste con d1 (`deployHookUrl` nunca; el hook sale del secret).
      if (!('lastDeploy' in patch)) return;
      const ld = patch.lastDeploy;
      if (ld === undefined) {
        await db.prepare(`DELETE FROM ${settingsTable} WHERE key = ?1`).bind(deployStatusKey).run();
        return;
      }
      const value = {
        lastDeployAt: ld.at,
        // Sin status (timeout o error de red) => 'network_error', como el sitio.
        lastDeployStatus: typeof ld.status === 'number' ? ld.status : 'network_error',
      };
      await db
        .prepare(
          `INSERT INTO ${settingsTable} (key, value, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(deployStatusKey, JSON.stringify(value), Date.now())
        .run();
    },

    referencedImageKeys(): Promise<Set<string>> {
      return need().items.referencedImageKeys(db);
    },

    loadItems,

    saveItems(input: ItemSaveInput): Promise<ItemSaveResult> {
      return saveItemsWith(need(), input);
    },
  };

  async function saveItemsWith(
    { items: m, data: d }: { items: D1ItemMapper<any, any>; data: D1DataMapper },
    input: ItemSaveInput,
  ): Promise<ItemSaveResult> {
    let incoming: unknown[] | undefined;
    if (input.items) {
      try {
        incoming = m.normalize(input.items, input.context);
        // Defensa: la librería no confía en que el mapper rechace ids repetidos.
        assertUniqueIds(m, incoming);
      } catch (err) {
        const inv = invalid(err);
        if (inv) return inv;
        throw err;
      }
    }
    let last: { conflicts: ItemConflict[]; dataConflict: boolean; flags?: DocFlags } = { conflicts: [], dataConflict: false };
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await attemptSave(m, d, input, incoming, last.flags);
      if (!(GUARD_ABORTED in r)) return r;
      last = r;
    }
    return { ok: false, conflict: true, conflicts: last.conflicts, dataConflict: last.dataConflict, concurrent: true };
  }
}
