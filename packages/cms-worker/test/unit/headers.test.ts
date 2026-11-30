import { describe, expect, it } from 'vitest';
import { adminOptionsResponse, jsonError, jsonOk, withAdminHeaders, withImageHeaders, withPublicCors } from '../../src/core/headers';

describe('headers', () => {
  it('jsonError con y sin code', async () => {
    const a = jsonError(404, 'no');
    expect(a.status).toBe(404);
    expect(await a.json()).toEqual({ success: false, error: 'no' });
    expect(await jsonError(409, 'x', 'conflict').json()).toEqual({ success: false, error: 'x', code: 'conflict' });
  });
  it('jsonOk', async () => {
    const r = jsonOk({ a: 1 }, { status: 201 });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ success: true, a: 1 });
  });
  it('withAdminHeaders quita todo CORS y conserva status/cuerpo', async () => {
    const r = withAdminHeaders(
      new Response('hi', { status: 418, headers: { 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'x-admin-token' } }),
    );
    expect(r.status).toBe(418);
    expect(await r.text()).toBe('hi');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('access-control-allow-headers')).toBeNull();
  });
  it('adminOptionsResponse 405 sin ACAO', () => {
    const r = adminOptionsResponse();
    expect(r.status).toBe(405);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('withPublicCors solo para origenes listados', () => {
    const cors = { allowOrigins: ['https://ok.example'] };
    const mk = (o?: string) => new Request('https://s.example/api/public/data', { headers: o ? { origin: o } : {} });
    expect(withPublicCors(mk('https://ok.example'), new Response('x'), cors).headers.get('access-control-allow-origin')).toBe('https://ok.example');
    expect(withPublicCors(mk('https://bad.example'), new Response('x'), cors).headers.get('access-control-allow-origin')).toBeNull();
    expect(withPublicCors(mk(), new Response('x'), cors).headers.get('access-control-allow-origin')).toBeNull();
    expect(withPublicCors(mk('https://ok.example'), new Response('x')).headers.get('access-control-allow-origin')).toBeNull();
  });
  it('withImageHeaders', () => {
    const r = withImageHeaders(new Response('x'), 'image/png');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(r.headers.get('content-type')).toBe('image/png');
  });
});
