import { describe, expect, it } from 'vitest';
import { ConfigError, normalizeConfig, parseConfig } from '../../src/config/index.ts';
import type { CmsConfig, CollectionTab, ObjectListTab, SingleTab, TabConfig, ViewTab } from '../../src/config/index.ts';
import { baseConfig } from './helpers.ts';

const tab = <T extends TabConfig>(c: CmsConfig, slug: string) => c.tabs.find((t) => t.slug === slug) as T;

describe('normalize: defaults', () => {
  it('completa site, theme, images, capabilities y pestañas', () => {
    const { config } = normalizeConfig(baseConfig());
    expect(config.version).toBe(2);
    expect(config.site).toMatchObject({
      id: 'demo',
      name: 'demo',
      locale: 'es-AR',
      currency: 'ARS',
      timeZone: 'America/Argentina/Buenos_Aires',
      apiBase: '/api/admin',
      basePath: '/admin/cms',
      imagePrefix: '/images/',
      imageUrls: 'absolute',
      unsavedWarning: false,
    });
    expect(config.theme).toEqual({ colors: {}, text: {}, fonts: {} });
    expect(config.images).toEqual({
      optimizeImages: { enabled: false, maxSize: 1600, heroMaxSize: 1920, webpQuality: 80, formats: ['webp'], heroFormats: ['webp', 'avif'], avifQuality: 55 },
      variants: [],
      removeBackground: false,
    });
    expect(config.capabilities).toEqual({ storage: 'auto', itemEndpoint: false, temporalEndpoints: false });
    const products = tab<CollectionTab>(config, 'products');
    expect(products).toMatchObject({ collection: 'products', listKey: 'products', idStrategy: 'uuid', newEntryPosition: 'start', lifetime: 'permanent' });
    expect(products.searchFields).toEqual(['name']);
    expect(products.card).toEqual({ title: 'name' });
  });

  it('acepta la config mínima del playground (sin campos ni colección)', () => {
    const { config } = normalizeConfig({
      version: 2,
      site: { id: 'playground' },
      tabs: [
        { slug: 'productos', title: '📦 Productos', type: 'collection', default: true },
        { slug: 'info', title: 'ℹ️ Información', type: 'single' },
      ],
    });
    expect(tab<CollectionTab>(config, 'productos').collection).toBe('products');
    expect(tab<SingleTab>(config, 'info').fields).toEqual([]);
  });

  it('el idioma, la moneda y la zona por defecto se pueden pisar', () => {
    const { config } = normalizeConfig(baseConfig({ site: { id: 'x', locale: 'es-UY', currency: 'UYU', timeZone: 'America/Montevideo' } }));
    expect(config.site).toMatchObject({ locale: 'es-UY', currency: 'UYU', timeZone: 'America/Montevideo' });
  });

  it('optimizeImages acepta boolean y objeto parcial', () => {
    expect(normalizeConfig(baseConfig({ images: { optimizeImages: false } })).config.images.optimizeImages.enabled).toBe(false);
    const c = normalizeConfig(baseConfig({ images: { optimizeImages: { maxSize: 1200 }, removeBackground: true } })).config;
    expect(c.images.optimizeImages).toMatchObject({ maxSize: 1200, webpQuality: 80 });
    expect(c.images.removeBackground).toBe('server');
  });

  it('lifetime temporal completa el bloque temporal con los defaults del diseño', () => {
    const cfg = baseConfig();
    cfg.tabs[0].lifetime = 'temporal';
    const t = tab<CollectionTab>(normalizeConfig(cfg).config, 'products');
    expect(t.temporal).toEqual({
      startField: 'publishedAt',
      endField: 'expiresAt',
      durationMonths: { default: 6 },
      warningDays: { default: 14 },
      minDays: 7,
      extend: { options: [1, 3, 6, 12], max: 36, via: 'draft' },
    });
  });

  it('un bloque temporal sin lifetime lo activa', () => {
    const cfg = baseConfig();
    cfg.tabs[0].temporal = { endField: 'endsAt' };
    const t = tab<CollectionTab>(normalizeConfig(cfg).config, 'products');
    expect(t.lifetime).toBe('temporal');
    expect(t.temporal?.endField).toBe('endsAt');
  });

  it('no muta la entrada', () => {
    const input = baseConfig();
    const copy = structuredClone(input);
    normalizeConfig(input);
    expect(input).toEqual(copy);
  });
});

