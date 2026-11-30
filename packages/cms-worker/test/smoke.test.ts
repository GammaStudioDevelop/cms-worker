import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { createCmsWorker } from '../src/index';

describe('smoke', () => {
  it('exporta createCmsWorker', () => {
    expect(typeof createCmsWorker).toBe('function');
  });

  it('el pool expone los bindings de prueba', async () => {
    expect(env.BUCKET).toBeDefined();
    expect(env.DB).toBeDefined();
    expect(env.CACHE).toBeDefined();
    expect(env.ACCESS_AUD).toBe('test-aud-0000');
    await env.CACHE.put('k', 'v');
    expect(await env.CACHE.get('k')).toBe('v');
    expect((await env.DB.prepare('select 1 as x').first<{ x: number }>())?.x).toBe(1);
    await env.BUCKET.put('a', 'b');
    expect(await (await env.BUCKET.get('a'))?.text()).toBe('b');
  });

});
