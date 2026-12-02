/** Documento de datos del sitio (data.json). Opaco para la librería. */
export type SiteData = Record<string, unknown>;

/**
 * Documento de colecciones (products.json). Opaco: cada colección configurada
 * (`products`, `accessories`...) es un array; pueden existir campos extra como `migrated`.
 */
export type ProductsDoc = Record<string, unknown>;

/** Settings privados (nunca accesibles por /images ni /api/public). */
export interface Settings {
  /** Deploy hook guardado desde el panel (solo si `deploy.allowPanelHook`). Nunca se devuelve por la API. */
  deployHookUrl?: string;
  lastDeploy?: { at: string; ok: boolean; status?: number };
  [key: string]: unknown;
}

export interface LoadResult {
  data: SiteData | null;
  products: ProductsDoc | null;
  /** Colecciones configuradas distintas de `products` (p. ej. `accessories` en la variante B). Null si no existen. */
  extra: Record<string, ProductsDoc | null>;
  rev: string;
  /** 'r2' si hay datos guardados, 'empty' si no (el panel lo usa). `r2-json` nunca devuelve 'd1'. */
  source: 'r2' | 'empty' | 'd1';
}

export interface SaveInput {
  data?: SiteData;
  products?: ProductsDoc;
  /** Colecciones adicionales a guardar (clave = nombre configurado, p. ej. `accessories`). Las no configuradas se ignoran. */
  extra?: Record<string, ProductsDoc>;
  /** Sin knownRev = last-write-wins (con backup .prev). */
  knownRev?: string;
  force?: boolean;
}

export type SaveResult =
  | {
      ok: true;
      rev: string;
      /** true si se escribió algo (el router dispara el hook solo si hubo escritura, una vez por save). */
      written: boolean;
      /**
       * Keys de imágenes de ítems eliminados por este save (calculadas contra la versión que ganó el put)
       * que ya no están referenciadas en ninguna colección ni en data.json. El router decide borrarlas.
       */
      removedImageKeys: string[];
    }
  | { ok: false; conflict: true; currentRev: string }
  /** El router lo traduce a 400 { code: 'duplicate_id', ids }. */
  | { ok: false; duplicate: true; collection: string; ids: string[] };

export interface CmsStorage {
  /** Contrato del panel: { data, products, rev }. */
  load(): Promise<LoadResult>;
  /** Guarda con control de concurrencia (knownRev); devuelve conflicto si otro guardó antes (req. rev opcional). */
  save(input: SaveInput): Promise<SaveResult>;
  /** Lo que lee el build. Incluye los ocultos; solo quita internalFields si el sitio los configura (req. 5). */
  publicData(): Promise<{
    /** null si el documento no existe (el build de los sitios lo espera así). */
    data: SiteData | null;
    products: ProductsDoc | null;
    extra: Record<string, ProductsDoc | null>;
    /** `r2-json` nunca devuelve 'd1'. */
    source: 'r2' | 'empty' | 'd1';
  }>;
  /** Settings privados (deploy hook, último deploy). */
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  /** Keys de imágenes en uso (comparación exacta de keys, no substring). */
  referencedImageKeys(): Promise<Set<string>>;
  /**
   * Protocolo por ítem (solo storages que lo soportan: d1). El router elige el protocolo por
   * `config.storage.kind`, nunca por la presencia de estos métodos (`lazyStorage` siempre los expone).
   */
  loadItems?(): Promise<ItemLoadResult>;
  saveItems?(input: ItemSaveInput): Promise<ItemSaveResult>;
}

// ============================================================================
// Protocolo por ítem (storage d1). CONTRATO CONGELADO en el paso 0 (ver docs/diseno-d1.md,
// sección "Contrato congelado"). Cambios solo coordinados entre los agentes A y B.
// ============================================================================

/** Conflicto detallado por ítem. `name` es el nombre visible (lo da el mapper). */
export interface ItemConflict {
  id: string;
  name: string;
  reason: 'edited' | 'deleted';
}

/** Contadores que devuelve el save por ítem (mismas claves que espera el panel). */
export interface ItemSyncStats {
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  preserved: number;
  keptServer: number;
  trashedElsewhere: number;
}

export interface ItemLoadResult {
  data: SiteData;
  dataRev: string;
  /** Ítems activos en formato del panel, en el orden del panel, cada uno con el campo de rev (`revField`, default `_rev`). */
  items: Record<string, unknown>[];
}

/** Contexto para normalizar URLs de imagen (lo arma el router desde la request y la config). */
export interface ItemSaveContext {
  /** Origen público del sitio para URLs absolutas de imagen (p. ej. `https://example.com`). */
  imageOrigin: string;
  /** Hosts propios (site.url, canonicalHost, host de la request). */
  ownHosts: string[];
}

export interface ItemSaveInput {
  data?: SiteData;
  /** Lista cruda del panel (todavía sin normalizar; la normaliza `mapper.normalize`). */
  items?: unknown[];
  /** id → rev que conocía el panel (`''` = desconocido). Ausente = modo clásico (la lista es la verdad completa). */
  knownItems?: Map<string, string>;
  /** dataRev que conocía el panel. Solo si vino como string. */
  knownDataRev?: string;
  /** Salta el 409 del plan, pero respeta `keepServer`/`skip` y el guard atómico. */
  force?: boolean;
  context: ItemSaveContext;
}

