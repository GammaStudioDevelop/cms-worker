import type { CmsEnv } from '../config';

/** API pública paginada + FTS + caché KV (solo con storage d1). */
export async function handleCatalogApi(_request: Request, _env: CmsEnv): Promise<Response | null> {
  throw new Error('not implemented');
}
