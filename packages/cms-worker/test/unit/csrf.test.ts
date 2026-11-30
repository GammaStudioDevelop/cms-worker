import { describe, expect, it } from 'vitest';
import { checkCsrf } from '../../src/core/csrf';

const O = 'https://site.example';
const mk = (method: string, headers: Record<string, string>) =>
  new Request(`${O}/api/admin/save`, { method, headers, body: ['GET', 'HEAD', 'OPTIONS'].includes(method) && method !== 'OPTIONS' ? undefined : '{}' });

describe('checkCsrf', () => {
  it('ignora Content-Type con charset', () => {
    expect(checkCsrf(mk('POST', { origin: O, 'content-type': 'application/json; charset=utf-8' }), { expect: 'json' })).toBeNull();
  });
  it('multipart con boundary pasa', () => {
    expect(checkCsrf(mk('POST', { origin: O, 'content-type': 'multipart/form-data; boundary=x' }), { expect: 'multipart' })).toBeNull();
  });
  it('Origin con otro puerto o esquema -> 403', () => {
    expect(checkCsrf(mk('POST', { origin: 'http://site.example', 'content-type': 'application/json' }), { expect: 'json' })?.status).toBe(403);
    expect(checkCsrf(mk('POST', { origin: 'https://site.example:8443', 'content-type': 'application/json' }), { expect: 'json' })?.status).toBe(403);
  });
  it('Origin "null" -> 403', () => {
    expect(checkCsrf(mk('DELETE', { origin: 'null', 'content-type': 'application/json' }), { expect: 'json' })?.status).toBe(403);
  });
  it('multipart esperado y llega json -> 415 con code', async () => {
    const r = checkCsrf(mk('POST', { origin: O, 'content-type': 'application/json' }), { expect: 'multipart' });
    expect(r?.status).toBe(415);
    expect(((await r!.json()) as { code: string }).code).toBe('unsupported_media_type');
  });
  it('expect none solo valida Origin', () => {
    expect(checkCsrf(mk('POST', { origin: O }), { expect: 'none' })).toBeNull();
    expect(checkCsrf(mk('POST', {}), { expect: 'none' })?.status).toBe(403);
  });
  it('GET/HEAD/OPTIONS no exigen nada', () => {
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(checkCsrf(mk(m, {}), { expect: 'json' })).toBeNull();
  });
});
