import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import { main } from '../../bin/migrate-config.mjs';
import { normalizeConfig } from '../../src/config/index.ts';
import { fixturePath, readFixture } from './helpers.ts';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { stdout: { write: (s: string) => out.push(s) }, stderr: { write: (s: string) => err.push(s) } }, out: () => out.join(''), err: () => err.join('') };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-migrate-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('bin/migrate-config', () => {
  const input = fixturePath('antiguedades-d1', 'v1');

  it('sin archivo de salida escribe el v2 a stdout y los avisos a stderr', async () => {
    const c = capture();
    const code = await main([input], c.io);
    expect(code ?? 0).toBe(0);
    expect(JSON.parse(c.out())).toEqual(normalizeConfig(readFixture('antiguedades-d1', 'v1')).config);
    expect(c.err()).toMatch(/v1 -> v2: 8 pestañas, 0 errores/);
    expect(c.err()).toContain('AVISO site.id');
  });

  it('con archivo de salida lo escribe y no toca el original', async () => {
    const before = fs.readFileSync(input, 'utf8');
    const outFile = path.join(dir, 'v2.json');
    const c = capture();
    expect((await main([input, outFile], c.io)) ?? 0).toBe(0);
    expect(JSON.parse(fs.readFileSync(outFile, 'utf8')).version).toBe(2);
    expect(fs.readFileSync(input, 'utf8')).toBe(before);
  });

  it('no pisa un archivo existente ni la entrada sin --force', async () => {
    const copy = path.join(dir, 'gammacms.config.json');
    fs.copyFileSync(input, copy);
    const original = fs.readFileSync(copy, 'utf8');
    const c = capture();
    expect(await main([copy, copy], c.io)).toBe(1);
    expect(c.err()).toMatch(/--force/);
    expect(fs.readFileSync(copy, 'utf8')).toBe(original);

    const existing = path.join(dir, 'out.json');
    fs.writeFileSync(existing, 'x');
    expect(await main([input, existing], capture().io)).toBe(1);
    expect(fs.readFileSync(existing, 'utf8')).toBe('x');
    expect((await main([input, existing, '--force'], capture().io)) ?? 0).toBe(0);
    expect(JSON.parse(fs.readFileSync(existing, 'utf8')).version).toBe(2);
  });

  it('--site-id fija el id y --check no escribe nada', async () => {
    const c = capture();
    await main([input, '--site-id', 'mi-sitio'], c.io);
    expect(JSON.parse(c.out()).site.id).toBe('mi-sitio');
    expect(c.err()).not.toContain('AVISO site.id');

    const chk = capture();
    expect((await main([input, '--check'], chk.io)) ?? 0).toBe(0);
    expect(chk.out()).toBe('');
  });

  it('--site-id no pisa el site.id que ya trae la v1', async () => {
    const v1 = { ...readFixture('antiguedades-d1', 'v1'), site: { id: 'existente', name: 'X' } };
    const file = path.join(dir, 'with-id.json');
    fs.writeFileSync(file, JSON.stringify(v1));
    const c = capture();
    await main([file, '--site-id', 'otro'], c.io);
    expect(JSON.parse(c.out()).site.id).toBe('existente');
  });

  it('entrada ilegible o config inválida: código 1 y nada escrito', async () => {
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{ no es json');
    const c1 = capture();
    expect(await main([bad], c1.io)).toBe(1);
    expect(c1.err()).toMatch(/No se pudo leer/);

    const invalid = path.join(dir, 'invalid.json');
    fs.writeFileSync(invalid, JSON.stringify({ version: 2, site: { id: 'x' }, tabs: [{ slug: 'a', title: 'A', type: 'single', fields: [{ name: 'f', type: 'nope' }] }] }));
    const c2 = capture();
    const outFile = path.join(dir, 'never.json');
    expect(await main([invalid, outFile], c2.io)).toBe(1);
    expect(c2.err()).toContain('ERROR tabs[0].fields[0].type');
    expect(fs.existsSync(outFile)).toBe(false);
  });

  it('--slug: intercambio en una sola pasada y actualiza referencedBy y orígenes collection.<slug>', async () => {
    const cfg = {
      version: 2,
      site: { id: 'x' },
      tabs: [
        { slug: 'a', title: 'A', type: 'collection', collection: 'products', fields: [{ name: 'model', type: 'string' }] },
        { slug: 'b', title: 'B', type: 'collection', collection: 'otros', fields: [{ name: 'm', type: 'select', optionsSource: 'collection.a.model' }] },
        { slug: 'va', title: 'VA', type: 'view', of: 'a', filter: { field: 'model', equals: 'x' } },
        { slug: 'l', title: 'L', type: 'object_list', rootKey: 'list', itemLabel: 'x', fields: [{ name: 'n', type: 'string' }], referencedBy: [{ tab: 'b', field: 'm' }] },
      ],
    };
    const file = path.join(dir, 'swap.json');
    fs.writeFileSync(file, JSON.stringify(cfg));
    const c = capture();
    expect((await main([file, '--slug', 'a=b', '--slug', 'b=a'], c.io)) ?? 0).toBe(0);
    const out = JSON.parse(c.out());
    const bySlug = Object.fromEntries(out.tabs.map((t: { slug: string }) => [t.slug, t]));
    expect(bySlug.b.collection).toBe('products');
    expect(bySlug.a.collection).toBe('otros');
    expect(bySlug.a.fields[0].optionsSource).toBe('collection.b.model');
    expect(bySlug.va.of).toBe('b');
    expect(bySlug.l.referencedBy[0].tab).toBe('a');
  });

  it('uso incorrecto: código 2', async () => {
    expect(await main([], capture().io)).toBe(2);
    expect(await main([input, '--nada'], capture().io)).toBe(2);
  });
});
