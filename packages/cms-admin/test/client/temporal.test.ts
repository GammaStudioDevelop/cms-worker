import { describe, expect, it } from 'vitest';
import type { TemporalConfig } from '../../src/config/types';
import { todayISO } from '../../src/client/format';
import {
  addDays,
  addMonths,
  countByState,
  daysBetween,
  daysLeft,
  defaultEnd,
  defaultExtension,
  durationMonthsOf,
  endDateOf,
  extendedEnd,
  isValidExtension,
  minEndDate,
  parseMonths,
  relativeDays,
  temporalState,
  toISODate,
  warningDaysOf,
  withServerSettings,
} from '../../src/client/temporal';

const T: TemporalConfig = {
  startField: 'publishedAt',
  endField: 'expiresAt',
  durationMonths: { default: 6 },
  warningDays: { default: 14 },
  minDays: 7,
  extend: { options: [1, 3, 6, 12], max: 36, via: 'draft' },
};
const state = (end: unknown, today = '2026-06-10', t: TemporalConfig = T, data: unknown = {}) =>
  temporalState({ expiresAt: end }, t, data, today);

describe('estado temporal en los bordes', () => {
  it('sin fecha de fin (o inválida) es permanente: sin estado', () => {
    expect(state(undefined)).toBeNull();
    expect(state('')).toBeNull();
    expect(state('pronto')).toBeNull();
    expect(state('2026-02-31')).toBeNull();
    expect(temporalState({ expiresAt: '2026-06-10' }, undefined, {}, '2026-06-10')).toBeNull();
  });

  it('ayer vence, hoy y mañana están por vencer, y más allá del aviso está vigente', () => {
    expect(state('2026-06-09')).toBe('expired');
    expect(state('2026-06-10')).toBe('expiring'); // hoy: todavía no venció
    expect(state('2026-06-11')).toBe('expiring');
    expect(state('2026-06-24')).toBe('expiring'); // hoy + 14
    expect(state('2026-06-25')).toBe('active');
  });

  it('acepta fechas con hora y milisegundos', () => {
    expect(state('2026-06-09T23:59:00Z')).toBe('expired');
    expect(state(Date.parse('2026-06-30T15:00:00Z'))).toBe('active');
  });

  it('el umbral "por vencer" sale del default o de data.<ruta>', () => {
    const t = { ...T, warningDays: { from: 'data.lifecycle.warningDays', default: 7 } };
    expect(state('2026-06-20', '2026-06-10', t, {})).toBe('active'); // default 7
    expect(state('2026-06-20', '2026-06-10', t, { lifecycle: { warningDays: 10 } })).toBe('expiring');
    expect(state('2026-06-11', '2026-06-10', t, { lifecycle: { warningDays: 0 } })).toBe('active'); // 0 días: solo hoy
    expect(state('2026-06-10', '2026-06-10', t, { lifecycle: { warningDays: 0 } })).toBe('expiring');
    expect(warningDaysOf(t, { lifecycle: { warningDays: 'x' } })).toBe(7); // inválido: default
    expect(warningDaysOf(t, { lifecycle: { warningDays: -3 } })).toBe(7);
  });

  it('"hoy" depende de la zona horaria configurada', () => {
    const instant = new Date('2026-06-10T01:30:00Z'); // 22:30 del 9 en Buenos Aires, ya es 10 en UTC
    const ar = todayISO('America/Argentina/Buenos_Aires', instant);
    const utc = todayISO('UTC', instant);
    expect([ar, utc]).toEqual(['2026-06-09', '2026-06-10']);
    // El mismo ítem (fin 2026-06-09) está por vencer en Buenos Aires y vencido en UTC.
    expect(state('2026-06-09', ar)).toBe('expiring');
    expect(state('2026-06-09', utc)).toBe('expired');
  });

  it('cuenta ítems por estado y los permanentes no cuentan', () => {
    const items = [{ expiresAt: '2026-06-01' }, { expiresAt: '2026-06-12' }, { expiresAt: '2027-01-01' }, {}, { expiresAt: '' }];
    expect(countByState(items, T, {}, '2026-06-10')).toEqual({ active: 1, expiring: 1, expired: 1 });
  });
});