describe('normalize: alias de campos', () => {
  const fieldsOf = (fields: unknown[]) => {
    const cfg = baseConfig();
    cfg.tabs[0].fields = fields;
    return tab<CollectionTab>(normalizeConfig(cfg).config, 'products').fields;
  };

  it('int/integer/float -> number', () => {
    const [i, n, f, num] = fieldsOf([
      { name: 'a', type: 'int' },
      { name: 'b', type: 'integer' },
      { name: 'c', type: 'float' },
      { name: 'd', type: 'number', integer: true },
    ]);
    expect(i).toMatchObject({ type: 'number', integer: true });
    expect(n).toMatchObject({ type: 'number', integer: true });
    expect(f).toMatchObject({ type: 'number', integer: false });
    expect(num).toMatchObject({ type: 'number', integer: true });
  });

  it('string_list -> tags y talles -> variants (S/M/L por defecto)', () => {
    const [tags, talles, custom] = fieldsOf([
      { name: 'a', type: 'string_list' },
      { name: 'b', type: 'talles' },
      { name: 'c', type: 'variants', defaultVariants: ['38', '40'] },
    ]);
    expect(tags!.type).toBe('tags');
    expect(talles).toMatchObject({ type: 'variants', defaultVariants: ['S', 'M', 'L'] });
    expect(custom!.defaultVariants).toEqual(['38', '40']);
  });

  it('removeBackground:true -> "server"; phone recibe format phone-ar; label derivado del nombre', () => {
    const [img, phone, noLabel] = fieldsOf([
      { name: 'logo', type: 'image', removeBackground: true },
      { name: 'tel', type: 'phone' },
      { name: 'heroImg', type: 'image' },
    ]);
    expect(img!.removeBackground).toBe('server');
    expect(phone!.format).toBe('phone-ar');
    expect(noLabel!.label).toBe('Hero img');
  });
});

