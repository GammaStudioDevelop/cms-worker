/**
 * Pestañas temporales (`lifetime: "temporal"`): única fuente del estado de vigencia de un ítem.
 * Funciones puras sobre fechas de calendario 'YYYY-MM-DD' (sin horas): "hoy" lo decide quien llama
 * con `todayISO(site.timeZone)`, así el cálculo respeta la zona horaria configurada del sitio.
 *
 * - sin fecha de fin (o inválida) = permanente: no tiene estado (`null`);
 * - fin anterior a hoy = `expired`; fin dentro de hoy + aviso = `expiring` (el día de hoy cuenta como "por vencer");
 * - el resto = `active`.
 */
import type { TemporalConfig } from '../config/types.ts';
import { todayISO } from './format';
import { getPath } from './paths';

export type TemporalState = 'active' | 'expiring' | 'expired';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' de un valor de fecha del ítem (texto ISO, con o sin hora, o milisegundos). null si no es una fecha. */
export function toISODate(value: unknown, timeZone?: string): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return todayISO(timeZone, new Date(value));
  if (typeof value !== 'string') return null;
  const m = ISO_DATE.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d, 12));
  return probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function utcNoon(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 12));
}

const toIso = (date: Date): string => date.toISOString().slice(0, 10);

export function addDays(iso: string, days: number): string {
  const date = utcNoon(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return toIso(date);
}

/** Suma meses de calendario; si el día no existe en el mes destino queda el último (31 ene + 1 mes = 28/29 feb). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const total = (y! * 12 + (m! - 1)) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate();
  return toIso(new Date(Date.UTC(year, month, Math.min(d!, last), 12)));
}

/** Días de calendario entre dos fechas (`to` - `from`; negativo si `to` es anterior). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcNoon(to).getTime() - utcNoon(from).getTime()) / DAY_MS);
}

function fromData(path: string | undefined, data: unknown): number {
  return path ? Number(getPath(data, path.replace(/^data\./, ''))) : NaN;
}

/** Días de aviso: el valor de `data.<ruta>` si es válido (>= 0); si no, el default de la config. */
export function warningDaysOf(temporal: TemporalConfig, data: unknown): number {
  const v = fromData(temporal.warningDays.from, data);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : temporal.warningDays.default;
}

/** Meses de vida inicial: `data.<ruta>` si es un entero >= 1; si no, el default de la config. */
export function durationMonthsOf(temporal: TemporalConfig, data: unknown): number {
  const v = fromData(temporal.durationMonths.from, data);
  return Number.isInteger(v) && v >= 1 ? v : temporal.durationMonths.default;
}

/** Fecha de fin del ítem (null si no tiene: permanente). */
export function endDateOf(item: unknown, temporal: TemporalConfig): string | null {
  return toISODate(getPath(item, temporal.endField));
}

/** Estado de vigencia (null si el ítem no tiene fecha de fin o no hay config temporal). */
export function temporalState(item: unknown, temporal: TemporalConfig | undefined, data: unknown, today: string): TemporalState | null {
  if (!temporal) return null;
  const end = endDateOf(item, temporal);
  if (!end) return null;
  if (end < today) return 'expired';
  return end <= addDays(today, warningDaysOf(temporal, data)) ? 'expiring' : 'active';
}

/** Días que faltan para el fin (0 = vence hoy; negativo = ya venció). null si no tiene fecha de fin. */
export function daysLeft(item: unknown, temporal: TemporalConfig | undefined, today: string): number | null {
  if (!temporal) return null;
  const end = endDateOf(item, temporal);
  return end ? daysBetween(today, end) : null;
}

/** Fin calculado para un ítem nuevo: inicio + meses de vida (`durationMonths`). */
export function defaultEnd(start: string, temporal: TemporalConfig, data: unknown): string {
  return addMonths(start, durationMonthsOf(temporal, data));
}

/** Primera fecha de fin válida si se edita a mano: hoy + `minDays`. */
export function minEndDate(temporal: TemporalConfig, today: string): string {
  return addDays(today, temporal.minDays);
}

// --- Extender -----------------------------------------------------------------------------------

/** Meses válidos para extender: entero entre 1 y `extend.max`. */
export function isValidExtension(months: unknown, temporal: TemporalConfig): months is number {
  return typeof months === 'number' && Number.isInteger(months) && months >= 1 && months <= temporal.extend.max;
}

/** Texto de un campo de meses -> entero válido o null. */
export function parseMonths(text: unknown, temporal: TemporalConfig): number | null {
  const s = String(text ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return isValidExtension(n, temporal) ? n : null;
}

/** Meses sugeridos al extender: los de vida inicial, dentro del rango permitido. */
export function defaultExtension(temporal: TemporalConfig, data: unknown): number {
  return Math.min(temporal.extend.max, Math.max(1, durationMonthsOf(temporal, data)));
}

/** Nuevo fin al extender `months`: desde el fin actual, o desde hoy si ya venció o no tenía (mismo criterio que el panel D1). */
export function extendedEnd(currentEnd: string | null, months: number, today: string): string {
  const base = currentEnd && currentEnd > today ? currentEnd : today;
  return addMonths(base, months);
}

/** Config con los ajustes que informó el servidor (`temporalEndpoints.list`); lo no informado queda como está. */
export function withServerSettings(temporal: TemporalConfig, settings: { expirationMonths?: unknown; warningDays?: unknown } | null | undefined): TemporalConfig {
  if (!settings) return temporal;
  const months = Number(settings.expirationMonths);
  const warning = Number(settings.warningDays);
  return {
    ...temporal,
    durationMonths: Number.isInteger(months) && months >= 1 ? { default: months } : temporal.durationMonths,
    warningDays: Number.isFinite(warning) && warning >= 0 ? { default: Math.floor(warning) } : temporal.warningDays,
  };
}

// --- Presentación -------------------------------------------------------------------------------

/** "hoy", "mañana", "en 5 días", "ayer", "hace 3 días". */
export function relativeDays(left: number): string {
  if (left === 0) return 'hoy';
  if (left === 1) return 'mañana';
  if (left === -1) return 'ayer';
  return left > 0 ? `en ${left} días` : `hace ${-left} días`;
}

export function stateLabel(state: TemporalState): string {
  return state === 'expired' ? 'Vencido' : state === 'expiring' ? 'Por vencer' : 'Vigente';
}

export function countByState(items: readonly unknown[], temporal: TemporalConfig | undefined, data: unknown, today: string): Record<TemporalState, number> {
  const out: Record<TemporalState, number> = { active: 0, expiring: 0, expired: 0 };
  for (const item of items) {
    const s = temporalState(item, temporal, data, today);
    if (s) out[s]++;
  }
  return out;
}
