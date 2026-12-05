import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sin tipos
import { buildSchema, serializeSchema } from '../../schema/build.mjs';
import * as V from '../../src/config/vocab.ts';

const schemaPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../schema/gammacms.config.schema.json');
const schema: any = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
const sorted = (a: readonly string[]) => [...a].sort();

/** Recorre el schema y devuelve cada `properties.<clave>` (y `oneOf` con `const`) con su ruta. */
function collectDescribed(node: any, trail = '#'): { path: string; node: any; kind: 'property' | 'const' }[] {
  const found: { path: string; node: any; kind: 'property' | 'const' }[] = [];
  if (Array.isArray(node)) {
    node.forEach((n, i) => found.push(...collectDescribed(n, `${trail}[${i}]`)));
    return found;
  }
  if (node === null || typeof node !== 'object') return found;
  if (node.properties && typeof node.properties === 'object') {
    for (const [k, v] of Object.entries(node.properties)) found.push({ path: `${trail}.${k}`, node: v, kind: 'property' });
  }
  if (Array.isArray(node.oneOf) && node.oneOf.every((o: any) => 'const' in o)) {
    for (const o of node.oneOf) found.push({ path: `${trail}=${o.const}`, node: o, kind: 'const' });
  }
  for (const [k, v] of Object.entries(node)) found.push(...collectDescribed(v, `${trail}.${k}`));
  return found;
}

describe('schema v2', () => {
  it('el JSON publicado coincide con lo que genera schema/build.mjs (pnpm build:schema)', () => {
    expect(schema).toEqual(buildSchema());
    expect(fs.readFileSync(schemaPath, 'utf8')).toBe(serializeSchema());
  });

  it('cada clave (properties) y cada tipo de pestaña/campo tiene description', () => {
    const items = collectDescribed(schema);
    expect(items.length).toBeGreaterThan(150);
    const missing = items
      .filter((i) => !/\.(if|then)\./.test(i.path)) // condiciones de if/then, no documentan claves
      .filter((i) => typeof i.node.description !== 'string' || i.node.description.trim() === '').map((i) => i.path);
    expect(missing).toEqual([]);
  });

  it('los tipos de pestaña del schema son los de vocab y cada uno tiene descripción útil', () => {
    const typeProp = schema.definitions.tab.properties.type;
    expect(sorted(typeProp.oneOf.map((o: any) => o.const))).toEqual(sorted(V.TAB_TYPES));
    for (const o of typeProp.oneOf) expect(o.description.length).toBeGreaterThan(40);
  });

  it('los tipos de campo (con alias) del schema son los de vocab', () => {
    const typeProp = schema.definitions.field.properties.type;
    expect(sorted(typeProp.oneOf.map((o: any) => o.const))).toEqual(sorted(V.FIELD_TYPE_INPUTS));
    for (const o of typeProp.oneOf) expect(o.description.length).toBeGreaterThan(5);
  });

  it('las claves de pestaña y de campo del schema coinciden con vocab (la validación y el schema no se desfasan)', () => {
    const tabKeys = new Set<string>(V.TAB_COMMON_KEYS);
    for (const keys of Object.values(V.TAB_KEYS_BY_TYPE)) for (const k of keys) tabKeys.add(k);
    expect(sorted(Object.keys(schema.definitions.tab.properties))).toEqual(sorted([...tabKeys]));
    expect(sorted(Object.keys(schema.definitions.field.properties))).toEqual(sorted(V.FIELD_KEYS));
    expect(sorted(Object.keys(schema.definitions.section.properties))).toEqual(sorted(V.SECTION_KEYS));
  });

  it('claves de raíz, site, capacidades, imágenes y tema coinciden con vocab', () => {
    expect(sorted(Object.keys(schema.properties))).toEqual(sorted(V.ROOT_KEYS));
    expect(sorted(Object.keys(schema.properties.site.properties))).toEqual(sorted(V.SITE_KEYS));
    expect(sorted(Object.keys(schema.properties.capabilities.properties))).toEqual(sorted(V.CAPABILITY_KEYS));
    expect(sorted(Object.keys(schema.properties.images.properties))).toEqual(sorted(V.IMAGES_KEYS));
    expect(sorted(Object.keys(schema.properties.theme.properties))).toEqual(sorted(V.THEME_KEYS));
    expect(sorted(Object.keys(schema.properties.images.properties.optimizeImages.oneOf[1].properties))).toEqual(sorted(V.OPTIMIZE_KEYS));
    const tabProps = schema.definitions.tab.properties;
    expect(sorted(Object.keys(tabProps.card.properties))).toEqual(sorted(V.CARD_KEYS));
    expect(sorted(Object.keys(tabProps.temporal.properties))).toEqual(sorted(V.TEMPORAL_KEYS));
    expect(sorted(Object.keys(tabProps.duplicate.properties))).toEqual(sorted(V.DUPLICATE_KEYS));
    expect(sorted(Object.keys(tabProps.filters.properties))).toEqual(sorted(V.FILTERS_KEYS));
  });

  it('los enums del schema salen de vocab', () => {
    const p = schema.definitions.tab.properties;
    expect(p.idStrategy.enum).toEqual([...V.ID_STRATEGIES]);
    expect(p.lifetime.enum).toEqual([...V.LIFETIMES]);
    expect(p.newEntryPosition.enum).toEqual([...V.POSITIONS]);
    expect(schema.properties.capabilities.properties.storage.enum).toEqual([...V.STORAGE_MODES]);
    expect(schema.properties.site.properties.imageUrls.enum).toEqual([...V.IMAGE_URL_MODES]);
  });

  it('exige site.id y version 2; site.id sin espacios', () => {
    expect(schema.required).toEqual(['version', 'site', 'tabs']);
    expect(schema.properties.site.required).toEqual(['id']);
    expect(schema.properties.version.const).toBe(2);
    expect(new RegExp(schema.properties.site.properties.id.pattern).test('ropa-a')).toBe(true);
    expect(new RegExp(schema.properties.site.properties.id.pattern).test('Ropa A')).toBe(false);
  });

  it('incluye la referencia por componente para generar el README', () => {
    const names = schema['x-components'].map((c: any) => c.component);
    for (const expected of ['CmsLayout', 'CmsNavBar', 'CmsCollectionGrid / CmsCard', 'CmsCategoryTree', 'CmsExtensionHost', 'Quitar fondo']) expect(names).toContain(expected);
    for (const c of schema['x-components']) {
      expect(c.description.length).toBeGreaterThan(10);
      expect(c.keys.length).toBeGreaterThan(0);
    }
  });
});
