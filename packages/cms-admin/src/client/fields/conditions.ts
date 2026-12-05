import type { ShowWhen } from '../../config/types';
import { getPath } from '../paths';
import { isEmpty } from './common';

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const primitive = (v: unknown): boolean => ['string', 'number', 'boolean'].includes(typeof v);
  return primitive(a) && primitive(b) && String(a) === String(b);
}

/**
 * ¿Se muestra el campo? `values` es el objeto de datos (con rutas con puntos).
 * Si el campo del que depende está vacío (datos viejos) se muestra igual, para no perder información.
 */
export function matchesShowWhen(showWhen: ShowWhen | undefined, values: unknown): boolean {
  if (!showWhen) return true;
  const dep = getPath(values, showWhen.field);
  if (isEmpty(dep)) return true;
  if ('equals' in showWhen) return same(dep, showWhen.equals);
  if ('in' in showWhen) return Array.isArray(showWhen.in) && showWhen.in.some((v) => same(dep, v));
  if ('notIn' in showWhen) return !(Array.isArray(showWhen.notIn) && showWhen.notIn.some((v) => same(dep, v)));
  return true;
}

/** Nombres de campo de los que dependen otros (para repintar solo cuando cambian). */
export function dependencyNames(fields: readonly { showWhen?: ShowWhen }[]): Set<string> {
  return new Set(fields.flatMap((f) => (f.showWhen ? [f.showWhen.field] : [])));
}