describe('normalize: v1 -> v2', () => {
  const v1 = (collections: unknown[], site: unknown = { name: 'Mi Tienda' }) => ({ site, collections });

  it('deriva site.id de site.name y avisa; siteId de opciones tiene prioridad', () => {
    const a = normalizeConfig(v1([]));
    expect(a.config.site.id).toBe('mi-tienda');
    expect(a.warnings.some((w) => w.path === 'site.id')).toBe(true);
    expect(normalizeConfig(v1([]), { siteId: 'otro' }).config.site.id).toBe('otro');
  });

  it('no hereda data.colors: el tema queda vacío aunque haya una colección colors', () => {
    const { config } = normalizeConfig(
      v1([{ name: 'colors', label: 'Colores', type: 'single', rootKey: 'colors', fields: [{ name: 'primary', label: 'P', type: 'color' }] }]),
    );
    expect(config.theme).toEqual({ colors: {}, text: {}, fonts: {} });
  });

  it('el título queda como en v1 (no agrega emojis) y el ícono va en `icon`', () => {
    const { config } = normalizeConfig(
      v1([
        { name: 'a', label: 'Reseñas', icon: 'star', type: 'object_list', rootKey: 'reviews' },
        { name: 'b', label: '🎯 Ya tiene', icon: 'star', type: 'object_list', rootKey: 'x' },
        { name: 'c', label: 'Sin icono', type: 'object_list', rootKey: 'y' },
      ]),
    );
    expect(config.tabs.map((t) => t.title)).toEqual(['Reseñas', '🎯 Ya tiene', 'Sin icono']);
    expect(config.tabs.map((t) => t.icon)).toEqual(['star', 'star', undefined]);
  });

  it('displayField/secondaryDisplayField/badgeField de collection -> card; object_list -> secondaryTemplate', () => {
    const { config } = normalizeConfig(
      v1([
        {
          name: 'products',
          label: 'Productos',
          type: 'collection',
          listKey: 'products',
          displayField: 'name',
          secondaryDisplayField: 'price',
          badgeField: 'category',
          fields: [
            { name: 'name', label: 'N', type: 'string' },
            { name: 'price', label: 'P', type: 'float' },
            { name: 'category', label: 'C', type: 'tags' },
            { name: 'images', label: 'I', type: 'image_list' },
          ],
        },
        { name: 'hours', label: 'Horarios', type: 'object_list', rootKey: 'hours', displayField: 'days', secondaryDisplayField: 'time' },
      ]),
    );
    expect(tab<CollectionTab>(config, 'products').card).toMatchObject({ title: 'name', subtitle: 'price', subtitleFormat: 'currency', image: 'images', chips: 'category' });
    expect(tab<ObjectListTab>(config, 'hours').secondaryTemplate).toBe('{time}');
  });

  it('collection con filter + fieldsFrom -> view; el filter sin fieldsFrom queda en la colección', () => {
    const { config } = normalizeConfig(
      v1([
        { name: 'products', label: 'P', type: 'collection', listKey: 'products', filter: { field: 'hidden', equals: false }, fields: [{ name: 'name', label: 'N', type: 'string' }] },
        { name: 'hiddenProducts', label: 'O', type: 'collection', listKey: 'products', filter: { field: 'hidden', equals: true }, fieldsFrom: 'products' },
      ]),
    );
    expect(tab<CollectionTab>(config, 'products').filter).toEqual({ field: 'hidden', equals: false });
    expect(tab<ViewTab>(config, 'hiddenProducts')).toMatchObject({ type: 'view', of: 'products', filter: { field: 'hidden', equals: true } });
  });

  it('hidden_products + lifecycle (antiguedades-d1): vistas, capacidades y lifetime temporal', () => {
    const { config } = normalizeConfig(
      v1([
        {
          name: 'products',
          label: 'Catálogo',
          type: 'collection',
          listKey: 'products',
          fields: [
            { name: 'name', label: 'N', type: 'string' },
            { name: 'publishedAt', label: 'P', type: 'date', default: 'today' },
            { name: 'expiresAt', label: 'V', type: 'date', minDays: 7 },
          ],
        },
        { name: 'lifecycle', label: 'Vencimiento', type: 'single', rootKey: 'lifecycle', fields: [{ name: 'expirationMonths', label: 'M', type: 'integer', default: 3 }] },
        { name: 'hidden', label: 'Ocultos', type: 'hidden_products', listKey: 'products' },
        { name: 'expiring', label: 'Por vencer', type: 'lifecycle', view: 'expiring' },
        { name: 'trash', label: 'Papelera', type: 'lifecycle', view: 'trash' },
      ]),
    );
    expect(config.capabilities.itemEndpoint).toBe('/products/{id}');
    expect(config.capabilities.temporalEndpoints).toEqual({ list: '/lifecycle', extend: '/products/{id}/extend' });
    const products = tab<CollectionTab>(config, 'products');
    expect(products.lifetime).toBe('temporal');
    expect(products.temporal).toMatchObject({ durationMonths: { from: 'data.lifecycle.expirationMonths', default: 3 }, extend: { via: 'endpoint' } });
    expect(tab<ViewTab>(config, 'hidden')).toMatchObject({ of: 'products', filter: { field: 'hidden', equals: true }, quickActions: [{ label: 'Mostrar', set: { hidden: false } }] });
    expect(tab<ViewTab>(config, 'expiring').filter).toEqual({ temporal: 'expiring' });
    expect(config.tabs.find((t) => t.slug === 'trash')).toMatchObject({ type: 'extension', extension: 'lifecycleTrash' });
  });

  it('multi_root con category_tree -> category_tree con cascada; multi_root común -> single sin rootKey', () => {
    const { config } = normalizeConfig(
      v1([
        { name: 'products', label: 'P', type: 'collection', listKey: 'products', fields: [{ name: 'category', label: 'C', type: 'tags' }] },
        { name: 'tree', label: 'Categorías', type: 'multi_root', fields: [{ name: 'categoryTree', label: 'T', type: 'category_tree' }] },
        { name: 'taxonomies', label: 'Filtros', type: 'multi_root', fields: [{ name: 'filters', label: 'F', type: 'tags' }] },
      ]),
    );
    expect(config.tabs.find((t) => t.slug === 'tree')).toMatchObject({ type: 'category_tree', treeKey: 'categoryTree', cascade: [{ tab: 'products', field: 'category' }] });
    const tax = tab<SingleTab>(config, 'taxonomies');
    expect(tax.type).toBe('single');
    expect(tax.rootKey).toBeUndefined();
  });

  it('guest_lists -> extension guestLists', () => {
    const { config, warnings } = normalizeConfig(v1([{ name: 'guestLists', label: 'Invitados', icon: 'guests', type: 'guest_lists' }]));
    expect(config.tabs[0]).toMatchObject({ type: 'extension', extension: 'guestLists', title: 'Invitados' });
    expect(warnings.some((w) => w.message.includes('guestLists'))).toBe(true);
  });

  it('optionsSource sin prefijo, {placeholder} de labels y talles con "inmediata"', () => {
    const { config } = normalizeConfig(
      v1([
        {
          name: 'products',
          label: 'P',
          type: 'collection',
          listKey: 'products',
          fields: [
            { name: 'cat', label: 'C', type: 'select', optionsSource: 'eventGallery.categories' },
            { name: 'carousel', label: 'O', type: 'select', options: [{ value: '', label: 'No' }, { value: '60', label: 'Alta ({promoHigh}%)' }] },
            { name: 'talles', label: 'T', type: 'talles', hint: 'Agotado → En stock → Entrega inmediata' },
          ],
        },
        { name: 'promotions', label: 'Promos', type: 'single', rootKey: 'promotions', fields: [{ name: 'promoHigh', label: 'H', type: 'integer' }] },
      ]),
    );
    const fields = tab<CollectionTab>(config, 'products').fields;
    expect(fields[0]!.optionsSource).toBe('data.eventGallery.categories');
    expect(fields[1]!.options).toEqual([
      { value: '', label: 'No' },
      { value: '60', label: 'Alta ({data.promotions.promoHigh}%)' },
    ]);
    expect(tab<CollectionTab>(config, 'products').card.badges).toEqual([{ field: 'carousel', map: { '60': 'Alta ({data.promotions.promoHigh}%)' } }]);
    expect(fields[2]).toMatchObject({ type: 'variants', immediate: true });
  });

  it('claves muertas (file, identifier) se ignoran con un único aviso', () => {
    const { warnings } = normalizeConfig(v1([{ name: 'a', label: 'A', type: 'single', rootKey: 'a', file: 'x.json', identifier: 'id' }]));
    const dead = warnings.filter((w) => w.message.includes('sin uso'));
    expect(dead).toHaveLength(1);
    expect(dead[0]!.message).toContain('file');
    expect(dead[0]!.message).toContain('identifier');
  });

  it('un tipo de colección desconocido se conserva para que validate lo marque', () => {
    const { config, warnings } = normalizeConfig(v1([{ name: 'x', label: 'X', type: 'raro' }]));
    expect((config.tabs[0] as { type: string }).type).toBe('raro');
    expect(warnings.some((w) => w.path === 'collections[0].type')).toBe(true);
  });
});

