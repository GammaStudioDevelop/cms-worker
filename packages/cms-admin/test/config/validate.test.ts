import { describe, expect, it } from 'vitest';
import { formatIssue, normalizeConfig, validateConfig } from '../../src/config/index.ts';
import { baseConfig } from './helpers.ts';

/** Valida y devuelve "ruta -> mensaje" de los errores. */
function errorsOf(cfg: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of validateConfig(cfg).errors) out[e.path] ??= e.message; // primer mensaje por ruta
  return out;
}
const mut = (fn: (c: Record<string, any>) => void) => {
  const c = baseConfig();
  fn(c);
  return c;
};

describe('validate: config válida', () => {
  it('la config mínima es válida, normalizada o no', () => {
    expect(validateConfig(baseConfig()).valid).toBe(true);
    expect(validateConfig(normalizeConfig(baseConfig()).config).valid).toBe(true);
  });

  it('acepta los alias de tipo de campo', () => {
    const c = mut((cfg) => (cfg.tabs[0].fields = ['int', 'integer', 'float', 'string_list', 'talles'].map((type, i) => ({ name: `f${i}`, type }))));
    expect(validateConfig(c).errors).toEqual([]);
  });
});

describe('validate: errores con ruta de la clave', () => {
  it('raíz', () => {
    expect(errorsOf('x')['']).toMatch(/objeto JSON/);
    expect(errorsOf(mut((c) => (c.version = 1)))['version']).toMatch(/Debe ser 2/);
    expect(errorsOf(mut((c) => delete c.site))['site']).toMatch(/obligatoria/);
    expect(errorsOf(mut((c) => (c.tabs = [])))['tabs']).toMatch(/al menos una/);
    expect(errorsOf(mut((c) => delete c.tabs))['tabs']).toMatch(/obligatoria/);
  });

  it('d1: listKey distinto de la colección es error (el backend usa la misma clave)', () => {
    const d1 = (listKey?: string) => mut((c) => { c.capabilities = { storage: 'd1' }; if (listKey) c.tabs[0].listKey = listKey; });
    expect(errorsOf(d1('items'))['tabs[0].listKey']).toMatch(/misma clave/);
    expect(errorsOf(d1('products'))['tabs[0].listKey']).toBeUndefined();
    expect(errorsOf(d1())['tabs[0].listKey']).toBeUndefined();
    expect(errorsOf(mut((c) => (c.tabs[0].listKey = 'items')))['tabs[0].listKey']).toBeUndefined();
  });

  it('site.id obligatorio y con formato', () => {
    expect(errorsOf(mut((c) => (c.site = {})))['site.id']).toMatch(/obligatoria/);
    expect(errorsOf(mut((c) => (c.site = { id: 'Mi Sitio' })))['site.id']).toMatch(/localStorage/);
    expect(errorsOf(mut((c) => (c.site.timeZone = 'Marte/Olimpo')))['site.timeZone']).toMatch(/Zona horaria/);
    expect(errorsOf(mut((c) => (c.site.currency = 'peso')))['site.currency']).toMatch(/ISO 4217/);
    expect(errorsOf(mut((c) => (c.site.imageUrls = 'abs')))['site.imageUrls']).toMatch(/absolute/);
  });

  it('tipo de campo desconocido: tabs[2].fields[0].type', () => {
    const c = mut((cfg) => {
      cfg.tabs.push({ slug: 'a', title: 'A', type: 'single', fields: [] });
      cfg.tabs.push({ slug: 'b', title: 'B', type: 'single', fields: [{ name: 'x', type: 'strng' }] });
    });
    const errs = errorsOf(c);
    expect(errs['tabs[2].fields[0].type']).toMatch(/desconocido "strng".*¿"string"\?/);
  });

  it('pestañas: slug, tipo, título y duplicados', () => {
    const c = mut((cfg) => {
      cfg.tabs.push({ slug: 'products', title: 'Dup', type: 'single' });
      cfg.tabs.push({ slug: 'mal slug', title: 'X', type: 'single' });
      cfg.tabs.push({ slug: 'z', type: 'carrusel' });
      cfg.tabs.push({ slug: 'w', title: 'W' });
    });
    const errs = errorsOf(c);
    expect(errs['tabs[1].slug']).toMatch(/repetido/);
    expect(errs['tabs[2].slug']).toMatch(/URL/);
    expect(errs['tabs[3].title']).toMatch(/obligatoria/);
    expect(errs['tabs[3].type']).toMatch(/Tipo de pestaña desconocido "carrusel"/);
    expect(errs['tabs[4].type']).toMatch(/obligatorio/);
  });

  it('solo una pestaña default', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].default = true;
      cfg.tabs.push({ slug: 'b', title: 'B', type: 'single', default: true });
    });
    expect(errorsOf(c)['tabs']).toMatch(/default/);
  });

  it('claves requeridas por tipo de pestaña', () => {
    const c = mut((cfg) => {
      cfg.tabs.push({ slug: 'l', title: 'L', type: 'object_list' });
      cfg.tabs.push({ slug: 'v', title: 'V', type: 'view' });
      cfg.tabs.push({ slug: 'e', title: 'E', type: 'extension' });
    });
    const errs = errorsOf(c);
    expect(errs['tabs[1].rootKey']).toMatch(/obligatoria/);
    expect(errs['tabs[2].of']).toMatch(/obligatoria/);
    expect(errs['tabs[2].filter']).toMatch(/obligatorio/);
    expect(errs['tabs[3].extension']).toMatch(/obligatoria/);
  });

  it('vistas y cascadas: referencias a otras pestañas', () => {
    const c = mut((cfg) => {
      cfg.tabs.push({ slug: 'v1', title: 'V', type: 'view', of: 'nada', filter: { field: 'hidden', equals: true } });
      cfg.tabs.push({ slug: 'one', title: 'O', type: 'single' });
      cfg.tabs.push({ slug: 'v2', title: 'V', type: 'view', of: 'one', filter: { field: 'h', equals: 1 } });
      cfg.tabs.push({ slug: 'v3', title: 'V', type: 'view', of: 'products', filter: { temporal: 'expiring' } });
      cfg.tabs.push({ slug: 'tree', title: 'T', type: 'category_tree', cascade: [{ tab: 'ghost', field: 'category' }] });
    });
    const errs = errorsOf(c);
    expect(errs['tabs[1].of']).toMatch(/No existe una pestaña con slug "nada"/);
    expect(errs['tabs[3].of']).toMatch(/solo puede apuntar/);
    expect(errs['tabs[4].filter.temporal']).toMatch(/lifetime/);
    expect(errs['tabs[5].cascade[0].tab']).toMatch(/ghost/);
  });

  it('filtros de vista: equals/in/temporal exclusivos', () => {
    const view = (filter: unknown) => mut((c) => c.tabs.push({ slug: 'v', title: 'V', type: 'view', of: 'products', filter }));
    expect(errorsOf(view({ field: 'a', equals: 1, in: [1] }))['tabs[1].filter']).toMatch(/no ambos/);
    expect(errorsOf(view({ field: 'a' }))['tabs[1].filter']).toMatch(/equals/);
    expect(errorsOf(view({ temporal: 'otro' }))['tabs[1].filter.temporal']).toMatch(/Válidos/);
  });

  it('campos: nombre repetido, requeridos por tipo y reglas', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].fields = [
        { name: 'a', type: 'string' },
        { name: 'a', type: 'select' },
        { name: 'n', type: 'number', min: 10, max: 1, step: 0 },
        { name: 'o', type: 'select', optionsSource: 'otra.cosa' },
        { name: 'd', type: 'date', default: 'ayer' },
        { name: 'i', type: 'image_list', max: 0, removeBackground: 'cloud' },
        { name: 'v', type: 'variants', defaultVariants: [] },
        { name: 'w', type: 'string', showWhen: { field: 'w', equals: 1, in: [1] } },
        { type: 'string' },
      ];
    });
    const errs = errorsOf(c);
    expect(errs['tabs[0].fields[1].name']).toMatch(/repetido/);
    expect(errs['tabs[0].fields[1]']).toMatch(/options.*optionsSource/);
    expect(errs['tabs[0].fields[2].min']).toMatch(/mayor que max/);
    expect(errs['tabs[0].fields[2].step']).toMatch(/> 0/);
    expect(errs['tabs[0].fields[3].optionsSource']).toMatch(/Origen inválido/);
    expect(errs['tabs[0].fields[4].default']).toMatch(/today/);
    expect(errs['tabs[0].fields[5].max']).toMatch(/≥ 1/);
    expect(errs['tabs[0].fields[5].removeBackground']).toMatch(/Válidos/);
    expect(errs['tabs[0].fields[6].defaultVariants']).toMatch(/vacía/);
    expect(errs['tabs[0].fields[7].showWhen']).toMatch(/solo uno/);
    expect(errs['tabs[0].fields[7].showWhen.field']).toMatch(/sí mismo/);
    expect(errs['tabs[0].fields[8].name']).toMatch(/obligatoria/);
  });

  it('tema: colores, fuentes y host de Google Fonts', () => {
    const c = mut((cfg) => {
      cfg.theme = {
        colors: { accent: 'red; background:url(x)', bg: '#fff', 'mal nombre': '#000' },
        text: { main: 12 },
        fonts: {
          sans: { family: 'Inter; }', src: 'https://evil.com/f.woff2' },
          display: { family: 'Gagalin', src: '/fonts/../x.woff2' },
          ok: { family: 'Plus Jakarta Sans', src: '/fonts/a.woff2' },
        },
        googleHref: 'https://evil.com/css',
        titleWeight: 'bold',
        dark: { colors: { bg: 'oklch(0.2 0.01 250)' } },
      };
    });
    const errs = errorsOf(c);
    expect(errs['theme.colors.accent']).toMatch(/Color inválido/);
    expect(errs['theme.colors.mal nombre']).toMatch(/Nombre de color/);
    expect(errs['theme.text.main']).toMatch(/color en texto/);
    expect(errs['theme.fonts.sans.family']).toMatch(/solo letras/);
    expect(errs['theme.fonts.sans.src']).toMatch(/no permitida/);
    expect(errs['theme.fonts.display.src']).toMatch(/\.\./);
    expect(errs['theme.googleHref']).toMatch(/fonts\.googleapis\.com/);
    expect(errs['theme.titleWeight']).toMatch(/negrita/);
    expect(errs['theme.colors.bg']).toBeUndefined();
    expect(errs['theme.dark.colors.bg']).toBeUndefined();
    expect(errs['theme.fonts.ok.family']).toBeUndefined();
  });

  it('imágenes y capacidades', () => {
    const c = mut((cfg) => {
      cfg.images = { optimizeImages: { maxSize: 10, webpQuality: 120, formats: ['gif', 'gif'], heroFormats: [] }, variants: ['-w 600'], removeBackground: 'nube' };
      cfg.capabilities = { storage: 'redis', itemEndpoint: 'products', temporalEndpoints: { list: '/l' } };
    });
    const errs = errorsOf(c);
    expect(errs['images.optimizeImages.maxSize']).toMatch(/≥ 100/);
    expect(errs['images.optimizeImages.webpQuality']).toMatch(/≤ 100/);
    expect(errs['images.optimizeImages.formats[0]']).toMatch(/Válidos/);
    expect(errs['images.optimizeImages.heroFormats']).toMatch(/vacía/);
    expect(errs['images.variants[0]']).toMatch(/Sufijo/);
    expect(errs['images.removeBackground']).toMatch(/Válidos/);
    expect(errs['capabilities.storage']).toMatch(/Válidos/);
    expect(errs['capabilities.itemEndpoint']).toMatch(/\{id\}/);
    expect(errs['capabilities.temporalEndpoints.extend']).toMatch(/obligatoria/);
  });

  it('temporal: solo en collection y via endpoint requiere capacidad', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].lifetime = 'temporal';
      cfg.tabs[0].temporal = { extend: { via: 'endpoint', options: [0] }, durationMonths: { default: 0 } };
      cfg.tabs.push({ slug: 's', title: 'S', type: 'single', lifetime: 'temporal' });
    });
    const errs = errorsOf(c);
    expect(errs['tabs[0].temporal.extend.via']).toMatch(/temporalEndpoints/);
    expect(errs['tabs[0].temporal.extend.options[0]']).toMatch(/≥ 1/);
    expect(errs['tabs[0].temporal.durationMonths.default']).toMatch(/≥ 1/);
    expect(errs['tabs[1].lifetime']).toMatch(/solo se admite/);
  });

  it('temporal: `extend.options: []` es válido (sin atajos)', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].lifetime = 'temporal';
      cfg.tabs[0].temporal = { extend: { options: [] } };
    });
    expect(errorsOf(c)['tabs[0].temporal.extend.options']).toBeUndefined();
  });

  it('tarjeta: badges sin label ni map y enums', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].card = { title: 'name', subtitleFormat: 'euro', badges: [{ field: 'stock' }], flags: { hidden: 3 } };
    });
    const errs = errorsOf(c);
    expect(errs['tabs[0].card.subtitleFormat']).toMatch(/Válidos/);
    expect(errs['tabs[0].card.badges[0]']).toMatch(/label.*map/);
    expect(errs['tabs[0].card.flags.hidden']).toMatch(/texto/);
  });
});

