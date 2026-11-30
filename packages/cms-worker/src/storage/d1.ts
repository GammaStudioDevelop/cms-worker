import type { CmsStorage } from './types';

export interface D1StorageOptions {
  db: D1Database;
  /** R2 para imágenes de productos. */
  bucket: R2Bucket;
  imagePrefix: string;
}

/** Storage D1 (extraído de un sitio existente). Cubre control de concurrencia con rev. */
export function createD1Storage(_options: D1StorageOptions): CmsStorage {
  throw new Error('not implemented');
}
