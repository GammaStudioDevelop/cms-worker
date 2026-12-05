// @vitest-environment happy-dom
/**
 * El payload de POST /api/admin/save tiene que ser el mismo que mandan hoy los paneles.
 * Fuentes de la forma esperada (ver `_source` en cada fixture):
 * - r2: panel R2 actual (`src/pages/admin/cms.astro`) → persistState() `{ data, products, accessories }`
 *   (panel R2 sin accesorios: `{ data, products }`) + `rev` opcional del contrato (README raíz § POST /api/admin/save).
 * - d1: panel D1 actual (`src/layouts/LayoutCMS.astro`) → persistStateNow()
 *   `{ data, products, knownProducts, dataRev, force }`; contrato en packages/cms-worker/test/contract/admin-d1.test.ts.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../../src/config';
import { configureAdminFetch } from '../../src/client/http';
import { createStore } from '../../src/client/store';
import { buildSavePayload, collectionRefs, createSync } from '../../src/client/sync';

const fixture = (name: string) => JSON.parse(readFileSync(resolve(process.cwd(), 'test/fixtures/data', name), 'utf8'));
const config = (name: string) => parseConfig(JSON.parse(readFileSync(resolve(process.cwd(), 'fixtures', `${name}.v2.json`), 'utf8'))).config;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function sentPayload(cfgName: string, respName: string, edit: (doc: any) => void, saveResponse: unknown) {
  const resp = fixture(respName);
  const bodies: string[] = [];
  configureAdminFetch({
    base: '/api/admin',
    onAccessExpired: () => {},
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        bodies.push(String(init.body));
        return json(saveResponse);
      }
      return json(resp);
    }) as unknown as typeof fetch,
  });
  const collections: Record<string, unknown> = {};
  for (const k of ['products', 'accessories']) if (resp[k]) collections[k] = structuredClone(resp[k]);
  const store = createStore({ doc: { data: structuredClone(resp.data), collections } as never });
  const sync = createSync({ store, config: config(cfgName), toast: vi.fn(), announce: false });
  await sync.load();
  store.update(edit);
  expect((await sync.save()).status).toBe('saved');
  return bodies[0]!;
}

describe('payload de /save = formato de los paneles actuales', () => {
  it('r2 (panel R2 con accesorios): mismo JSON, mismo orden de claves, + rev', async () => {
    const expected = fixture('r2-save-payload.json').payload;
    const raw = await sentPayload(
      'motos-accesorios',
      'r2-data-response.json',
      (doc) => (doc.collections.products.products[0].name = 'Moto 110 (editada)'),
      { success: true, rev: 'r2-rev-2', hasDeployHook: true, redeployTriggered: true },
    );
    expect(JSON.parse(raw)).toEqual(expected);
    expect(raw).toBe(JSON.stringify(expected));
    // Sin `rev` (servidor viejo o base desconocida) es exactamente lo de hoy: { data, products, accessories }.
    const { rev: _rev, ...today } = expected;
    const doc = { data: expected.data, collections: { products: expected.products, accessories: expected.accessories } };
    expect(buildSavePayload(doc, { mode: 'r2', refs: collectionRefs(config('motos-accesorios')), base: null })).toEqual(today);
  });

  it('r2 sin accesorios: { data, products }', () => {
    const doc = { data: { a: 1 }, collections: { products: { products: [{ id: 1 }] } } };
    const body = buildSavePayload(doc, { mode: 'r2', refs: collectionRefs({ tabs: [] }), base: { rev: null, dataRev: '', items: {} } });
    expect(JSON.stringify(body)).toBe(JSON.stringify({ data: { a: 1 }, products: { products: [{ id: 1 }] } }));
  });

  it('d1 (panel D1 actual): mismo JSON y mismo orden de claves que persistStateNow', async () => {
    const expected = fixture('d1-save-payload.json').payload;
    const raw = await sentPayload(
      'antiguedades-d1',
      'd1-data-response.json',
      (doc) => {
        doc.collections.products.products[0].price = 150;
        doc.collections.products.products.splice(1, 1);
      },
      { success: true, revs: { p1: 'r1b' }, dataRev: 'drev-2', siteChanged: false },
    );
    expect(JSON.parse(raw)).toEqual(expected);
    expect(raw).toBe(JSON.stringify(expected));
  });

  it('d1 al pisar un conflicto: force true (resto igual)', () => {
    const expected = fixture('d1-save-payload.json').payload;
    const doc = { data: expected.data, collections: { products: expected.products } };
    const body = buildSavePayload(doc, {
      mode: 'd1',
      refs: collectionRefs(config('antiguedades-d1')),
      base: { rev: null, dataRev: 'drev-1', items: { p1: 'r1', p2: 'r2' } },
      force: true,
    });
    expect(body).toEqual({ ...expected, force: true });
  });
});