describe('validate: avisos (no invalidan)', () => {
  it('claves desconocidas con sugerencia', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].fiels = [];
      cfg.tabs[0].fields[0].requerido = true;
    });
    const r = validateConfig(c);
    expect(r.valid).toBe(true);
    const paths = r.warnings.map((w) => w.path);
    expect(paths).toContain('tabs[0].fiels');
    expect(r.warnings.find((w) => w.path === 'tabs[0].fiels')!.message).toMatch(/¿"fields"\?/);
    expect(paths).toContain('tabs[0].fields[0].requerido');
  });

  it('referencias a campos inexistentes', () => {
    const c = mut((cfg) => {
      cfg.tabs[0].card = { title: 'nombre' };
      cfg.tabs[0].fields[0].showWhen = { field: 'otro', equals: 1 };
    });
    const r = validateConfig(c);
    expect(r.valid).toBe(true);
    expect(r.warnings.map((w) => w.path)).toEqual(expect.arrayContaining(['tabs[0].card.title', 'tabs[0].fields[0].showWhen.field']));
  });

  it('formatIssue incluye severidad y ruta', () => {
    expect(formatIssue({ path: 'tabs[0].slug', message: 'x', severity: 'error' })).toBe('ERROR tabs[0].slug: x');
    expect(formatIssue({ path: '', message: 'x', severity: 'warning' })).toBe('AVISO (raíz): x');
  });
});

