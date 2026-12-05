// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { escapeHtml, h, safeUrl, setText, clearChildren } from '../../src/client/dom';
import { getPath, setPath, ensureList, ensureObject, deletePath } from '../../src/client/paths';
import { configureFormat, formatCurrency, formatDate, formatDateTime, formatPhoneAr, applyFormat, todayISO } from '../../src/client/format';

describe('escapeHtml', () => {
  it('escapa los caracteres peligrosos, también para atributos', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&\``)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;&#96;');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(5)).toBe('5');
  });
  it('h() usa texto, no HTML, y descarta on* string y URLs peligrosas', () => {
    const el = h('div', { class: 'a', onclick: 'alert(1)', 'data-x': '"><b>' }, '<b>hola</b>', h('a', { href: 'javascript:alert(1)' }, 'x'));
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toBe('<b>hola</b>x');
    expect(el.getAttribute('onclick')).toBeNull();
    expect(el.getAttribute('data-x')).toBe('"><b>');
    expect(el.querySelector('a')!.hasAttribute('href')).toBe(false);
  });
  it('h() conecta listeners y setText/clearChildren', () => {
    let n = 0;
    const b = h('button', { onclick: () => n++ }, 'ok');
    b.click();
    expect(n).toBe(1);
    setText(b, '<i>');
    expect(b.children.length).toBe(0);
    clearChildren(b);
    expect(b.textContent).toBe('');
  });
});

describe('safeUrl', () => {
  const o = { origin: 'https://site.test' };
  it('acepta relativas, mismo origen y prefijos permitidos', () => {
    expect(safeUrl('/images/a.webp', o)).toBe('/images/a.webp');
    expect(safeUrl('https://site.test/x', o)).toBe('https://site.test/x');
    expect(safeUrl('https://cdn.test/img/a.png', { ...o, allowedPrefixes: ['https://cdn.test/img/'] })).toBe('https://cdn.test/img/a.png');
  });
  it('rechaza esquemas peligrosos y externos no permitidos', () => {
    for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'vbscript:x', 'data:text/html,<script>', 'https://evil.test/x', '//evil.test/x', 'http://evil.test/x', 'blob:abc']) {
      expect(safeUrl(bad, o), bad).toBe('');
    }
    expect(safeUrl('data:image/png;base64,AAAA', o)).toBe('');
  });
  it('permite data:image raster y blob solo como imagen; nunca svg', () => {
    expect(safeUrl('data:image/png;base64,AAAA', { ...o, kind: 'image' })).toBe('data:image/png;base64,AAAA');
    expect(safeUrl('data:image/svg+xml;base64,AAAA', { ...o, kind: 'image' })).toBe('');
    expect(safeUrl('data:text/html;base64,AAAA', { ...o, kind: 'image' })).toBe('');
    expect(safeUrl('blob:https://site.test/uuid', { ...o, kind: 'image' })).toContain('blob:');
  });
});

describe('paths', () => {
  it('getPath/setPath con puntos e índices', () => {
    const o: Record<string, unknown> = {};
    setPath(o, 'website.contact.phone', '1');
    setPath(o, 'list.1.name', 'x');
    expect(getPath(o, 'website.contact.phone')).toBe('1');
    expect(Array.isArray(o.list)).toBe(true);
    expect(getPath(o, 'list.1.name')).toBe('x');
    expect(getPath(o, 'a.b.c', 'def')).toBe('def');
    expect(getPath(o, 'website.contact.phone.x')).toBeUndefined();
  });
  it('ensureList/ensureObject/deletePath y protección de prototipo', () => {
    const o: Record<string, unknown> = {};
    ensureList(o, 'a.b').push(1);
    expect(getPath(o, 'a.b')).toEqual([1]);
    expect(ensureObject(o, 'c.d')).toEqual({});
    expect(deletePath(o, 'a.b')).toBe(true);
    expect(() => setPath(o, '__proto__.polluted', 1)).toThrow();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(getPath(o, 'constructor')).toBeUndefined();
  });
});

describe('format', () => {
  it('moneda ARS es-AR', () => {
    configureFormat({ locale: 'es-AR', currency: 'ARS' });
    expect(formatCurrency(1234.5).replace(/\s/g, ' ')).toBe('$ 1.234,50');
    expect(formatCurrency(1500).replace(/\s/g, ' ')).toBe('$ 1.500');
    expect(formatCurrency('')).toBe('');
    expect(formatCurrency('abc')).toBe('');
  });
  it('fechas en America/Argentina/Buenos_Aires', () => {
    expect(formatDate('2026-12-02', { style: 'short' })).toBe('2/12/26');
    // 02:30 UTC del 3/12 = 23:30 del 2/12 en Buenos Aires (UTC-3)
    expect(formatDate('2026-12-03T02:30:00Z', { style: 'short' })).toBe('2/12/26');
    expect(formatDateTime('2026-12-03T02:30:00Z')).toMatch(/11:30/);
    expect(todayISO('America/Argentina/Buenos_Aires', new Date('2026-12-03T02:30:00Z'))).toBe('2026-12-02');
    expect(todayISO('UTC', new Date('2026-12-03T02:30:00Z'))).toBe('2026-12-03');
    expect(formatDate('nada')).toBe('');
  });
  it('phone-ar', () => {
    expect(formatPhoneAr('2235060789')).toBe('+54 9 223 506-0789');
    expect(formatPhoneAr('+54 9 11 5555-1234')).toBe('+54 9 11 5555-1234');
    expect(formatPhoneAr('01155551234')).toBe('+54 9 11 5555-1234');
    expect(formatPhoneAr('3516001122')).toBe('3516001122');
    expect(applyFormat('phone-ar', '1155551234')).toBe('+54 9 11 5555-1234');
    expect(applyFormat('inexistente', 7)).toBe('7');
  });
});