export type ItemSaveResult =
  | {
      ok: true;
      /** true si el batch escribió algo. El router llama `onWrite` solo si es true. */
      written: boolean;
      /** El router dispara el hook solo si es true (en d1: lo decide `D1DataMapper.plan`). */
      deployNeeded: boolean;
      /** Cambió la parte estática del sitio (igual a `deployNeeded`); el panel lo usa para el aviso de deploy. */
      siteChanged: boolean;
      /** Cambió algo del documento (incluye settings no estáticos, p. ej. lifecycle). */
      settingsChanged: boolean;
      /** El documento no se aplicó porque el panel no lo tocó y cambió en el servidor (plan `skip`). */
      dataSkipped: boolean;
      /** null si no vino `items`. */
      stats: ItemSyncStats | null;
      /** id → rev nuevo, solo de los enviados que quedaron activos. null si no vino `items`. */
      revs: Record<string, string> | null;
      /** dataRev tras el guardado (igual al de un `loadItems` posterior). */
      dataRev: string;
    }
  | {
      ok: false;
      conflict: true;
      conflicts: ItemConflict[];
      dataConflict: boolean;
      /**
       * true si el guard atómico detectó una escritura concurrente entre la lectura y el batch y no se
       * pudo resolver con un replanificado. Nada escrito. Puede venir con `conflicts: []`.
       */
      concurrent?: boolean;
    }
  /** El router lo traduce a 400 `{ success:false, error, code:'validation_error', details }`. */
  | { ok: false; invalid: true; error: string; details?: string[] };

// ---------------------------------------------------------------------------- mappers (los aporta el sitio)

/** Columna de versión de los ítems para el guard atómico. Identificadores SQL simples (se validan en validateConfig). */
export interface D1VersionColumn {
  /** Tabla (p. ej. 'products'). */
  table: string;
  /** Columna id (p. ej. 'id'). */
  id: string;
  /** Columna que cambia en TODA escritura de campos editables (p. ej. 'updated_at'). */
  column: string;
}

/** Consulta de versión del documento: una fila con una columna `v` (string o número) que cambia si cambia el documento. */
export interface D1VersionQuery {
  sql: string;
  params?: unknown[];
}

/**
 * Traduce entre el esquema D1 del sitio y el formato de ítems del panel. La librería es dueña del
 * protocolo (revs, plan, conflictos, batch, guard, respuestas); el mapper solo conoce el esquema.
 * Validación: lanzar `CmsValidationError(message, details)` (de `storage/errors`).
 */
export interface D1ItemMapper<Item = unknown, Stored = Item> {
  /** Nombre de la colección en el payload del panel (p. ej. 'products'). */
  collection: string;
  id(x: Item | Stored): string;
  /** Nombre visible en los conflictos. */
  name(s: Stored): string;
  /** Valida y normaliza la lista del panel. Ids repetidos => CmsValidationError. */
  normalize(raw: unknown[], ctx: ItemSaveContext): Item[];
  /** Sin ids: activos (fuera de la papelera) en el orden del panel. Con ids: esos, estén donde estén. */
  load(db: D1Database, ids?: string[]): Promise<Stored[]>;
  isActive(s: Stored): boolean;
  /** Lo que entra en el rev (solo campos que edita el panel). rev = stableHash(editable(x)). */
  editable(x: Item | Stored): unknown;
  /** Ajusta el entrante contra el guardado (fechas). forceWrite = trae un override de un campo del servidor (nunca "sin cambios"). */
  prepare(item: Item, stored: Stored | undefined, now: number): { item: Item; forceWrite: boolean };
  /** Formato del panel, sin rev (la librería agrega `revField`). */
  toPanel(s: Stored): Record<string, unknown>;
  /** Sentencias de alta/modificación. DEBEN actualizar `versionColumn.column`. */
  upsertStatements(db: D1Database, items: Item[], now: number): Promise<D1PreparedStatement[]>;
  /** Papelera o borrado (decide el sitio). DEBEN actualizar `versionColumn.column` si no borran la fila. */
  removeStatements(db: D1Database, ids: string[], now: number): D1PreparedStatement[];
  /** Limpieza al final del batch (índices auxiliares, huérfanos). */
  cleanupStatements?(db: D1Database): D1PreparedStatement[];
  /** Keys de R2 en uso, incluidos los ítems en papelera. */
  referencedImageKeys(db: D1Database): Promise<Set<string>>;
  /** Vista para /api/public/data (opcional; default `toPanel` sin rev ni campos de papelera). */
  publicView?(s: Stored): Record<string, unknown>;
  /**
   * Obligatoria: guard atómico por ítem. La librería lee las versiones ANTES de `load` (una escritura
   * en medio solo puede producir un conflicto de más, nunca uno de menos) y, dentro del mismo
   * `db.batch`, aborta la transacción si alguna versión leída cambió o si apareció/desapareció una fila.
   */
  versionColumn: D1VersionColumn;
}

/** Documento del sitio (data). */
export interface D1DataMapper {
  load(db: D1Database): Promise<SiteData>;
  /** Valida (CmsValidationError) y arma las sentencias. changed=false => statements vacío. */
  plan(
    db: D1Database,
    data: SiteData,
    now: number,
  ): Promise<{
    statements: D1PreparedStatement[];
    changed: boolean;
    /** true si cambió la parte "estática" del documento (dispara el deploy). */
    deployNeeded: boolean;
    /** true si cambiaron settings no estáticos (se reporta como `settingsChanged`). */
    settingsChanged?: boolean;
  }>;
  /**
   * Obligatoria: guard atómico del documento. Se lee antes de `load` y se re-verifica dentro del
   * mismo `db.batch` (aborta si `v` cambió). Debe cubrir todas las tablas que componen el documento.
   */
  versionQuery: D1VersionQuery;
}
