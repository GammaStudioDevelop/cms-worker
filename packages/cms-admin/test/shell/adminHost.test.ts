import { describe, expect, it } from 'vitest';
import { cmsHostRedirect, validateConfig } from '../../src/index';

const cfg = (site: Record<string, unknown> = {}) => ({ version: 2, site: { id: 'demo', ...site }, tabs: [{ slug: 'a', title: 'A', type: 'single', fields: [] }] });

describe('site.adminHost (subdominio del panel)', () => {
  it('sin adminHost no redirige', () => {
    expect(cmsHostRedirect(cfg(), new URL('https://ejemplo.com/admin/cms'))).toBeNull();
  });

  it('desde otro host redirige 308 al subdominio con la misma ruta y query', () => {
    const r = cmsHostRedirect(cfg({ adminHost: 'admin.ejemplo.com', homeUrl: 'https://ejemplo.com/' }), new URL('https://ejemplo.com/admin/cms/categ?x=1'));
    expect(r?.status).toBe(308);
    expect(r?.headers.get('Location')).toBe('https://admin.ejemplo.com/admin/cms/categ?x=1');
  });

  it('en el subdominio o en localhost no redirige', () => {
    const c = cfg({ adminHost: 'admin.ejemplo.com' });
    expect(cmsHostRedirect(c, new URL('https://admin.ejemplo.com/admin/cms'))).toBeNull();
    expect(cmsHostRedirect(c, new URL('http://127.0.0.1:8790/admin/cms'))).toBeNull();
    expect(cmsHostRedirect(c, new URL('http://localhost:4321/admin/cms'))).toBeNull();
  });

  it('valida el host y avisa si "volver al sitio" es relativo', () => {
    const bad = validateConfig(cfg({ adminHost: 'https://admin.ejemplo.com/' })).issues;
    expect(bad.some((i) => i.path === 'site.adminHost' && i.severity === 'error')).toBe(true);
    const rel = validateConfig(cfg({ adminHost: 'admin.ejemplo.com', homeUrl: '/' })).issues;
    expect(rel.some((i) => i.path === 'site.homeUrl' && i.severity === 'warning')).toBe(true);
    const ok = validateConfig(cfg({ adminHost: 'admin.ejemplo.com', homeUrl: 'https://ejemplo.com/' })).issues;
    expect(ok.filter((i) => i.path.startsWith('site.'))).toEqual([]);
  });
});