describe('normalize/parseConfig: errores', () => {
  it('rechaza lo que no es un objeto y las versiones desconocidas', () => {
    expect(() => normalizeConfig(null)).toThrow(ConfigError);
    expect(() => normalizeConfig(baseConfig({ version: 3 }))).toThrow(/version/);
  });

  it('sin version pero con tabs se asume v2 con aviso', () => {
    const cfg = baseConfig();
    delete cfg.version;
    const { config, warnings, migrated } = normalizeConfig(cfg);
    expect(migrated).toBe(false);
    expect(config.version).toBe(2);
    expect(warnings[0]!.path).toBe('version');
  });

  it('parseConfig lanza ConfigError con la ruta de cada error', () => {
    const cfg = baseConfig();
    cfg.tabs[0].fields[0].type = 'texto';
    try {
      parseConfig(cfg);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).message).toContain('tabs[0].fields[0].type');
      expect((e as ConfigError).issues[0]!.severity).toBe('error');
    }
  });
});

describe('normalize: hidden_products filtra el catálogo', () => {
  it('la colección origen recibe filter hidden=false; una con filter propio no cambia', () => {
    const col = (extra: Record<string, unknown>) => ({ name: 'products', label: 'P', type: 'collection', listKey: 'products', fields: [{ name: 'name', label: 'N', type: 'string' }], ...extra });
    const hidden = { name: 'hidden', label: 'O', type: 'hidden_products', listKey: 'products' };
    const a = normalizeConfig({ site: { name: 'x' }, collections: [col({}), hidden] }).config;
    expect(tab<CollectionTab>(a, 'products').filter).toEqual({ field: 'hidden', equals: false });
    const b = normalizeConfig({ site: { name: 'x' }, collections: [col({}) ] }).config;
    expect(tab<CollectionTab>(b, 'products').filter).toBeUndefined();
    const c = normalizeConfig({ site: { name: 'x' }, collections: [col({ filter: { field: 'z', equals: 1 } }), hidden] }).config;
    expect(tab<CollectionTab>(c, 'products').filter).toEqual({ field: 'z', equals: 1 });
  });
});