describe('validate: destinos de cascada y referencedBy', () => {
  const withCascade = (cascade: unknown, extraTabs: Record<string, unknown>[] = []) =>
    mut((cfg) => {
      cfg.tabs.push(...extraTabs, { slug: 'tree', title: 'T', type: 'category_tree', cascade });
    });
  const list = { slug: 'brands', title: 'B', type: 'object_list', rootKey: 'brands' };

  it('separator válido y destino object_list aceptados; rutas con puntos en field', () => {
    const c = withCascade([{ tab: 'products', field: 'a.b', separator: ', ' }, { tab: 'brands', field: 'name' }], [list]);
    expect(validateConfig(c).errors).toEqual([]);
  });

  it('separator inválido y claves desconocidas', () => {
    const errs = errorsOf(withCascade([{ tab: 'products', field: 'x', separator: '' }, { tab: 'products', field: 'x', separator: 3 }]));
    expect(errs['tabs[1].cascade[0].separator']).toMatch(/texto no vacío/);
    expect(errs['tabs[1].cascade[1].separator']).toMatch(/texto no vacío/);
  });

  it('destino single rechazado con la ruta de la clave', () => {
    const errs = errorsOf(withCascade([{ tab: 'one', field: 'x' }], [{ slug: 'one', title: 'O', type: 'single' }]));
    expect(errs['tabs[2].cascade[0].tab']).toMatch(/collection.*object_list/);
  });

  it('referencedBy acepta separator y destino object_list', () => {
    const c = mut((cfg) => {
      cfg.tabs.push({ slug: 'brands', title: 'B', type: 'object_list', rootKey: 'brands', referencedBy: [{ tab: 'products', field: 'brand', separator: '/' }] });
      cfg.tabs.push({ slug: 'x', title: 'X', type: 'object_list', rootKey: 'x', referencedBy: [{ tab: 'brands', field: 'name' }] });
    });
    expect(validateConfig(c).errors).toEqual([]);
  });
});

