// Req. 4: cabeceras al servir imagenes.
import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { withImageHeaders } from '../../src/core/headers';
import { callWorker, clearBucket, makeConfig, makeEnv, pngBytes } from '../helpers/security';

function expectImageHeaders(res: Response) {
  expect(res.headers.get('x-content-type-options')?.toLowerCase()).toBe('nosniff');
  const csp = res.headers.get('content-security-policy') ?? '';
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain('sandbox');
}

describe('req. 4: servido de imagenes', () => {
  beforeEach(() => clearBucket(env.BUCKET));

  it('withImageHeaders agrega nosniff y CSP sandbox', () => {
    const res = withImageHeaders(new Response('x'), 'image/png');
    expectImageHeaders(res);
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  it('GET /images/x.png trae nosniff y CSP', async () => {
    await env.BUCKET.put('images/x.png', pngBytes(), { httpMetadata: { contentType: 'image/png' } });
    const res = await callWorker(new Request('http://localhost/images/x.png'), makeEnv(), makeConfig());
    expect(res.status).toBe(200);
    expectImageHeaders(res);
  });

  it('un objeto guardado con content-type text/html no se sirve como html', async () => {
    await env.BUCKET.put('images/y.png', '<script>alert(1)</script>', { httpMetadata: { contentType: 'text/html' } });
    const res = await callWorker(new Request('http://localhost/images/y.png'), makeEnv(), makeConfig());
    if (res.status === 200) {
      expectImageHeaders(res);
      expect(res.headers.get('content-type')).not.toContain('text/html');
    } else {
      expect([404, 415]).toContain(res.status);
    }
  });
});
