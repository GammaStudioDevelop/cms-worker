// Req. 7: redireccion canonica segura.
import { describe, expect, it } from 'vitest';
import { resolveRedirect } from '../../src/core/redirects';
import { makeConfig } from '../helpers/security';

const cfg = makeConfig({ site: { url: 'https://example.com', canonicalHost: 'example.com' } });

function loc(res: Response | null): URL {
  expect(res).not.toBeNull();
  return new URL(res!.headers.get('location')!, 'https://example.com');
}

describe('req. 7: redireccion canonica', () => {
  it.each(['//evil.example/x', '/\\evil.example', '/\\/evil.example/x', '///evil.example'])(
    'host no canonico con path %s -> Location en el host canonico',
    (path) => {
      const res = resolveRedirect(new Request(`https://www.example.com${path}`), cfg);
      const u = loc(res);
      expect(res!.status).toBe(301);
      expect(u.hostname).toBe('example.com');
      expect(res!.headers.get('location')).not.toMatch(/^\/\/evil/);
      expect(res!.headers.get('location')).not.toMatch(/^https?:\/\/evil/);
    },
  );

  it('preserva path y query', () => {
    const u = loc(resolveRedirect(new Request('https://www.example.com/a/b?x=1'), cfg));
    expect(u.pathname + u.search).toBe('/a/b?x=1');
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s -> 308', (m) => {
    const res = resolveRedirect(new Request('https://www.example.com/api/admin/save', { method: m, body: '{}' }), cfg);
    expect(res?.status).toBe(308);
  });

  it('HEAD -> 301', () => {
    expect(resolveRedirect(new Request('https://www.example.com/', { method: 'HEAD' }), cfg)?.status).toBe(301);
  });

  it('host canonico no redirige', () => {
    expect(resolveRedirect(new Request('https://example.com/x'), cfg)).toBeNull();
  });

  describe('workers.dev con endsWith (sin canonicalHost, workersDevRedirect)', () => {
    const wd = makeConfig({ site: { url: 'https://example.com', workersDevRedirect: true } });
    it('sitio.workers.dev redirige al sitio', () => {
      const res = resolveRedirect(new Request('https://sitio.acct.workers.dev/x'), wd);
      expect(loc(res).hostname).toBe('example.com');
    });
    it('x.workers.dev.evil.com no se trata como workers.dev', () => {
      expect(resolveRedirect(new Request('https://x.workers.dev.evil.com/x'), wd)).toBeNull();
    });
    it('evilworkers.dev no se trata como workers.dev', () => {
      // endsWith('.workers.dev') exige el punto; 'evilworkers.dev' no es subdominio.
      expect(resolveRedirect(new Request('https://evilworkers.dev/x'), wd)).toBeNull();
    });
  });

  it('tabla legacy', () => {
    const c = makeConfig({ site: { url: 'https://example.com', canonicalHost: 'example.com' }, redirects: { legacy: { '/catalog': '/catalogo/' } } });
    const res = resolveRedirect(new Request('https://example.com/catalog'), c);
    expect(res?.status).toBe(301);
    expect(loc(res).pathname).toBe('/catalogo/');
  });
});
