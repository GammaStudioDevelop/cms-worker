// Paso 0: validateConfig con storage d1 (A puede agregar casos; no cambiar los existentes sin coordinar).
import { describe, expect, it } from 'vitest';
import type { CmsConfig } from '../../src/config';
import { D1_STORAGE_DEFAULTS, validateConfig } from '../../src/config';
import { createReferenceMappers } from '../fixtures/d1-reference/mapper';

const base = { site: { url: 'https://d1.example.test' }, access: { serviceTokens: 'reject' } } as const;
const cfg = (storage: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ ...base, storage: { kind: 'd1', ...storage }, ...extra }) as unknown as CmsConfig;
const ok = (c: CmsConfig) => expect(() => validateConfig(c)).not.toThrow();
const bad = (c: CmsConfig, msg: RegExp) => expect(() => validateConfig(c)).toThrow(msg);
const OFF = { adminRoutes: { data: false, save: false, deploy: false } };

describe('validateConfig: storage d1', () => {
  it('defaults', () => {
    expect(D1_STORAGE_DEFAULTS).toEqual({ settingsTable: 'site_settings', deployStatusKey: 'deploy_status', revField: '_rev', maxBodyBytes: 5 * 1024 * 1024 });
  });

  it("{ kind:'d1' } sin opciones sigue siendo válida (compatibilidad v0.3.0)", () => {
    ok(cfg({}));
    ok(cfg({}, OFF));
  });

  it('con mappers y todas las opciones es válida', () => {
    ok(cfg({ ...createReferenceMappers(), settingsTable: 'site_settings', deployStatusKey: 'deploy_status', revField: '_rev', maxBodyBytes: 1024 }));
    ok(cfg(createReferenceMappers(), { onWrite: async () => {} }));
  });

  it('items y data van juntos', () => {
    const { items, data } = createReferenceMappers();
    bad(cfg({ items }), /storage\.items y storage\.data van juntos/);
    bad(cfg({ data }), /storage\.items y storage\.data van juntos/);
    bad(cfg({ items }, OFF), /van juntos/);
  });

  it('opciones d1 sin mappers con data/save activas => error; con data/save desactivadas => válida', () => {
    bad(cfg({ settingsTable: 'site_settings' }), /requiere storage\.items y storage\.data/);
    bad(cfg({ revField: '_rev' }, { adminRoutes: { data: false } }), /requiere storage\.items/);
    bad(cfg({ revField: '_rev' }, { adminRoutes: { save: false } }), /requiere storage\.items/);
    ok(cfg({ settingsTable: 'site_settings', deployStatusKey: 'deploy_status' }, { adminRoutes: { data: false, save: false } }));
  });

  it.each([
    'site settings',
    'site_settings; DROP TABLE products',
    '"site_settings"',
    'main.site_settings',
    '1settings',
    '',
    'a'.repeat(65),
    'tabla-con-guion',
  ])('settingsTable inválido: %j', (name) => {
    bad(cfg({ ...createReferenceMappers(), settingsTable: name }), /storage\.settingsTable debe ser un identificador SQL/);
  });

  it('settingsTable no string => error', () => {
    bad(cfg({ ...createReferenceMappers(), settingsTable: 3 }), /settingsTable/);
  });

  it.each(["deploy'status", 'deploy status', ''])('deployStatusKey inválido: %j', (key) => {
    bad(cfg({ ...createReferenceMappers(), deployStatusKey: key }), /storage\.deployStatusKey/);
  });

  it('revField y maxBodyBytes', () => {
    bad(cfg({ ...createReferenceMappers(), revField: 'a.b' }), /storage\.revField/);
    bad(cfg({ ...createReferenceMappers(), maxBodyBytes: 0 }), /storage\.maxBodyBytes/);
    bad(cfg({ ...createReferenceMappers(), maxBodyBytes: 1.5 }), /storage\.maxBodyBytes/);
    bad(cfg({ ...createReferenceMappers(), maxBodyBytes: Infinity }), /storage\.maxBodyBytes/);
  });

  it('opción desconocida => error', () => {
    bad(cfg({ collections: ['products'] }), /storage\.collections no es una opcion conocida de storage d1/);
  });

  it('mapper de ítems incompleto o con versionColumn inseguro', () => {
    const { items, data } = createReferenceMappers();
    bad(cfg({ items: { ...items, normalize: undefined }, data }), /storage\.items\.normalize debe ser una funcion/);
    bad(cfg({ items: { ...items, cleanupStatements: 'x' }, data }), /storage\.items\.cleanupStatements debe ser una funcion/);
    bad(cfg({ items: { ...items, versionColumn: undefined }, data }), /versionColumn es obligatorio/);
    bad(cfg({ items: { ...items, versionColumn: { table: 'products', id: 'id', column: 'updated_at; --' } }, data }), /versionColumn\.column/);
    bad(cfg({ items: { ...items, collection: 'data' }, data }), /collection no puede ser 'data'/);
    bad(cfg({ items: { ...items, collection: 'con espacio' }, data }), /collection debe ser un nombre simple/);
    bad(cfg({ items: 'x', data }), /storage\.items debe ser un objeto/);
  });

  it('mapper del documento incompleto', () => {
    const { items, data } = createReferenceMappers();
    bad(cfg({ items, data: { ...data, plan: undefined } }), /storage\.data\.plan debe ser una funcion/);
    bad(cfg({ items, data: { ...data, versionQuery: undefined } }), /versionQuery\.sql es obligatorio/);
    bad(cfg({ items, data: { ...data, versionQuery: { sql: '  ' } } }), /versionQuery\.sql es obligatorio/);
    bad(cfg({ items, data: { ...data, versionQuery: { sql: 'SELECT 1 AS v', params: 'x' } } }), /versionQuery\.params/);
  });

  it('deploy.allowPanelHook con d1 => error (también sin mappers); false explícito es válido', () => {
    bad(cfg({}, { deploy: { allowPanelHook: true } }), /deploy\.allowPanelHook no se permite con storage d1/);
    bad(cfg(createReferenceMappers(), { deploy: { allowPanelHook: true } }), /allowPanelHook/);
    ok(cfg({}, { deploy: { allowPanelHook: false } }));
  });

  it('serveDataFiles con d1 => error', () => {
    bad(cfg({}, { serveDataFiles: true }), /serveDataFiles no se permite con storage d1/);
  });

  it('onWrite debe ser función (cualquier storage)', () => {
    bad(cfg({}, { onWrite: 'x' }), /onWrite debe ser una funcion/);
    bad({ ...base, storage: { kind: 'r2-json' }, onWrite: 1 } as unknown as CmsConfig, /onWrite debe ser una funcion/);
    ok({ ...base, storage: { kind: 'r2-json' }, onWrite: async () => {} } as unknown as CmsConfig);
  });
});

describe('validateConfig: storage d1, revField reservado (agente A)', () => {
  it.each(['id', 'name', 'hidden', 'price', 'images', 'deletedAt', 'dataRev', 'success', '__proto__', 'constructor'])(
    'revField %j => error',
    (field) => {
      bad(cfg({ ...createReferenceMappers(), revField: field }), /storage\.revField/);
    },
  );

  it('revField simple no reservado es válido', () => {
    ok(cfg({ ...createReferenceMappers(), revField: '_rev' }));
    ok(cfg({ ...createReferenceMappers(), revField: '_version' }));
  });
});
