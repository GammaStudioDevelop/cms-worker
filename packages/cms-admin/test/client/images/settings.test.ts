import { describe, expect, it } from 'vitest';
import { parseVariants, resolveImageSettings } from '../../../src/client/images/settings';
import { baseConfig } from './helpers';
import { normalizeConfig } from '../../../src/config';

const images = (over: Record<string, unknown> = {}) => (baseConfig(over) as { images: Parameters<typeof resolveImageSettings>[0] }).images;

describe('resolveImageSettings', () => {
  it('usa los defaults globales: 1600, WebP q80, sin AVIF fuera del hero', () => {
    const s = resolveImageSettings(images(), { type: 'image', avifName: 'a' } as never);
    expect(s).toMatchObject({ enabled: true, maxSize: 1600, webpQuality: 80, mainFormat: 'webp', avif: false, hero: false, removeBackground: false });
    expect(s.variants.map((v) => v.suffix)).toEqual(['-w600', '-w1200']);
  });

  it('hero: heroMaxSize, WebP + AVIF extra (con avifName) y sin versiones livianas', () => {
    const s = resolveImageSettings(images(), { preset: 'hero', avifName: 'heroAvif' } as never);
    expect(s).toMatchObject({ maxSize: 1920, mainFormat: 'webp', avif: true, hero: true, variants: [] });
    expect(s.avifQuality).toBe(55);
  });

  it('hero sin avifName: el AVIF extra no se genera', () => {
    expect(resolveImageSettings(images(), { preset: 'hero' } as never)).toMatchObject({ mainFormat: 'webp', avif: false });
  });

  const withFormats = (formats: string[], heroFormats: string[] = formats) =>
    images({ optimizeImages: { enabled: true, maxSize: 1600, heroMaxSize: 1920, webpQuality: 80, formats, heroFormats, avifQuality: 55 } });

  it('formats ["webp","avif"] aplica a cualquier campo con avifName; ["webp"] a ninguno', () => {
    const both = withFormats(['webp', 'avif']);
    expect(resolveImageSettings(both, { avifName: 'a' } as never)).toMatchObject({ mainFormat: 'webp', avif: true });
    expect(resolveImageSettings(both, {} as never)).toMatchObject({ mainFormat: 'webp', avif: false });
    expect(resolveImageSettings(withFormats(['webp']), { preset: 'hero', avifName: 'a' } as never).avif).toBe(false);
  });

  it('solo avif: AVIF es la principal y no hay extra; el orden de la lista no importa', () => {
    const only = withFormats(['avif']);
    expect(resolveImageSettings(only, { avifName: 'a' } as never)).toMatchObject({ mainFormat: 'avif', avif: false });
    expect(resolveImageSettings(withFormats(['avif', 'webp']), { avifName: 'a' } as never)).toMatchObject({ mainFormat: 'webp', avif: true });
  });

  it('hero usa heroFormats y el resto formats', () => {
    const cfg = withFormats(['avif'], ['webp']);
    expect(resolveImageSettings(cfg, { preset: 'hero' } as never).mainFormat).toBe('webp');
    expect(resolveImageSettings(cfg, {} as never).mainFormat).toBe('avif');
  });

  it('override del campo pisa los formatos globales', () => {
    const s = resolveImageSettings(images(), { avifName: 'a', optimizeImages: { formats: ['webp', 'avif'] } } as never);
    expect(s).toMatchObject({ mainFormat: 'webp', avif: true });
    expect(resolveImageSettings(images(), { optimizeImages: { formats: ['avif'] } } as never).mainFormat).toBe('avif');
  });

  it('override del campo: objeto parcial y booleano', () => {
    expect(resolveImageSettings(images(), { optimizeImages: { maxSize: 800, webpQuality: 60 } } as never)).toMatchObject({ maxSize: 800, webpQuality: 60, enabled: true });
    const off = resolveImageSettings(images(), { preset: 'hero', avifName: 'a', optimizeImages: false } as never);
    expect(off).toMatchObject({ enabled: false, avif: false, variants: [] });
  });

  it('removeBackground: el campo pisa al global y true es "server"', () => {
    expect(resolveImageSettings(images({ removeBackground: 'browser' }), {} as never).removeBackground).toBe('browser');
    expect(resolveImageSettings(images({ removeBackground: 'browser' }), { removeBackground: true } as never).removeBackground).toBe('server');
    expect(resolveImageSettings(images({ removeBackground: 'server' }), { removeBackground: false } as never).removeBackground).toBe(false);
  });

  it('parseVariants: ancho del sufijo y proporción 4:3; ignora sufijos sin ancho', () => {
    expect(parseVariants(['-w600', 'x', '-w1200'])).toEqual([
      { suffix: '-w600', width: 600, height: 450 },
      { suffix: '-w1200', width: 1200, height: 900 },
    ]);
  });
});

describe('defaults: optimizar y quitar fondo apagados si el JSON no dice nada', () => {
  const plain = () => normalizeConfig({ version: 2, site: { id: 'demo' }, tabs: [] }).config.images;

  it('sin config: no optimiza ni quita fondo', () => {
    expect(resolveImageSettings(plain(), { type: 'image' } as never)).toMatchObject({ enabled: false, removeBackground: false, variants: [] });
  });

  it('`optimizeImages: true` en el campo la prende con los ajustes globales', () => {
    expect(resolveImageSettings(plain(), { type: 'image', optimizeImages: true } as never)).toMatchObject({ enabled: true, maxSize: 1600, mainFormat: 'webp' });
  });

  it('`removeBackground: true` en el campo = quitar en el servidor', () => {
    expect(resolveImageSettings(plain(), { type: 'image', removeBackground: true } as never).removeBackground).toBe('server');
  });

  it('`images.optimizeImages: true` global la prende para todos; el campo puede apagarla', () => {
    const on = normalizeConfig({ version: 2, site: { id: 'demo' }, images: { optimizeImages: true }, tabs: [] }).config.images;
    expect(resolveImageSettings(on, { type: 'image' } as never).enabled).toBe(true);
    expect(resolveImageSettings(on, { type: 'image', optimizeImages: false } as never).enabled).toBe(false);
  });
});
