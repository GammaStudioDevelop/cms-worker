import { vi } from 'vitest';
import { DEFAULT_OPTIMIZE_IMAGES } from '../../../src/config';
import { configureAdminFetch } from '../../../src/client/http';
import type { EncodeOptions, EncodeResult, ImageDeps } from '../../../src/client/images/types';

export const baseConfig = (over: Record<string, unknown> = {}) =>
  ({
    site: { imagePrefix: '/images/', imageUrls: 'absolute' },
    images: { optimizeImages: { ...DEFAULT_OPTIMIZE_IMAGES, enabled: true }, variants: ['-w600', '-w1200'], removeBackground: false, ...over },
  }) as never;

export interface Sent {
  path: string;
  method: string;
  form?: FormData;
}

/** Instala un fetch falso en el cliente del panel. `/upload` responde con el nombre que se pidió. */
export function mockBackend(images: unknown[] = []) {
  const sent: Sent[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('/api/admin', '');
    sent.push({ path, method: init.method ?? 'GET', form: init.body instanceof FormData ? init.body : undefined });
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === '/upload') {
      const name = String((init.body as FormData).get('filename'));
      return json({ success: true, key: name, name, url: `https://site.test/images/${name}` });
    }
    if (path === '/images') return json({ success: true, images });
    return json({ success: true });
  });
  configureAdminFetch({ fetchImpl: fetchImpl as unknown as typeof fetch });
  return { sent, fetchImpl };
}

export function fakeDeps(over: Partial<ImageDeps> = {}) {
  const calls: { file: Blob; options: EncodeOptions }[] = [];
  const encode = vi.fn(async (file: Blob, options: EncodeOptions): Promise<EncodeResult> => {
    calls.push({ file, options });
    return {
      width: 100,
      height: 50,
      webp: options.variantsOnly || options.webp === false ? undefined : new ArrayBuffer(10),
      avif: options.avif && !options.variantsOnly ? new ArrayBuffer(6) : undefined,
      variants: Object.fromEntries(options.variants.map((v) => [v.suffix, new ArrayBuffer(4)])),
    };
  });
  const deps: Partial<ImageDeps> = { encode, ...over };
  return { deps, encode, calls };
}

export const photo = (name = 'Mi Foto.JPG', type = 'image/jpeg', size = 2048) => new File([new Uint8Array(size)], name, { type });
