import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createD1Storage } from '../../src/storage/d1';
import { stableHash } from '../../src/storage/d1-plan';
import type { CmsStorage, D1DataMapper, D1ItemMapper, ItemSaveInput, ItemSaveResult } from '../../src/storage/types';
import { createReferenceMappers } from '../fixtures/d1-reference/mapper';
import type { RefItem, RefStored } from '../fixtures/d1-reference/mapper';
import { refContext, refDocument, refPanelItems } from '../fixtures/d1-reference/sample';

const db = env.DB;
type Items = D1ItemMapper<RefItem, RefStored>;

function mk(over: { items?: Items; data?: D1DataMapper; db?: D1Database } = {}): CmsStorage {
  const ref = createReferenceMappers();
  return createD1Storage({
    db: over.db ?? db,
    bucket: env.BUCKET,
    imagePrefix: '/images/',
    items: over.items ?? ref.items,
    data: over.data ?? ref.data,
    settingsTable: 'site_settings',
    deployStatusKey: 'deploy_status',
    revField: '_rev',
  });
}

const save = (s: CmsStorage, input: Omit<ItemSaveInput, 'context'>) => s.saveItems!({ ...input, context: refContext });

/** Lo que reenvía el panel: sin `_rev` y sin el vencimiento (el reference mapper lo toma como override). */
const back = (items: Record<string, unknown>[]) =>
  items.map(({ _rev: _r, expiresAt: _e, ...rest }) => ({ ...rest }) as Record<string, unknown>);
const knownOf = (items: Record<string, unknown>[]) => new Map(items.map((x) => [String(x.id), String(x._rev)]));
const byId = (items: Record<string, unknown>[], id: string) => items.find((x) => x.id === id)!;

async function seed() {
  const r = await save(mk(), { data: structuredClone(refDocument), items: refPanelItems() });
  expect(r.ok).toBe(true);
  return mk().loadItems!();
}

async function snapshot() {
  const tables = ['products', 'product_images', 'product_categories', 'categories', 'site_settings'];
  const out: Record<string, unknown[]> = {};
  for (const t of tables) out[t] = (await db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()).results;
  return out;
}

function ok(r: ItemSaveResult) {
  if (!r.ok) throw new Error(`esperaba ok: ${JSON.stringify(r)}`);
  return r;
}

