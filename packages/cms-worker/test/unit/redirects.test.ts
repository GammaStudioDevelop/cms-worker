import { describe, expect, it } from 'vitest';
import type { CmsConfig } from '../../src/config';
import { resolveRedirect } from '../../src/core/redirects';

const base: CmsConfig = { site: { url: 'https://example.com', canonicalHost: 'example.com' }, storage: { kind: 'r2-json' }, access: { serviceTokens: 'reject' } };
const withLegacy = (legacy: Record<string, string>): CmsConfig => ({ ...base, redirects: { legacy } });

describe('resolveRedirect', () => {
  it('sin canonicalHost ni workers.dev no redirige', () => {
    const cfg: CmsConfig = { ...base, site: { url: 'http://localhost' } };
    expect(resolveRedirect(new Request('http://localhost/x'), cfg)).toBeNull();
  });
  it('Location absoluto en host canonico y conserva query', () => {
    const r = resolveRedirect(new Request('https://www.example.com//evil.example/x?a=1'), base)!;
    expect(r.headers.get('location')).toBe('https://example.com//evil.example/x?a=1');
  });
  it('workers.dev con canonicalHost por defecto', () => {
    expect(resolveRedirect(new Request('https://a.b.workers.dev/p'), base)?.headers.get('location')).toBe('https://example.com/p');
  });
  it('workersDevRedirect false con host canonico no redirige', () => {
    const cfg: CmsConfig = { ...base, site: { ...base.site, workersDevRedirect: false } };
    expect(resolveRedirect(new Request('https://example.com/p'), cfg)).toBeNull();
  });
  it('legacy: exacto, con/sin barra, subpath, query y 308 en POST', () => {
    const cfg = withLegacy({ '/catalog': '/catalogo/', '/productView/*': '/producto/*' });
    expect(resolveRedirect(new Request('https://example.com/catalog/'), cfg)?.headers.get('location')).toBe('https://example.com/catalogo/');
    expect(resolveRedirect(new Request('https://example.com/productView/abc?x=1'), cfg)?.headers.get('location')).toBe('https://example.com/producto/abc?x=1');
    expect(resolveRedirect(new Request('https://example.com/catalogo/'), cfg)).toBeNull();
    expect(resolveRedirect(new Request('https://example.com/catalog', { method: 'POST', body: 'x' }), cfg)?.status).toBe(308);
  });
  it('legacy sin /* es exacto: /admin -> /admin/cms no toca /admin/cms ni subpaths', () => {
    const cfg = withLegacy({ '/admin': '/admin/cms' });
    expect(resolveRedirect(new Request('https://example.com/admin'), cfg)?.headers.get('location')).toBe('https://example.com/admin/cms');
    expect(resolveRedirect(new Request('https://example.com/admin/cms'), cfg)).toBeNull();
    expect(resolveRedirect(new Request('https://example.com/admin/x'), cfg)).toBeNull();
  });
  it('redirectHosts por defecto: solo www y workers.dev', () => {
    expect(resolveRedirect(new Request('https://www.example.com/p'), base)?.status).toBe(301);
    expect(resolveRedirect(new Request('https://otro.example.org/p'), base)).toBeNull();
  });
  it("redirectHosts 'all': cualquier host salvo locales", () => {
    const cfg = { ...base, site: { ...base.site, redirectHosts: 'all' } } as CmsConfig;
    expect(resolveRedirect(new Request('https://otro.example.org/p'), cfg)?.headers.get('location')).toBe('https://example.com/p');
    for (const h of ['localhost:8787', '127.0.0.1:8787', '[::1]:8787']) {
      expect(resolveRedirect(new Request(`http://${h}/p`), cfg)).toBeNull();
    }
  });
  it('legacy no sale del host aunque el destino sea absoluto', () => {
    const cfg = withLegacy({ '/a': 'https://evil.example/' });
    expect(resolveRedirect(new Request('https://example.com/a'), cfg)).toBeNull();
  });
  it('legacy con claves heredadas (toString) no matchea', () => {
    expect(resolveRedirect(new Request('https://example.com/toString'), withLegacy({}))).toBeNull();
  });
  it('sitemap apagado por defecto y activable', () => {
    const req = () => new Request('https://example.com/sitemap.xml');
    expect(resolveRedirect(req(), base)).toBeNull();
    const r = resolveRedirect(req(), base, { sitemapRedirect: true })!;
    expect(r.status).toBe(301);
    expect(r.headers.get('location')).toBe('https://example.com/sitemap-index.xml');
  });
});
