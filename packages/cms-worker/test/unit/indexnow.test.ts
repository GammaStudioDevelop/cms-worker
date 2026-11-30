import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env as workerEnv } from 'cloudflare:workers';
import { runIndexNow, serveIndexNowKey } from '../../src/modules/indexnow';
import { createCmsWorker } from '../../src/index';
import type { CmsConfig, CmsEnv } from '../../src/config';
import { clearBucket } from '../helpers/security';

const KEY = 'test-key-12345678';
const cfg = (indexnow: any = true): CmsConfig => ({
  site: { url: 'https://example.test', canonicalHost: 'www.example.test' },
  storage: { kind: 'r2-json' },
  access: { serviceTokens: 'reject' },
  modules: { indexnow },
});

const sitemaps = (urls: Record<string, string>) => {
  const body = Object.entries(urls)
    .map(([loc, lm]) => `<url><loc>${loc}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}</url>`)
    .join('');
  return {
    '/sitemap-index.xml': '<sitemapindex><sitemap><loc>https://example.test/sitemap-0.xml</loc></sitemap></sitemapindex>',
    '/sitemap-0.xml': `<urlset>${body}</urlset>`,
  } as Record<string, string>;
};

const makeEnv = (files: Record<string, string>, extra: Record<string, unknown> = { INDEXNOW_KEY: KEY }) => {
  const requested: string[] = [];
  const ASSETS = {
    fetch: async (r: Request) => {
      const p = new URL(r.url).pathname;
      requested.push(new URL(r.url).host + p);
      return p in files ? new Response(files[p]) : new Response('nf', { status: 404 });
    },
  };
  return { env: { ...workerEnv, ASSETS, ...extra } as unknown as CmsEnv, requested };
};

let calls: { url: string; body: any }[];
let status = 200;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await clearBucket(workerEnv.BUCKET);
  calls = [];
  status = 200;
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (i: any, init?: RequestInit) => {
    calls.push({ url: String(i), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(status === 200 ? '' : 'secret-detail', { status });
  }) as any);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const state = async () => (await workerEnv.BUCKET.get('indexnow/submitted.json'))?.json<any>();

describe('runIndexNow', () => {
  it('primera corrida: envia todo y guarda estado', async () => {
    const { env, requested } = makeEnv(sitemaps({ 'https://www.example.test/': '2024-01-01', 'https://www.example.test/p/a/': '2024-01-02' }));
    await runIndexNow(env, cfg());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.indexnow.org/indexnow');
    expect(calls[0]!.body).toMatchObject({
      host: 'www.example.test',
      key: KEY,
      keyLocation: `https://www.example.test/${KEY}.txt`,
      urlList: ['https://www.example.test/', 'https://www.example.test/p/a/'],
    });
    expect(requested.every((r) => r.startsWith('www.example.test/'))).toBe(true);
    expect((await state()).urls['https://www.example.test/p/a/']).toBe('2024-01-02');
  });

  it('incremental: solo cambiados (updatedAt/lastmod), nuevos y eliminados', async () => {
    const a = 'https://www.example.test/a/', b = 'https://www.example.test/b/', c = 'https://www.example.test/c/';
    await runIndexNow(makeEnv(sitemaps({ [a]: '1', [b]: '1' })).env, cfg());
    calls.length = 0;
    await runIndexNow(makeEnv(sitemaps({ [a]: '1', [b]: '2', [c]: '1' })).env, cfg());
    expect(calls[0]!.body.urlList.sort()).toEqual([b, c]);
    calls.length = 0;
    await runIndexNow(makeEnv(sitemaps({ [a]: '1', [c]: '1' })).env, cfg());
    expect(calls[0]!.body.urlList).toEqual([b]);
    calls.length = 0;
    await runIndexNow(makeEnv(sitemaps({ [a]: '1', [c]: '1' })).env, cfg());
    expect(calls).toHaveLength(0);
  });

  it('si IndexNow falla no avanza el estado y no loguea el cuerpo', async () => {
    const { env } = makeEnv(sitemaps({ 'https://www.example.test/': '1' }));
    status = 500;
    await runIndexNow(env, cfg());
    expect(await state()).toBeUndefined();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-detail');
    status = 200;
    await runIndexNow(env, cfg());
    expect(await state()).toBeTruthy();
  });

  it('error de red no avanza el estado ni lanza', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('boom'));
    await expect(runIndexNow(makeEnv(sitemaps({ 'https://www.example.test/': '1' })).env, cfg())).resolves.toBeUndefined();
    expect(await state()).toBeUndefined();
  });

  it('limita a 10000 URLs', async () => {
    const urls: Record<string, string> = {};
    for (let i = 0; i < 10050; i++) urls[`https://www.example.test/u${i}/`] = '1';
    await runIndexNow(makeEnv(sitemaps(urls)).env, cfg());
    expect(calls[0]!.body.urlList).toHaveLength(10000);
  });

  it('no hace nada sin key valida, sin sitemap o con modulo apagado', async () => {
    const files = sitemaps({ 'https://www.example.test/': '1' });
    await runIndexNow(makeEnv(files, { INDEXNOW_KEY: 'bad key!' }).env, cfg());
    await runIndexNow(makeEnv(files, {}).env, cfg());
    await runIndexNow(makeEnv({}).env, cfg());
    await runIndexNow(makeEnv(files).env, cfg(false));
    expect(calls).toHaveLength(0);
  });

  it('sitemapPath configurable', async () => {
    const files = { '/custom.xml': sitemaps({ 'https://www.example.test/x/': '1' })['/sitemap-index.xml']!.replace('sitemap-0', 'sitemap-0'), '/sitemap-0.xml': sitemaps({ 'https://www.example.test/x/': '1' })['/sitemap-0.xml']! };
    await runIndexNow(makeEnv(files).env, cfg({ sitemapPath: '/custom.xml' }));
    expect(calls[0]!.body.urlList).toEqual(['https://www.example.test/x/']);
  });
});