describe('fechas de calendario', () => {
  it('toISODate', () => {
    expect(toISODate('2026-06-10')).toBe('2026-06-10');
    expect(toISODate('2026-06-10T22:00:00Z')).toBe('2026-06-10');
    expect(toISODate(null)).toBeNull();
    expect(toISODate('10/06/2026')).toBeNull();
  });

  it('addDays y daysBetween cruzan meses y años', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-06-10', '2026-06-13')).toBe(3);
    expect(daysBetween('2026-06-10', '2026-06-08')).toBe(-2);
  });

  it('addMonths deja el último día del mes cuando el día no existe', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
    expect(addMonths('2026-06-10', 36)).toBe('2029-06-10');
  });

  it('daysLeft: hoy = 0, vencido = negativo, sin fecha = null', () => {
    expect(daysLeft({ expiresAt: '2026-06-10' }, T, '2026-06-10')).toBe(0);
    expect(daysLeft({ expiresAt: '2026-06-07' }, T, '2026-06-10')).toBe(-3);
    expect(daysLeft({}, T, '2026-06-10')).toBeNull();
    expect(endDateOf({ expiresAt: '2026-06-07' }, T)).toBe('2026-06-07');
  });

  it('relativeDays', () => {
    expect([0, 1, 5, -1, -4].map(relativeDays)).toEqual(['hoy', 'mañana', 'en 5 días', 'ayer', 'hace 4 días']);
  });
});

describe('extender', () => {
  it('valida 1..max con enteros', () => {
    expect([0, 1, 36, 37, 1.5, NaN].map((m) => isValidExtension(m, T))).toEqual([false, true, true, false, false, false]);
    const short = { ...T, extend: { ...T.extend, max: 12 } };
    expect(isValidExtension(13, short)).toBe(false);
    expect(isValidExtension(12, short)).toBe(true);
  });

  it('parseMonths acepta solo texto numérico dentro del rango', () => {
    expect(parseMonths('3', T)).toBe(3);
    expect(parseMonths(' 36 ', T)).toBe(36);
    expect(parseMonths('37', T)).toBeNull();
    expect(parseMonths('0', T)).toBeNull();
    expect(parseMonths('2.5', T)).toBeNull();
    expect(parseMonths('', T)).toBeNull();
    expect(parseMonths('-1', T)).toBeNull();
  });

  it('suma desde el fin vigente o, si ya venció o no tiene, desde hoy', () => {
    expect(extendedEnd('2026-09-10', 3, '2026-06-10')).toBe('2026-12-10');
    expect(extendedEnd('2026-06-10', 1, '2026-06-10')).toBe('2026-07-10'); // vence hoy: cuenta desde hoy
    expect(extendedEnd('2026-01-01', 2, '2026-06-10')).toBe('2026-08-10');
    expect(extendedEnd(null, 12, '2026-06-10')).toBe('2027-06-10');
  });

  it('meses de vida y extensión por defecto, dentro del rango', () => {
    const t = { ...T, durationMonths: { from: 'data.lifecycle.expirationMonths', default: 3 } };
    expect(durationMonthsOf(t, {})).toBe(3);
    expect(durationMonthsOf(t, { lifecycle: { expirationMonths: 9 } })).toBe(9);
    expect(durationMonthsOf(t, { lifecycle: { expirationMonths: 0 } })).toBe(3);
    expect(defaultEnd('2026-06-10', t, { lifecycle: { expirationMonths: 9 } })).toBe('2027-03-10');
    expect(defaultExtension({ ...t, extend: { ...t.extend, max: 2 } }, { lifecycle: { expirationMonths: 9 } })).toBe(2);
  });

  it('fin mínimo si se edita a mano: hoy + minDays', () => {
    expect(minEndDate(T, '2026-06-10')).toBe('2026-06-17');
  });

  it('los ajustes del servidor pisan meses y aviso solo si son válidos', () => {
    const merged = withServerSettings(T, { expirationMonths: 4, warningDays: 7 });
    expect(merged.durationMonths.default).toBe(4);
    expect(merged.warningDays.default).toBe(7);
    expect(withServerSettings(T, { expirationMonths: 'x', warningDays: -1 })).toEqual(T);
    expect(withServerSettings(T, null)).toBe(T);
  });
});