beforeAll(async () => {
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  await db.batch(
    ['product_images', 'product_categories', 'products_fts', 'products', 'site_settings'].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
  await db.prepare(`UPDATE categories SET parent_id = NULL`).run();
  await db.prepare(`DELETE FROM categories`).run();
});

describe('storage d1: carga y guardado', () => {
  it('carga: documento + ítems activos con _rev, en el orden del panel; dataRev = stableHash(data)', async () => {
    const l = await seed();
    expect(l.items.map((x) => x.id)).toEqual(['item-2', 'item-1']);
    for (const it of l.items) expect(typeof it._rev).toBe('string');
    expect(l.dataRev).toBe(stableHash(l.data));
    expect(l.data.website).toEqual(refDocument.website);
    expect(byId(l.items, 'item-1')).toMatchObject({ name: 'Producto uno', category: ['Hogar', 'Cocina'], color: 'rojo' });
  });

  it('alta: created=1, revs del enviado, dataRev igual al de un loadItems posterior', async () => {
    const l = await seed();
    const items = [...back(l.items), { id: 'item-3', name: 'Producto tres', price: 10, category: ['Jardín'] }];
    const r = ok(await save(mk(), { items, knownItems: knownOf(l.items), data: l.data, knownDataRev: l.dataRev }));
    expect(r.stats).toEqual({ created: 1, updated: 0, deleted: 0, unchanged: 2, preserved: 0, keptServer: 0, trashedElsewhere: 0 });
    expect(r.written).toBe(true);
    expect(r.siteChanged).toBe(false);
    const after = await mk().loadItems!();
    expect(r.revs).toEqual(Object.fromEntries(after.items.map((x) => [x.id, x._rev])));
    expect(r.dataRev).toBe(after.dataRev);
  });

  it('edición: updated=1 y el rev nuevo coincide con la carga', async () => {
    const l = await seed();
    const items = back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Uno editado' } : x));
    const r = ok(await save(mk(), { items, knownItems: knownOf(l.items) }));
    expect(r.stats).toMatchObject({ updated: 1, unchanged: 1, created: 0 });
    const after = await mk().loadItems!();
    expect(byId(after.items, 'item-1').name).toBe('Uno editado');
    expect(r.revs!['item-1']).toBe(byId(after.items, 'item-1')._rev);
    expect(r.revs!['item-1']).not.toBe(byId(l.items, 'item-1')._rev);
  });

  it('borrado: va a la papelera (no se borra), sale de la carga y sus imágenes siguen referenciadas', async () => {
    const l = await seed();
    const items = back(l.items).filter((x) => x.id !== 'item-2');
    const r = ok(await save(mk(), { items, knownItems: knownOf(l.items) }));
    expect(r.stats).toMatchObject({ deleted: 1, unchanged: 1 });
    expect(r.revs).toEqual({ 'item-1': byId(l.items, 'item-1')._rev });
    const row = await db.prepare(`SELECT deleted_at, deleted_reason FROM products WHERE id = 'item-2'`).first<Record<string, unknown>>();
    expect(row!.deleted_at).not.toBeNull();
    expect(row!.deleted_reason).toBe('manual');
    expect((await mk().loadItems!()).items.map((x) => x.id)).toEqual(['item-1']);
    expect(await mk().referencedImageKeys()).toEqual(new Set(['images/item-1.webp', 'images/item-2.webp']));
  });

  it('sin cambios: written=false y cero escrituras', async () => {
    const l = await seed();
    const before = await snapshot();
    const spy = vi.spyOn(db, 'batch');
    const r = ok(await save(mk(), { items: back(l.items), knownItems: knownOf(l.items), data: l.data, knownDataRev: l.dataRev }));
    expect(r).toMatchObject({ written: false, deployNeeded: false, siteChanged: false, settingsChanged: false, dataSkipped: false });
    expect(r.stats).toMatchObject({ unchanged: 2, updated: 0, created: 0, deleted: 0 });
    expect(r.dataRev).toBe(l.dataRev);
    // Ningún batch con escrituras (solo lecturas: tokens y cargas).
    for (const call of spy.mock.calls) expect(call[0].length).toBeLessThanOrEqual(3);
    spy.mockRestore();
    expect(await snapshot()).toEqual(before);
  });

  it('modo clásico: la lista es completa (faltantes a la papelera); preserved con base', async () => {
    const l = await seed();
    const r1 = ok(await save(mk(), { items: back(l.items).filter((x) => x.id === 'item-1') }));
    expect(r1.stats).toMatchObject({ deleted: 1, preserved: 0 });

    // Con base: un ítem creado después del borrador no se toca.
    await save(mk(), { items: [...back((await mk().loadItems!()).items), { id: 'otro', name: 'Otro', price: 1 }] });
    const r2 = ok(await save(mk(), { items: back(l.items).filter((x) => x.id === 'item-1'), knownItems: new Map([['item-1', String(byId(l.items, 'item-1')._rev)]]) }));
    expect(r2.stats).toMatchObject({ preserved: 1, deleted: 0 });
    expect((await mk().loadItems!()).items.map((x) => x.id)).toContain('otro');
  });
});

describe('storage d1: conflictos', () => {
  it('conflicto edited: nada escrito', async () => {
    const l = await seed();
    await save(mk(), { items: back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Desde B' } : x)), knownItems: knownOf(l.items) });
    const before = await snapshot();
    const r = await save(mk(), { items: back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Desde A' } : x)), knownItems: knownOf(l.items) });
    expect(r).toEqual({ ok: false, conflict: true, conflicts: [{ id: 'item-1', name: 'Desde B', reason: 'edited' }], dataConflict: false });
    expect(await snapshot()).toEqual(before);
  });

  it('conflicto deleted: lo borra A pero B lo había editado', async () => {
    const l = await seed();
    await save(mk(), { items: back(l.items).map((x) => (x.id === 'item-1' ? { ...x, price: 1 } : x)), knownItems: knownOf(l.items) });
    const r = await save(mk(), { items: back(l.items).filter((x) => x.id !== 'item-1'), knownItems: knownOf(l.items) });
    expect(r).toMatchObject({ ok: false, conflict: true, conflicts: [{ id: 'item-1', reason: 'deleted' }], dataConflict: false });
  });

  it('dataConflict y dataSkipped', async () => {
    const l = await seed();
    const b = { ...l.data, website: { ...(l.data.website as object), title: 'Desde B' } };
    ok(await save(mk(), { data: b, knownDataRev: l.dataRev }));
    const a = { ...l.data, website: { ...(l.data.website as object), title: 'Desde A' } };
    expect(await save(mk(), { data: a, knownDataRev: l.dataRev })).toEqual({ ok: false, conflict: true, conflicts: [], dataConflict: true });
    // El panel manda el documento viejo sin tocarlo: se conserva el del servidor.
    const r = ok(await save(mk(), { data: l.data, knownDataRev: l.dataRev }));
    expect(r).toMatchObject({ written: false, dataSkipped: true, siteChanged: false });
    expect(((await mk().loadItems!()).data.website as Record<string, unknown>).title).toBe('Desde B');
  });

  it('force: salta el 409 pero respeta keepServer y skip', async () => {
    const l = await seed();
    // B edita los dos ítems y el documento.
    const bItems = back(l.items).map((x) => ({ ...x, description: `B-${String(x.id)}` }));
    const bData = { ...l.data, promotions: { enabled: true, items: [] } };
    ok(await save(mk(), { items: bItems, knownItems: knownOf(l.items), data: bData, knownDataRev: l.dataRev }));
    // A edita item-1 (conflicto), no toca item-2 (keepServer) ni el documento (skip).
    const aItems = back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'A gana' } : x));
    const conflict = await save(mk(), { items: aItems, knownItems: knownOf(l.items), data: l.data, knownDataRev: l.dataRev });
    expect(conflict).toMatchObject({ ok: false, conflicts: [{ id: 'item-1', reason: 'edited' }] });
    const r = ok(await save(mk(), { items: aItems, knownItems: knownOf(l.items), data: l.data, knownDataRev: l.dataRev, force: true }));
    expect(r.stats).toMatchObject({ updated: 1, keptServer: 1 });
    expect(r.dataSkipped).toBe(true);
    expect(Object.keys(r.revs!)).toEqual(['item-1']);
    const after = await mk().loadItems!();
    expect(byId(after.items, 'item-1')).toMatchObject({ name: 'A gana', description: 'Descripción de ejemplo' });
    expect(byId(after.items, 'item-2').description).toBe('B-item-2');
    expect((after.data.promotions as Record<string, unknown>).enabled).toBe(true);
  });

  it('force con conflicto deleted: va a la papelera; force con dataConflict: aplica', async () => {
    const l = await seed();
    const bData = { ...l.data, website: { ...(l.data.website as object), title: 'B' } };
    await save(mk(), { items: back(l.items).map((x) => (x.id === 'item-1' ? { ...x, price: 1 } : x)), knownItems: knownOf(l.items), data: bData, knownDataRev: l.dataRev });
    const aData = { ...l.data, website: { ...(l.data.website as object), title: 'A' } };
    const r = ok(await save(mk(), { items: back(l.items).filter((x) => x.id !== 'item-1'), knownItems: knownOf(l.items), data: aData, knownDataRev: l.dataRev, force: true }));
    expect(r.stats!.deleted).toBe(1);
    // settingsChanged lo decide el mapper (el de referencia: solo lifecycle).
    expect(r).toMatchObject({ siteChanged: true, deployNeeded: true, settingsChanged: false });
    const after = await mk().loadItems!();
    expect(after.items.map((x) => x.id)).toEqual(['item-2']);
    expect((after.data.website as Record<string, unknown>).title).toBe('A');
  });
});

describe('storage d1: documento, validación y atomicidad', () => {
  it('lifecycle: settingsChanged sin deploy; website: siteChanged + deployNeeded', async () => {
    const l = await seed();
    const r1 = ok(await save(mk(), { data: { ...l.data, lifecycle: { expirationMonths: 6 } }, knownDataRev: l.dataRev }));
    expect(r1).toMatchObject({ written: true, siteChanged: false, deployNeeded: false, settingsChanged: true, stats: null, revs: null });
    const r2 = ok(await save(mk(), { data: { ...l.data, lifecycle: { expirationMonths: 6 }, website: { title: 'Otro' } } }));
    expect(r2).toMatchObject({ written: true, siteChanged: true, deployNeeded: true, settingsChanged: false });
    // Sin `settingsChanged` en el plan: se informa que cambió el documento (como el sitio).
    const ref = createReferenceMappers().data;
    const data: D1DataMapper = {
      ...ref,
      async plan(d, doc, now) {
        const { settingsChanged: _s, ...p } = await ref.plan(d, doc, now);
        return p;
      },
    };
    const r3 = ok(await save(mk({ data }), { data: { ...l.data, lifecycle: { expirationMonths: 6 }, website: { title: 'Otro más' } } }));
    expect(r3).toMatchObject({ siteChanged: true, settingsChanged: true });
  });

  it('inválido: ítems (con details) y documento; nada escrito', async () => {
    const l = await seed();
    const before = await snapshot();
    const r1 = await save(mk(), { items: [{ id: 'x' }, { id: 'x', name: 'dup' }] });
    expect(r1).toMatchObject({ ok: false, invalid: true, error: 'Hay productos inválidos' });
    if (!r1.ok && 'invalid' in r1) expect(r1.details).toEqual(['products[0]: falta name', 'products[1]: id repetido "x"']);
    const r2 = await save(mk(), { data: { ...l.data, categories: 'no' }, items: back(l.items) });
    expect(r2).toMatchObject({ ok: false, invalid: true, details: ['categories debe ser un array'] });
    expect(await snapshot()).toEqual(before);
  });

  it('atomicidad: documento + ítems en un solo batch; si una sentencia falla, nada persiste', async () => {
    const l = await seed();
    const before = await snapshot();
    const ref = createReferenceMappers().items;
    const items: Items = {
      ...ref,
      async upsertStatements(d, list, now) {
        return [...(await ref.upsertStatements(d, list, now)), d.prepare(`INSERT INTO tabla_que_no_existe VALUES (1)`)];
      },
    };
    const spy = vi.spyOn(db, 'batch');
    await expect(
      save(mk({ items }), {
        items: back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Nunca' } : x)),
        knownItems: knownOf(l.items),
        data: { ...l.data, website: { title: 'Nunca' } },
        knownDataRev: l.dataRev,
      }),
    ).rejects.toThrow();
    // Un único batch de escritura (guard x2 + documento + ítems + cleanup).
    const writes = spy.mock.calls.filter((c) => c[0].length > 3);
    expect(writes).toHaveLength(1);
    spy.mockRestore();
    expect(await snapshot()).toEqual(before);
  });

  it('conteo de sentencias de un guardado típico (tope de consultas por invocación)', async () => {
    const l = await seed();
    const spy = vi.spyOn(db, 'batch');
    const items = back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Uno bis' } : x));
    items.push({ id: 'item-9', name: 'Nueve', price: 9 });
    ok(await save(mk(), { items: items.filter((x) => x.id !== 'item-2'), knownItems: knownOf(l.items), data: { ...l.data, website: { title: 'T' } }, knownDataRev: l.dataRev }));
    const total = spy.mock.calls.reduce((n, c) => n + c[0].length, 0);
    spy.mockRestore();
    // tokens(2) + cargas(3+2) + plan del documento(2) + batch(2 guard + 1 doc + 1 remove + 7 upsert + 1 cleanup) + recarga(3) + dataRev(2)
    expect(total).toBeLessThanOrEqual(30);
  });
});

describe('storage d1: guard atómico', () => {
  /** Mapper que simula una escritura de otro admin entre la lectura y el batch (`times` veces). */
  function racingItems(times: number, sql: string): { items: Items; calls: () => number } {
    const ref = createReferenceMappers().items;
    let n = 0;
    return {
      calls: () => n,
      items: {
        ...ref,
        async upsertStatements(d, list, now) {
          if (n++ < times) await db.prepare(sql).bind(Date.now() + n).run();
          return ref.upsertStatements(d, list, now);
        },
      },
    };
  }

  it('escritura concurrente en ítems: el guard aborta y revierte; replanifica una vez con éxito', async () => {
    const l = await seed();
    const race = racingItems(1, `UPDATE products SET description = 'concurrente', updated_at = ?1 WHERE id = 'item-2'`);
    const items = back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Editado' } : x));
    const r = ok(await save(mk({ items: race.items }), { items, knownItems: knownOf(l.items) }));
    expect(race.calls()).toBe(2);
    // En el replanificado item-2 cambió en el servidor y el panel no lo tocó => se conserva.
    expect(r.stats).toMatchObject({ updated: 1, keptServer: 1 });
    const after = await mk().loadItems!();
    expect(byId(after.items, 'item-1').name).toBe('Editado');
    expect(byId(after.items, 'item-2').description).toBe('concurrente');
  });

  it('si el guard vuelve a abortar: concurrent=true y nada del batch persiste', async () => {
    const l = await seed();
    const race = racingItems(2, `UPDATE products SET description = 'otro', updated_at = ?1 WHERE id = 'item-2'`);
    const items = back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Nunca' } : x));
    const data = { ...l.data, website: { title: 'Nunca' } };
    const r = await save(mk({ items: race.items }), { items, knownItems: knownOf(l.items), data, knownDataRev: l.dataRev });
    expect(r).toEqual({ ok: false, conflict: true, conflicts: [], dataConflict: false, concurrent: true });
    const after = await mk().loadItems!();
    expect(byId(after.items, 'item-1').name).toBe('Producto uno');
    expect((after.data.website as Record<string, unknown>).title).toBe('Tienda de ejemplo');
    expect(byId(after.items, 'item-2').description).toBe('otro');
  });

  it('escritura concurrente en el documento (tabla sin columna de versión de ítems): guard por versionQuery', async () => {
    const l = await seed();
    const ref = createReferenceMappers().data;
    let n = 0;
    const data: D1DataMapper = {
      ...ref,
      async plan(d, doc, now) {
        const p = await ref.plan(d, doc, now);
        if (n++ === 0) await db.prepare(`UPDATE categories SET name = 'Huerta' WHERE id = 3`).run();
        return p;
      },
    };
    const before = await snapshot();
    const spy = vi.spyOn(db, 'batch');
    // Sin base: en el replanificado se vuelve a aplicar (modo clásico del documento).
    const r = ok(await save(mk({ data }), { data: { ...l.data, website: { title: 'Nuevo' } } }));
    expect(n).toBe(2);
    expect(r.siteChanged).toBe(true);
    expect(spy.mock.calls.filter((c) => c[0].length > 3).length).toBeGreaterThanOrEqual(1);
    spy.mockRestore();
    const after = await mk().loadItems!();
    expect((after.data.website as Record<string, unknown>).title).toBe('Nuevo');
    // Modo clásico: el replanificado vuelve a aplicar el documento entrante (pisa la escritura concurrente).
    expect((after.data.categories as { name: string }[]).map((c) => c.name)).toEqual(['Hogar', 'Cocina', 'Jardín']);
    expect(before.site_settings).not.toEqual((await snapshot()).site_settings);
  });

  it('con base del documento: la escritura concurrente produce dataConflict al replanificar', async () => {
    const l = await seed();
    const ref = createReferenceMappers().data;
    let n = 0;
    const data: D1DataMapper = {
      ...ref,
      async plan(d, doc, now) {
        const p = await ref.plan(d, doc, now);
        if (n++ === 0) await db.prepare(`UPDATE site_settings SET value = '{"title":"C"}', updated_at = updated_at + 1 WHERE key = 'website'`).run();
        return p;
      },
    };
    const r = await save(mk({ data }), { data: { ...l.data, website: { title: 'A' } }, knownDataRev: l.dataRev });
    expect(r).toEqual({ ok: false, conflict: true, conflicts: [], dataConflict: true });
    expect(((await mk().loadItems!()).data.website as Record<string, unknown>).title).toBe('C');
  });
});

describe('storage d1: publicData, settings y sin mapper', () => {
  it('publicData: solo activos y no ocultos, sin _rev ni campos de papelera', async () => {
    const l = await seed();
    await save(mk(), { items: [...back(l.items), { id: 'item-3', name: 'Tres', price: 3 }] });
    await save(mk(), { items: back((await mk().loadItems!()).items).filter((x) => x.id !== 'item-3') });
    const pub = await mk().publicData();
    expect(pub.source).toBe('d1');
    expect(pub.extra).toEqual({});
    const list = (pub.products as Record<string, Record<string, unknown>[]>).products!;
    expect(list.map((x) => x.id)).toEqual(['item-1']);
    for (const it of list) {
      expect(it).not.toHaveProperty('_rev');
      expect(it).not.toHaveProperty('deletedAt');
    }
    expect(pub.data).toMatchObject({ website: refDocument.website });
  });

  it('publicData sin publicView: toPanel sin _rev ni papelera, sin ocultos', async () => {
    await seed();
    const { publicView: _p, ...items } = createReferenceMappers().items;
    const pub = await mk({ items: items as Items }).publicData();
    const list = (pub.products as Record<string, Record<string, unknown>[]>).products!;
    expect(list.map((x) => x.id)).toEqual(['item-1']);
    expect(list[0]).not.toHaveProperty('_rev');
  });

  it('settings: fila ausente => {}; lastDeploy ⇄ { lastDeployAt, lastDeployStatus }; la clave vieja deploy se ignora', async () => {
    const s = mk();
    await db.prepare(`INSERT INTO site_settings (key, value, updated_at) VALUES ('deploy', '"https://hook.example.test/x"', 1)`).run();
    expect(await s.getSettings()).toEqual({});
    await s.saveSettings({ lastDeploy: { at: '2026-01-01T00:00:00.000Z', ok: true, status: 200 }, deployHookUrl: 'https://hook.example.test/y' });
    const row = await db.prepare(`SELECT value FROM site_settings WHERE key = 'deploy_status'`).first<{ value: string }>();
    expect(JSON.parse(row!.value)).toEqual({ lastDeployAt: '2026-01-01T00:00:00.000Z', lastDeployStatus: 200 });
    expect(await s.getSettings()).toEqual({ lastDeploy: { at: '2026-01-01T00:00:00.000Z', ok: true, status: 200 } });
    await s.saveSettings({ lastDeploy: { at: '2026-01-02T00:00:00.000Z', ok: false } });
    const row2 = await db.prepare(`SELECT value FROM site_settings WHERE key = 'deploy_status'`).first<{ value: string }>();
    expect(JSON.parse(row2!.value)).toEqual({ lastDeployAt: '2026-01-02T00:00:00.000Z', lastDeployStatus: 'network_error' });
    expect(await s.getSettings()).toEqual({ lastDeploy: { at: '2026-01-02T00:00:00.000Z', ok: false } });
    // La fila del sitio con un status HTTP de error.
    await db.prepare(`UPDATE site_settings SET value = '{"lastDeployAt":"2026-01-03T00:00:00.000Z","lastDeployStatus":502}' WHERE key = 'deploy_status'`).run();
    expect(await s.getSettings()).toEqual({ lastDeploy: { at: '2026-01-03T00:00:00.000Z', ok: false, status: 502 } });
    // La URL del hook nunca se escribió.
    const all = (await db.prepare(`SELECT key, value FROM site_settings`).all<{ key: string; value: string }>()).results;
    expect(all.find((r) => r.value.includes('hook.example.test/y'))).toBeUndefined();
  });

  it('sin mappers: settings funcionan; el resto lanza "storage d1 sin mapper"', async () => {
    const s = createD1Storage({ db, bucket: env.BUCKET, imagePrefix: '/images/', settingsTable: 'site_settings', deployStatusKey: 'deploy_status', revField: '_rev' });
    expect(await s.getSettings()).toEqual({});
    await s.saveSettings({ lastDeploy: { at: 'x', ok: true, status: 204 } });
    expect(await s.getSettings()).toMatchObject({ lastDeploy: { ok: true, status: 204 } });
    for (const call of [() => s.loadItems!(), () => s.saveItems!({ context: refContext }), () => s.publicData(), () => s.load(), () => s.referencedImageKeys()]) {
      // Lanza de forma síncrona (como el stub previo); vía lazyStorage llega como rechazo.
      await expect(Promise.resolve().then(() => call() as Promise<unknown>)).rejects.toThrow('cms-worker: storage d1 sin mapper');
    }
  });

  it('load() clásico: rev global estable y source d1', async () => {
    await seed();
    const a = await mk().load();
    expect(a.source).toBe('d1');
    expect((a.products as Record<string, unknown[]>).products).toHaveLength(2);
    expect((await mk().load()).rev).toBe(a.rev);
  });
});

describe('storage d1: revisión de seguridad', () => {
  /** db que ejecuta `sql` justo después del primer batch de escritura (otro admin escribe tras el commit). */
  function racingAfterBatch(sql: string) {
    const state = { fired: false };
    const proxy = new Proxy(db, {
      get(t, p) {
        if (p === 'batch') {
          return async (stmts: D1PreparedStatement[]) => {
            const r = await t.batch(stmts);
            if (!state.fired && stmts.length > 5) {
              state.fired = true;
              await t.prepare(sql).run();
            }
            return r;
          };
        }
        const v = (t as unknown as Record<string | symbol, unknown>)[p];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    }) as D1Database;
    return { db: proxy, state };
  }

  it("M1: escritura ajena entre el commit y la recarga => revs '' y el próximo save da conflicto (no pisa)", async () => {
    const l = await seed();
    const race = racingAfterBatch(`UPDATE products SET description = 'EDIT DE B', updated_at = updated_at + 1000 WHERE id = 'item-1'`);
    const itemsA = back(l.items).map((x) => (x.id === 'item-1' ? { ...x, name: 'Nombre de A' } : x));
    const r = ok(await save(mk({ db: race.db }), { items: itemsA, knownItems: knownOf(l.items) }));
    expect(race.state.fired).toBe(true);
    expect(r.revs).toEqual({ 'item-1': '', 'item-2': '' });
    expect(r.dataRev).not.toBe('');
    // El panel guarda esos revs como base y vuelve a guardar su lista local.
    const knownA = new Map(knownOf(l.items));
    for (const [k, v] of Object.entries(r.revs!)) knownA.set(k, v);
    const r2 = await save(mk(), { items: itemsA.map((x) => (x.id === 'item-2' ? { ...x, price: 7777 } : x)), knownItems: knownA });
    // Base '' (desconocida): todo lo que difiera del servidor es conflicto; nada se pisa sin confirmar.
    expect(r2).toMatchObject({ ok: false, conflict: true });
    if (!r2.ok && 'conflicts' in r2) expect(r2.conflicts.map((c) => c.id).sort()).toEqual(['item-1', 'item-2']);
    expect(byId((await mk().loadItems!()).items, 'item-1').description).toBe('EDIT DE B');
  });

  it("M1: escritura ajena en el documento tras el commit => dataRev ''", async () => {
    const l = await seed();
    const race = racingAfterBatch(`UPDATE site_settings SET value = '{"title":"B"}', updated_at = updated_at + 1000 WHERE key = 'website'`);
    const r = ok(await save(mk({ db: race.db }), { data: { ...l.data, promotions: { enabled: true } }, items: back(l.items).map((x) => (x.id === 'item-1' ? { ...x, price: 1 } : x)), knownItems: knownOf(l.items), knownDataRev: l.dataRev }));
    expect(r.dataRev).toBe('');
    expect(r.revs!['item-1']).not.toBe('');
    const r2 = await save(mk(), { data: { ...l.data, promotions: { enabled: true }, website: { title: 'A' } }, knownDataRev: r.dataRev });
    expect(r2).toMatchObject({ ok: false, dataConflict: true });
  });

  it('M1: sin escritura, una escritura ajena tras la lectura inicial también invalida los revs', async () => {
    const l = await seed();
    const ref = createReferenceMappers().items;
    let n = 0;
    const items: Items = {
      ...ref,
      async load(d, ids) {
        const out = await ref.load(d, ids);
        // Tras la carga del plan (sin ids), otro admin escribe.
        if (!ids && n++ === 0) await db.prepare(`UPDATE products SET updated_at = updated_at + 5 WHERE id = 'item-2'`).run();
        return out;
      },
    };
    const r = ok(await save(mk({ items }), { items: back(l.items), knownItems: knownOf(l.items) }));
    expect(r.written).toBe(false);
    expect(r.revs).toEqual({ 'item-1': '', 'item-2': '' });
  });

  it('L1: versionQuery con comentario final y con WITH propio + ?1 + v entero', async () => {
    const l = await seed();
    const ref = createReferenceMappers().data;
    const withComment: D1DataMapper = { ...ref, versionQuery: { sql: `${ref.versionQuery.sql} -- versión del documento` } };
    ok(await save(mk({ data: withComment }), { data: { ...l.data, website: { title: 'X' } } }));
    const withCte: D1DataMapper = {
      ...ref,
      versionQuery: {
        sql: `WITH s AS (SELECT updated_at FROM site_settings WHERE key <> ?1)
              SELECT (SELECT ifnull(max(updated_at), 0) FROM s) + (SELECT count(*) FROM categories WHERE name <> ?1) AS v;`,
        params: ['zz'],
      },
    };
    const l2 = await mk({ data: withCte }).loadItems!();
    const r = ok(await save(mk({ data: withCte }), { data: { ...l2.data, website: { title: 'Con WITH' } }, knownDataRev: l2.dataRev }));
    expect(r.written).toBe(true);
  });

  it('L1: params que no coinciden con el SQL => error claro y log sin datos', async () => {
    await seed();
    const ref = createReferenceMappers().data;
    const data: D1DataMapper = { ...ref, versionQuery: { sql: ref.versionQuery.sql, params: ['sobra-secreto'] } };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(save(mk({ data }), { data: { website: { title: 'Y' } } })).rejects.toThrow(/versiones d1/);
    expect(spy).toHaveBeenCalled();
    expect(JSON.stringify(spy.mock.calls)).not.toContain('sobra-secreto');
    spy.mockRestore();
  });

  it('L2: ids repetidos se rechazan aunque el mapper no lo haga', async () => {
    await seed();
    const before = await snapshot();
    const ref = createReferenceMappers().items;
    const items: Items = { ...ref, normalize: (raw, ctx) => raw.flatMap((x) => ref.normalize([x], ctx)) };
    const r = await save(mk({ items }), { items: [...refPanelItems(), { ...refPanelItems()[0], name: 'Duplicado' }] });
    expect(r).toEqual({ ok: false, invalid: true, error: 'Hay ítems con ID duplicado', details: ['ID duplicado: item-1'] });
    expect(await snapshot()).toEqual(before);
  });

  it('L3: el batch se aplicó pero la respuesta falló => el replanificado vacío informa written con los flags', async () => {
    const l = await seed();
    const proxy = new Proxy(db, {
      get(t, p) {
        if (p === 'batch') {
          let first = true;
          return async (stmts: D1PreparedStatement[]) => {
            const r = await t.batch(stmts);
            if (first && stmts.length > 5) {
              first = false;
              throw new Error('respuesta perdida');
            }
            return r;
          };
        }
        const v = (t as unknown as Record<string | symbol, unknown>)[p];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    }) as D1Database;
    const r = ok(await save(mk({ db: proxy }), { data: { ...l.data, website: { title: 'Aplicado' } }, knownDataRev: l.dataRev }));
    expect(r).toMatchObject({ written: true, deployNeeded: true, siteChanged: true });
    expect(((await mk().loadItems!()).data.website as Record<string, unknown>).title).toBe('Aplicado');
  });
});
