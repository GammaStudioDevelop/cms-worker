import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeConfig, validateConfig } from '../../src/config/index.ts';
import type { CmsConfig, TabConfig } from '../../src/config/index.ts';
import { FIXTURES, FIXTURES_DIR, fixturePath, readFixture } from './helpers.ts';

/** Resumen legible de la estructura: es lo que se revisa a mano en el snapshot. */
function summarize(config: CmsConfig) {
  const fieldSummary = (tab: TabConfig) =>
    'fields' in tab ? tab.fields.map((f) => `${f.name}:${f.type}${f.type === 'number' && f.integer ? '(int)' : ''}`) : undefined;
  return {
    site: config.site.id,
    capabilities: config.capabilities,
    tabs: config.tabs.map((t) => ({
      slug: t.slug,
      type: t.type,
      title: t.title,
      lifetime: t.lifetime,
      ...(t.type === 'collection' ? { collection: t.collection, filter: t.filter, filters: t.filters, card: t.card.title, temporal: t.temporal ? 'sí' : undefined } : {}),
      ...(t.type === 'single' || t.type === 'object_list' ? { rootKey: t.rootKey } : {}),
      ...(t.type === 'view' ? { of: t.of, filter: t.filter } : {}),
      ...(t.type === 'category_tree' ? { treeKey: t.treeKey, cascade: t.cascade } : {}),
      ...(t.type === 'extension' ? { extension: t.extension, options: t.options } : {}),
      fields: fieldSummary(t),
    })),
  };
}

describe.each(FIXTURES)('fixture %s', (name) => {
  const v1 = readFixture(name, 'v1');

  it('v1 -> v2: normalize produce una config que pasa validate sin errores', () => {
    const { config, migrated } = normalizeConfig(v1);
    expect(migrated).toBe(true);
    const result = validateConfig(config);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('coincide con el v2 guardado en fixtures/ (snapshot de archivo)', async () => {
    const { config } = normalizeConfig(v1);
    await expect(`${JSON.stringify(config, null, 2)}\n`).toMatchFileSnapshot(fixturePath(name, 'v2'));
  });

  it('estructura (pestañas, tipos y alias resueltos)', () => {
    expect(summarize(normalizeConfig(v1).config)).toMatchSnapshot();
  });

  it('el v2 guardado es válido e idempotente al normalizarse de nuevo', () => {
    const v2 = readFixture(name, 'v2');
    expect(validateConfig(v2).errors).toEqual([]);
    const again = normalizeConfig(v2);
    expect(again.migrated).toBe(false);
    expect(again.config).toEqual(v2);
  });

  it('no deja alias ni tipos v1 en la salida', () => {
    const text = JSON.stringify(normalizeConfig(v1).config);
    for (const alias of ['int', 'integer', 'float', 'talles', 'string_list', 'multi_root', 'hidden_products', 'lifecycle', 'guest_lists']) {
      expect(text.includes(`"type":"${alias}"`), `quedó type:${alias}`).toBe(false);
    }
    expect(text).not.toContain('"collections"');
  });
});

describe('anonimización de fixtures (repo público)', () => {
  const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json'));

  it('hay v1 y v2 de cada uno de los 7 sitios', () => {
    for (const n of FIXTURES) {
      expect(files).toContain(`${n}.v1.json`);
      expect(files).toContain(`${n}.v2.json`);
    }
  });

  it.each(files)('%s: sin emails, dominios ni teléfonos reales', (file) => {
    const text = fs.readFileSync(`${FIXTURES_DIR}/${file}`, 'utf8');
    for (const email of text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) expect(email).toBe('contacto@ejemplo.com');
    for (const url of text.match(/https?:\/\/[^\s"')]+/g) ?? []) {
      expect(url, 'URL no permitida en fixtures').toMatch(
        /^https?:\/\/(example\.com|ig\.me\/m\/usuario|lh3\.googleusercontent\.com|maps\.app\.goo\.gl|fonts\.|raw\.githubusercontent\.com\/GammaStudioDevelop\/cms-worker|\.\.\.)/,
      );
    }
    for (const digits of text.match(/\d{8,}/g) ?? []) expect(digits).toMatch(/^54911000000\d{2}$|^1100000\d{3}$|^12345678\d?$/);
  });
});
