/**
 * Paso 0 (contrato congelado). Lo usan los mappers del sitio y el adaptador d1 (agente B);
 * el router (agente A) solo ve el resultado `{ ok:false, invalid:true }` de `saveItems`.
 */

/** Error de validación de un mapper: `saveItems` lo convierte en `{ ok:false, invalid:true, error, details }`. */
export class CmsValidationError extends Error {
  readonly details: string[] | undefined;

  constructor(message: string, details?: string[]) {
    super(message);
    this.name = 'CmsValidationError';
    this.details = details;
  }
}

export function isCmsValidationError(err: unknown): err is CmsValidationError {
  return err instanceof CmsValidationError || (err instanceof Error && err.name === 'CmsValidationError');
}