describe('archivo de clave', () => {
  const req = (path: string, method = 'GET') => new Request(`https://example.test${path}`, { method });

  it('sirve la clave valida en texto plano', async () => {
    const { env } = makeEnv({});
    const res = await serveIndexNowKey(req(`/${KEY}.txt`), env, cfg());
    expect(res!.status).toBe(200);
    expect(res!.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await res!.text()).toBe(KEY);
    const head = await serveIndexNowKey(req(`/${KEY}.txt`, 'HEAD'), env, cfg());
    expect(await head!.text()).toBe('');
  });

  it('otra ruta o clave invalida (corta, larga, caracteres) no se sirve', async () => {
    expect(await serveIndexNowKey(req('/otra.txt'), makeEnv({}).env, cfg())).toBeNull();
    for (const bad of ['short', 'a'.repeat(129), 'bad_key_1234567', 'bad.key.12345']) {
      const { env } = makeEnv({}, { INDEXNOW_KEY: bad });
      expect(await serveIndexNowKey(req(`/${bad}.txt`), env, cfg())).toBeNull();
    }
    expect(await serveIndexNowKey(req(`/${KEY}.txt`), makeEnv({}, {}).env, cfg())).toBeNull();
  });

  it('modulo apagado: no se sirve (via worker cae a ASSETS)', async () => {
    const worker = createCmsWorker(cfg(false));
    const { env } = makeEnv({});
    const res = await worker.fetch(new Request(`https://www.example.test/${KEY}.txt`), env, {} as ExecutionContext);
    expect(res.status).toBe(404);
    const on = createCmsWorker(cfg(true));
    const ok = await on.fetch(new Request(`https://www.example.test/${KEY}.txt`), env, {} as ExecutionContext);
    expect(await ok.text()).toBe(KEY);
  });

  it('nunca expone indexnow/ de R2', async () => {
    await workerEnv.BUCKET.put('indexnow/submitted.json', '{}');
    const { env } = makeEnv({});
    const res = await createCmsWorker(cfg(true)).fetch(new Request('https://www.example.test/indexnow/submitted.json'), env, {} as ExecutionContext);
    expect(res.status).toBe(404);
  });
});
