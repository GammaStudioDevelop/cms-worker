import type { CmsEnv } from '../config';

/** Papelera, vencimiento y purga (solo con d1). La purga re-verifica en D1 antes de borrar de R2. */
export async function runLifecycle(_env: CmsEnv, _now?: Date): Promise<void> {
  throw new Error('not implemented');
}
