/** Formatos con Intl. Los valores por defecto son es-AR / ARS / America/Argentina/Buenos_Aires (`site.*`). */

export interface FormatConfig {
  locale: string;
  currency: string;
  timeZone: string;
}

const config: FormatConfig = {
  locale: 'es-AR',
  currency: 'ARS',
  timeZone: 'America/Argentina/Buenos_Aires',
};

/** Aplica `site.locale/currency/timeZone`. */
export function configureFormat(next: Partial<FormatConfig>): FormatConfig {
  for (const k of ['locale', 'currency', 'timeZone'] as const) {
    const v = next[k];
    if (typeof v === 'string' && v) config[k] = v;
  }
  return { ...config };
}

export function getFormatConfig(): FormatConfig {
  return { ...config };
}

export function formatCurrency(value: unknown, opts: Partial<Pick<FormatConfig, 'locale' | 'currency'>> = {}): string {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (value === null || value === undefined || value === '' || !Number.isFinite(n)) return '';
  return new Intl.NumberFormat(opts.locale ?? config.locale, {
    style: 'currency',
    currency: opts.currency ?? config.currency,
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Convierte a Date; 'YYYY-MM-DD' se toma como fecha de calendario (sin corrimiento por zona). */
function toDate(value: unknown): { date: Date; calendarOnly: boolean } | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : { date: value, calendarOnly: false };
  if (typeof value === 'number') return { date: new Date(value), calendarOnly: false };
  if (typeof value !== 'string' || !value.trim()) return null;
  const m = DATE_ONLY.exec(value.trim());
  if (m) return { date: new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, 12)), calendarOnly: true };
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : { date: d, calendarOnly: false };
}

export function formatDate(
  value: unknown,
  opts: Partial<Pick<FormatConfig, 'locale' | 'timeZone'>> & { style?: 'short' | 'medium' | 'long' } = {},
): string {
  const parsed = toDate(value);
  if (!parsed) return '';
  return new Intl.DateTimeFormat(opts.locale ?? config.locale, {
    dateStyle: opts.style ?? 'medium',
    timeZone: parsed.calendarOnly ? 'UTC' : (opts.timeZone ?? config.timeZone),
  }).format(parsed.date);
}

export function formatDateTime(value: unknown, opts: Partial<Pick<FormatConfig, 'locale' | 'timeZone'>> = {}): string {
  const parsed = toDate(value);
  if (!parsed) return '';
  return new Intl.DateTimeFormat(opts.locale ?? config.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: parsed.calendarOnly ? 'UTC' : (opts.timeZone ?? config.timeZone),
  }).format(parsed.date);
}

/**
 * Fecha en lenguaje natural: "hace un momento", "hace 2 horas", "ayer"; pasados 7 días, fecha y hora.
 * Fechas futuras o inválidas: '' (inválida) o la fecha completa (futura).
 */
export function formatRelative(value: unknown, opts: Partial<Pick<FormatConfig, 'locale' | 'timeZone'>> & { now?: Date } = {}): string {
  const parsed = toDate(value);
  if (!parsed) return '';
  const now = opts.now ?? new Date();
  const seconds = Math.round((now.getTime() - parsed.date.getTime()) / 1000);
  if (seconds < 0 || seconds >= 7 * 86400) return formatDateTime(value, opts);
  if (seconds < 60) return 'hace un momento';
  const rtf = new Intl.RelativeTimeFormat(opts.locale ?? config.locale, { numeric: 'auto' });
  if (seconds < 3600) return rtf.format(-Math.round(seconds / 60), 'minute');
  if (seconds < 86400) return rtf.format(-Math.round(seconds / 3600), 'hour');
  return rtf.format(-Math.round(seconds / 86400), 'day');
}

/** 'YYYY-MM-DD' de hoy (o de `now`) en la zona del sitio. */
export function todayISO(timeZone: string = config.timeZone, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Celular argentino: "2235060789" → "+54 9 223 506-0789". Solo con característica 11 o 223; si no, tal cual. */
export function formatPhoneAr(raw: unknown): string {
  const text = String(raw ?? '').trim();
  let digits = text.replace(/\D/g, '');
  if (digits.startsWith('549') && digits.length === 13) digits = digits.slice(3);
  else if (digits.startsWith('54') && digits.length === 12) digits = digits.slice(2);
  else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
  if (digits.length === 10 && digits.startsWith('11')) return `+54 9 11 ${digits.slice(2, 6)}-${digits.slice(6)}`;
  if (digits.length === 10 && digits.startsWith('223')) return `+54 9 223 ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return text;
}

// --- Registro de formatters por nombre (`format: "phone-ar"` en la config) ---

export type Formatter = (value: unknown) => string;
const registry = new Map<string, Formatter>([
  ['phone-ar', formatPhoneAr],
  ['currency', (v) => formatCurrency(v)],
  ['date', (v) => formatDate(v)],
  ['datetime', (v) => formatDateTime(v)],
]);

export function registerFormatter(name: string, fn: Formatter): void {
  registry.set(name, fn);
}

export function getFormatter(name: string): Formatter | undefined {
  return registry.get(name);
}

/** Aplica el formatter `name`; si no existe devuelve el valor como texto. */
export function applyFormat(name: string | undefined, value: unknown): string {
  const fn = name ? registry.get(name) : undefined;
  return fn ? fn(value) : String(value ?? '');
}
