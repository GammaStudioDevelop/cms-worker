import { describe, expect, it } from 'vitest';
import { cmsStaticPaths, resolveTab } from '../../src/index.ts';
import { baseConfig, readFixture } from './helpers.ts';

describe('cmsStaticPaths / resolveTab sobre la config normalizada', () => {
  const playground = {
    version: 2,
    site: { id: 'playground' },
    tabs: [
      { slug: 'productos', title: '📦 Productos', type: 'collection', default: true },
      { slug: 'info', title: 'ℹ️ Información', type: 'single' },
    ],
  };

  it('la pestaña default va en /admin/cms (tab undefined) y las demás por slug', () => {
    expect(cmsStaticPaths(playground)).toEqual([{ params: { tab: undefined } }, { params: { tab: 'info' } }]);
  });

  it('sin default, la primera es la predeterminada; con default no primera, solo ella va sin slug', () => {
    expect(cmsStaticPaths(baseConfig())[0]).toEqual({ params: { tab: undefined } });
    const cfg = baseConfig();
    cfg.tabs.push({ slug: 'b', title: 'B', type: 'single', default: true });
    expect(cmsStaticPaths(cfg)).toEqual([{ params: { tab: 'products' } }, { params: { tab: undefined } }]);
  });

  it('resolveTab devuelve la pestaña normalizada o null', () => {
    expect(resolveTab(playground, undefined)).toMatchObject({ slug: 'productos', type: 'collection', collection: 'products', lifetime: 'permanent' });
    expect(resolveTab(playground, 'info')).toMatchObject({ slug: 'info', fields: [] });
    expect(resolveTab(playground, 'nada')).toBeNull();
  });

  it('acepta configs v1 sin migrar (el panel las sigue leyendo)', () => {
    const v1 = readFixture('suplementos', 'v1');
    const paths = cmsStaticPaths(v1);
    expect(paths).toHaveLength(10);
    expect(paths[0]).toEqual({ params: { tab: undefined } });
    expect(resolveTab(v1, 'pickupPoints')).toMatchObject({ type: 'object_list', rootKey: 'pickupPoints' });
  });

  it('una config inválida falla con la ruta de la clave', () => {
    const bad = baseConfig();
    bad.tabs[0].type = 'tabla';
    expect(() => cmsStaticPaths(bad)).toThrow(/tabs\[0\]\.type/);
  });
});
