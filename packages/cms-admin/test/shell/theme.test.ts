import { describe, expect, it } from 'vitest';
import { DEFAULT_DARK_COLORS, buildThemeCss, sanitizeColor, sanitizeFontFamily, sanitizeFontSrc, sanitizeGoogleHref, themeGoogleHref, tokenName } from '../../src/client/theme';

describe('buildThemeCss', () => {
  it('emite variables --color-cms-* y --font-cms-* con los valores del JSON', () => {
    const css = buildThemeCss({
      colors: { accent: '#0f766e', surfaceAlt: 'rgb(250 250 249 / 50%)' },
      text: { main: '#1c1917' },
      fonts: { sans: { family: 'Plus Jakarta Sans' } },
    });
    expect(css).toContain('--color-cms-accent:#0f766e;');
    expect(css).toContain('--color-cms-surface-alt:rgb(250 250 249 / 50%);');
    expect(css).toContain('--color-cms-main:#1c1917;');
    expect(css).toContain('--font-cms-sans:"Plus Jakarta Sans",');
  });

  it('bg y accentStrong también pisan los tokens que usan los componentes', () => {
    const css = buildThemeCss({ colors: { bg: '#eee', accentStrong: '#111' } });
    expect(css).toContain('--color-cms-tertiary:#eee;');
    expect(css).toContain('--color-cms-accent-dark:#111;');
  });

  it('el modo oscuro va en prefers-color-scheme y lo del sitio pisa al default', () => {
    const css = buildThemeCss({ dark: { colors: { bg: '#000' } } });
    expect(css).toContain('@media (prefers-color-scheme:dark){:root{color-scheme:dark;');
    const dark = css.slice(css.indexOf('@media'));
    // El default (tertiary oscuro del paquete) va antes que el del sitio (bg -> tertiary): gana el del sitio.
    expect(dark.lastIndexOf('--color-cms-tertiary:#000;')).toBeGreaterThan(dark.indexOf('--color-cms-tertiary:#030712;'));
    expect(dark).toContain('--color-cms-bg:#000;');
  });

  it('sin tema solo emite el modo oscuro por defecto (neutros, sin tocar el acento)', () => {
    for (const theme of [undefined, { colors: {}, text: {}, fonts: {} }, 'red']) {
      const css = buildThemeCss(theme);
      expect(css.startsWith('@media (prefers-color-scheme:dark){:root{')).toBe(true);
      for (const [k, v] of Object.entries(DEFAULT_DARK_COLORS)) expect(css).toContain(`--color-cms-${k}:${v};`);
      expect(css).not.toContain('--color-cms-accent');
    }
  });

  it('theme.dark: false apaga el modo oscuro', () => {
    expect(buildThemeCss({ dark: false })).toBe('');
    expect(buildThemeCss({ colors: { accent: '#123456' }, dark: false })).toBe(':root{--color-cms-accent:#123456;}');
  });

  it('titleWeight cambia el peso de los títulos solo con un valor válido', () => {
    expect(buildThemeCss({ titleWeight: '700', dark: false })).toContain('--font-weight-cms-heading:700;');
    expect(buildThemeCss({ titleWeight: 'bold;}x{', dark: false })).not.toContain('font-weight-cms-heading');
    expect(buildThemeCss({ dark: false })).not.toContain('font-weight-cms-heading');
  });

  it('weight en @font-face solo con un peso o rango válido', () => {
    const ok = buildThemeCss({ fonts: { sans: { family: 'Var', src: '/fonts/var.woff2', weight: '200 800' } }, dark: false });
    expect(ok).toContain('font-weight:200 800;');
    const bad = buildThemeCss({ fonts: { sans: { family: 'Var', src: '/fonts/var.woff2', weight: 'bold;}x{' } }, dark: false });
    expect(bad).not.toContain('font-weight');
    expect(bad).toContain('@font-face{font-family:"Var"');
  });

  it('descarta valores maliciosos y claves inseguras', () => {
    const css = buildThemeCss({
      colors: {
        accent: 'red;}</style><script>alert(1)</script>',
        bg: 'url(https://evil.test/x)',
        surface: 'expression(alert(1))',
        'x;}body{display:none': '#fff',
        border: '#e7e5e4',
      },
      text: { main: 'var(--x);background:red' },
      fonts: {
        sans: { family: 'Evil";}</style><script>', src: '/fonts/a.woff2' },
        display: { family: 'Gagalin', src: 'https://evil.test/a.woff2' },
      },
    });
    expect(css).not.toMatch(/<|>|alert|evil|expression|url\(https|display:none|background:red/);
    expect(css).toContain('--color-cms-border:#e7e5e4;');
    expect(css).toContain('--font-cms-display:"Gagalin"');
    expect(css).not.toContain('@font-face');
  });

  it('@font-face solo con rutas del sitio o fonts.gstatic.com', () => {
    const css = buildThemeCss({
      fonts: {
        sans: { family: 'Mi Fuente', src: '/fonts/mi.woff2' },
        display: { family: 'Otra', src: 'https://fonts.gstatic.com/s/otra/v1/a.woff2' },
      },
    });
    expect(css).toContain('@font-face{font-family:"Mi Fuente";src:url("/fonts/mi.woff2")');
    expect(css).toContain('url("https://fonts.gstatic.com/s/otra/v1/a.woff2")');
  });
});

describe('sanitizadores', () => {
  it('colores', () => {
    expect(sanitizeColor('#fff')).toBe('#fff');
    expect(sanitizeColor(' hsl(10, 20%, 30%) ')).toBe('hsl(10, 20%, 30%)');
    expect(sanitizeColor('oklch(0.7 0.1 200)')).toBe('oklch(0.7 0.1 200)');
    for (const bad of ['red', 'red;', '#ggg', 'rgb(0,0,0);x', 'rgb(var(--a))', '', null, 12, '#'.repeat(90)]) {
      expect(sanitizeColor(bad)).toBeNull();
    }
  });

  it('fuentes', () => {
    expect(sanitizeFontFamily("Inter")).toBe('Inter');
    expect(sanitizeFontFamily('A"B')).toBeNull();
    expect(sanitizeFontFamily('A;B')).toBeNull();
    expect(sanitizeFontSrc('/fonts/a.woff2')).toBe('/fonts/a.woff2');
    expect(sanitizeFontSrc('//evil.test/a.woff2')).toBeNull();
    expect(sanitizeFontSrc('/fonts/../x')).toBeNull();
    expect(sanitizeFontSrc('javascript:alert(1)')).toBeNull();
    expect(sanitizeFontSrc('/fonts/a.woff2");}')).toBeNull();
  });

  it('googleHref solo fonts.googleapis.com', () => {
    const ok = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap';
    expect(themeGoogleHref({ googleHref: ok })).toBe(ok);
    expect(sanitizeGoogleHref('https://evil.test/css')).toBeNull();
    expect(sanitizeGoogleHref('http://fonts.googleapis.com/css')).toBeNull();
    expect(sanitizeGoogleHref('https://fonts.googleapis.com/css"><script>')).toBeNull();
  });

  it('nombres de token', () => {
    expect(tokenName('accentStrong')).toBe('accent-strong');
    expect(tokenName('a;b')).toBeNull();
    expect(tokenName('1a')).toBeNull();
  });
});
