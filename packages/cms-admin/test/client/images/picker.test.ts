// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createImageServices } from '../../../src/client/images';
import { baseConfig, mockBackend } from './helpers';

const ready = async () => {
  for (let i = 0; i < 50 && !document.querySelector('[data-image]'); i++) await new Promise((r) => setTimeout(r, 5));
};
const evil = '"><script>window.__x=1</script>.webp';
const library = [
  { key: 'a.webp', name: evil, url: 'https://site.test/images/a.webp', size: 2048, missingVariants: true },
  { key: 'b.webp', name: 'hero.webp', url: 'https://site.test/images/hero.webp', size: 3 * 1024 * 1024 },
  { key: 'b.avif', name: 'hero.avif', url: 'https://site.test/images/hero.avif', size: 100 },
  { key: 'c.webp', name: 'trampa.webp', url: 'javascript:alert(1)' },
];
const cfg = () => {
  const c = baseConfig() as { site: Record<string, string> };
  c.site.imagePrefix = 'https://site.test/images/';
  return c as never;
};
const field = { type: 'image', name: 'img', label: 'Portada' } as never;

beforeEach(() => {
  document.body.replaceChildren();
});

describe('picker', () => {
  it('muestra nombres como texto: sin <script>, sin atributos on* y URLs peligrosas filtradas', async () => {
    mockBackend(library);
    const svc = createImageServices(cfg());
    const p = svc.onPickImage(field, { multiple: false, current: [] });
    await ready();
    const root = document.querySelector('[data-cms-image-picker]')!;
    expect(root.querySelector('script')).toBeNull();
    const names = [...root.querySelectorAll('[data-image]')].map((e) => (e as HTMLElement).dataset.image);
    expect(names).toContain(evil);
    expect(root.textContent).toContain(evil);
    for (const el of root.querySelectorAll('*')) for (const a of el.getAttributeNames()) expect(a.toLowerCase().startsWith('on')).toBe(false);
    expect(root.innerHTML).not.toMatch(/onerror/i);
    // javascript: no llega a un src
    expect([...root.querySelectorAll('img')].every((i) => !/javascript/i.test(i.getAttribute('src') ?? ''))).toBe(true);
    expect(root.textContent).toContain('Imagen no disponible');
    // el .avif con su .webp no se lista aparte
    expect(names).not.toContain('hero.avif');
    (root.querySelector('[data-action="close"]') as HTMLElement).click();
    expect(await p).toBeNull();
  });

  it('modo single: elegir devuelve {url, avifUrl} si hay AVIF hermano y cierra', async () => {
    mockBackend(library);
    const svc = createImageServices(cfg());
    const p = svc.onPickImage(field, { multiple: false, current: [] });
    await ready();
    (document.querySelector('[data-image="hero.webp"]') as HTMLElement).click();
    expect(await p).toEqual({ url: 'https://site.test/images/hero.webp', avifUrl: 'https://site.test/images/hero.avif' });
    expect(document.querySelector('[data-cms-image-picker]')).toBeNull();
  });

  it('modo multi: acumula y "Listo" devuelve lo agregado; las ya usadas no se repiten', async () => {
    mockBackend(library);
    const svc = createImageServices(cfg());
    const p = svc.onPickImage(field, { multiple: true, current: ['https://site.test/images/hero.webp'] });
    await ready();
    (document.querySelector('[data-image="hero.webp"]') as HTMLElement).click(); // ya usada: no se agrega
    (document.querySelector('[data-image="trampa.webp"]') as HTMLElement).click(); // URL insegura: deshabilitada
    [...document.querySelectorAll<HTMLElement>('[data-image]')].find((e) => e.dataset.image === evil)!.click();
    (document.querySelector('[data-action="done"]') as HTMLElement).click();
    expect(await p).toEqual(['https://site.test/images/a.webp']);
  });

  it('buscador filtra por nombre', async () => {
    mockBackend(library);
    const svc = createImageServices(cfg());
    void svc.onPickImage(field, { multiple: false, current: [] });
    await ready();
    const input = document.querySelector('[data-role="search"]') as HTMLInputElement;
    input.value = 'hero';
    input.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('[data-image]')).toHaveLength(1);
  });

  it('muestra "Generar versiones (n)" solo si faltan', async () => {
    mockBackend(library);
    const svc = createImageServices(cfg());
    void svc.onPickImage(field, { multiple: false, current: [] });
    await ready();
    const btn = document.querySelector('[data-action="backfill"]') as HTMLElement;
    expect(btn.classList.contains('hidden')).toBe(false);
    expect(btn.textContent).toBe('Generar versiones (1)');
  });
});
