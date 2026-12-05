import { describe, expect, it } from 'vitest';
import { titleWithIcon, withoutEmoji } from '../../src/client/api';
import { ICON_NAMES, hasIcon, iconPrimitives } from '../../src/icons';
import { validateConfig } from '../../src/config/index.ts';
import { baseConfig } from '../config/helpers.ts';

const USED = ['settings', 'tags', 'star', 'clock', 'eye-off', 'trash', 'shirt', 'palette', 'image', 'brand', 'box', 'tag', 'wrench', 'truck', 'scale', 'review', 'pin', 'moto', 'kitchen', 'guests', 'camera', 'bolt', 'gear'];
const GENERIC = ['home', 'info', 'users', 'calendar', 'list', 'phone', 'file', 'link'];

describe('icons', () => {
  it('hasIcon distingue nombres conocidos', () => {
    expect(hasIcon('box')).toBe(true);
    expect(hasIcon('nope')).toBe(false);
    expect(hasIcon('toString')).toBe(false);
    expect(hasIcon(undefined)).toBe(false);
    expect(iconPrimitives('nope')).toBeUndefined();
  });

  it('existen todas las claves usadas y los genéricos', () => {
    for (const name of [...USED, ...GENERIC]) expect(ICON_NAMES, name).toContain(name);
  });

  it('cada ícono tiene primitivas válidas', () => {
    for (const name of ICON_NAMES) expect(iconPrimitives(name)!.length, name).toBeGreaterThan(0);
  });
});

describe('withoutEmoji (pestaña del navegador)', () => {
  it.each([
    ['📦 Catálogo', 'Catálogo'],
    ['🗑️ Papelera', 'Papelera'],
    ['Catálogo', 'Catálogo'],
    ['👍🏽 Likes', 'Likes'],
    ['👨‍👩‍👧 Familia', 'Familia'],
    ['🇦🇷 Argentina', 'Argentina'],
    ['1️⃣ Primero', 'Primero'],
    ['⚙️Ajustes', 'Ajustes'],
    ['Ofertas 🔥 de hoy', 'Ofertas de hoy'],
    ['2024 Ventas', '2024 Ventas'],
    ['📦', ''],
  ])('%s -> %s', (input, expected) => expect(withoutEmoji(input)).toBe(expected));
});

describe('titleWithIcon: el texto queda tal cual (el panel no toca emojis)', () => {
  it('con ícono conocido, desconocido o sin ícono', () => {
    expect(titleWithIcon('Catálogo', 'box')).toEqual({ text: 'Catálogo', icon: 'box' });
    expect(titleWithIcon('📦 Catálogo', 'box')).toEqual({ text: '📦 Catálogo', icon: 'box' });
    expect(titleWithIcon('📦 Catálogo', 'nope')).toEqual({ text: '📦 Catálogo', icon: undefined });
    expect(titleWithIcon('Catálogo', undefined)).toEqual({ text: 'Catálogo', icon: undefined });
  });
});

describe('validate: icon', () => {
  const withIcon = (icon: string) => {
    const c = baseConfig();
    c.tabs[0].icon = icon;
    return validateConfig(c);
  };
  it('nombre conocido: sin avisos', () => {
    const r = withIcon('box');
    expect(r.valid).toBe(true);
    expect(r.warnings).toEqual([]);
  });
  it('nombre desconocido: warning (no error) con los válidos', () => {
    const r = withIcon('cohete');
    expect(r.valid).toBe(true);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0].path).toBe('tabs[0].icon');
    expect(r.warnings[0].message).toContain('"box"');
  });
});
