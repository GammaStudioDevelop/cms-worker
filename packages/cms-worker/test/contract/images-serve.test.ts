import { beforeEach, describe, expect, it } from 'vitest';
import { ALL_VARIANTS, IMG, MIME, clearBucket, createSite, expectJsonError, seedImage } from '../helpers/contract';

describe.each(ALL_VARIANTS)('GET <prefijo>/<key> [$name]', (variant) => {
  beforeEach(clearBucket);

  it.each(['png', 'jpeg', 'webp', 'avif'] as const)('sirve %s con su content-type', async (kind) => {
    const name = `foto.${kind === 'jpeg' ? 'jpg' : kind}`;
    await seedImage(`${variant.keyPrefix}${name}`, IMG[kind], MIME[kind]);
    const res = await createSite(variant).get(`${variant.prefix}${name}`, { auth: false });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(MIME[kind]);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(IMG[kind]);
  });

  it('decodifica keys codificadas (espacios, acentos)', async () => {
    await seedImage(`${variant.keyPrefix}foto con ñandú.webp`, IMG.webp, MIME.webp);
    const url = `${variant.prefix}${encodeURIComponent('foto con ñandú.webp')}`;
    const res = await createSite(variant).get(url, { auth: false });
    expect(res.status).toBe(200);
  });

  it('HEAD devuelve headers sin body', async () => {
    await seedImage(`${variant.keyPrefix}h.webp`, IMG.webp, MIME.webp);
    const res = await createSite(variant).call(`${variant.prefix}h.webp`, { method: 'HEAD', auth: false });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(MIME.webp);
    expect(await res.text()).toBe('');
  });

  it('una key inexistente responde 404', async () => {
    const res = await createSite(variant).get(`${variant.prefix}no-existe.webp`, { auth: false });
    expect(res.status).toBe(404);
  });

  it('una key con percent-encoding malformado responde 400 JSON', async () => {
    await expectJsonError(await createSite(variant).get(`${variant.prefix}%E0%A4%A.webp`, { auth: false }), 400);
  });
});
