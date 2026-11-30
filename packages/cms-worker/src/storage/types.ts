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
  /** 'r2' si hay datos guardados, 'empty' si no (el panel lo usa). */
  source: 'r2' | 'empty';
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
    source: 'r2' | 'empty';
  }>;
  /** Settings privados (deploy hook, último deploy). */
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  /** Keys de imágenes en uso (comparación exacta de keys, no substring). */
  referencedImageKeys(): Promise<Set<string>>;
}