describe('validate: formatos de imagen (formats / heroFormats)', () => {
  const withFields = (fields: unknown[], images?: unknown) =>
    mut((c) => {
      c.tabs[0].fields = fields;
      if (images !== undefined) c.images = images;
    });
  const avifWarnings = (cfg: unknown) => validateConfig(cfg).warnings.filter((w) => /AVIF/.test(w.message));

  it('acepta listas válidas y rechaza vacías, repetidas y desconocidas', () => {
    expect(validateConfig(withFields([], { optimizeImages: { formats: ['avif'], heroFormats: ['avif', 'webp'] } })).errors).toEqual([]);
    const errs = errorsOf(withFields([{ name: 'i', type: 'image', optimizeImages: { formats: ['webp', 'webp'], heroFormats: 'webp' } }], { optimizeImages: { formats: [] } }));
    expect(errs['images.optimizeImages.formats']).toMatch(/vacía/);
    expect(errs['tabs[0].fields[0].optimizeImages.formats[1]']).toMatch(/repetido/);
    expect(errs['tabs[0].fields[0].optimizeImages.heroFormats']).toMatch(/lista/);
  });

  it('el default avanza sin avisos para campos comunes y para un hero con avifName', () => {
    const c = withFields([
      { name: 'a', type: 'image' },
      { name: 'b', type: 'image_list' },
      { name: 'h', type: 'image', preset: 'hero', avifName: 'hAvif' },
    ]);
    expect(avifWarnings(c)).toEqual([]);
  });

  it('avisa un hero sin avifName (default heroFormats) con mensaje claro', () => {
    const w = avifWarnings(withFields([{ name: 'h', type: 'image', preset: 'hero', optimizeImages: true }]));
    expect(w).toHaveLength(1);
    expect(w[0]!.path).toBe('tabs[0].fields[0].avifName');
    expect(w[0]!.message).toMatch(/avifName/);
  });

  it('formats global con ambos: avisa una vez por campo sin avifName (image e image_list)', () => {
    const c = withFields(
      [
        { name: 'a', type: 'image' },
        { name: 'b', type: 'image_list' },
        { name: 'c', type: 'image', avifName: 'cAvif' },
      ],
      { optimizeImages: { enabled: true, formats: ['webp', 'avif'] } },
    );
    expect(avifWarnings(c).map((w) => w.path)).toEqual(['tabs[0].fields[0].avifName', 'tabs[0].fields[1].optimizeImages']);
  });

  it('sin decir nada la optimización está apagada: no avisa por AVIF', () => {
    expect(avifWarnings(withFields([{ name: 'h', type: 'image', preset: 'hero' }]))).toEqual([]);
  });

  it('no avisa con solo avif, con optimización desactivada ni con override a ["webp"]', () => {
    const both = { optimizeImages: { formats: ['webp', 'avif'] } };
    expect(avifWarnings(withFields([{ name: 'a', type: 'image' }], { optimizeImages: { formats: ['avif'] } }))).toEqual([]);
    expect(avifWarnings(withFields([{ name: 'a', type: 'image', optimizeImages: false }], both))).toEqual([]);
    expect(avifWarnings(withFields([{ name: 'a', type: 'image' }], { optimizeImages: { enabled: false, formats: ['webp', 'avif'] } }))).toEqual([]);
    expect(avifWarnings(withFields([{ name: 'a', type: 'image', optimizeImages: { formats: ['webp'] } }], both))).toEqual([]);
  });

  it('un warning no invalida la config', () => {
    expect(validateConfig(withFields([{ name: 'h', type: 'image', preset: 'hero' }])).valid).toBe(true);
  });
});
