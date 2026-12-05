// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getView } from '../../src/client/api';
import { fillTemplate } from '../../src/client/views/objectList';
import '../../src/client/views/single';
import { parseConfig } from '../../src/index';
import { $, $$, answerDialog, click, fillField, loadFixture, setup, tick, typeInto, type Harness } from './helpers';

type P = Record<string, unknown>;
let h: Harness | null = null;
afterEach(() => {
  h?.cleanup();
  h = null;
  document.body.replaceChildren();
  localStorage.clear();
});
beforeEach(() => localStorage.clear());

const mount = (x: Harness) => getView(x.tab.type)!(x.ctx) as (() => void) | undefined;
const rows = () => $$('li[class*="rounded-2xl"]', $('[data-cms-list]'));
const rowTitles = () => rows().map((r) => $('[data-slot="title"]', r).textContent);

const eventos = (data: P = {}, slug = 'kitchenShifts'): Harness => {
  h = setup(loadFixture('eventos'), slug, { data });
  return h;
};

describe('object_list con ruta anidada', () => {
  const shifts = () => [
    { label: 'Mediodía', from: '12:00', to: '15:00' },
    { label: 'Noche', from: '20:00', to: '23:30' },
  ];

  it('dibuja filas con título y segunda línea desde `rootKey` con puntos', () => {
    const x = eventos({ kitchen: { shifts: shifts() } });
    mount(x);
    expect(rowTitles()).toEqual(['Mediodía', 'Noche']);
    expect($('[data-slot="secondary"]', rows()[0]!).textContent).toBe('12:00 a 15:00 hs');
    expect(x.setCount).toHaveBeenLastCalledWith(2);
  });

  it('lista vacía o sin la ruta: aviso y no crea nada en los datos', () => {
    const x = eventos({});
    mount(x);
    expect($('[data-cms-list]').textContent).toContain('Todavía no hay elementos');
    expect(x.store.doc.data).toEqual({});
  });

  it('alta al final (newEntryPosition: end), creando la ruta anidada; el doble "Aplicar" no duplica', () => {
    const x = eventos({});
    mount(x);
    click($('#cms-btn-add'));
    expect($('[data-slot="title"]', $('#cms-entry-editor')).textContent).toBe('Nuevo: turno');
    click($('[data-slot="apply"]')); // label/from/to obligatorios
    expect(x.store.get('kitchen.shifts')).toBeUndefined();
    fillField('label', 'Brunch');
    typeInto($('[data-field="from"] input') as HTMLInputElement, '09:00');
    typeInto($('[data-field="to"] input') as HTMLInputElement, '11:00');
    click($('[data-slot="apply"]'));
    click($('[data-slot="apply"]'));
    expect(x.store.get('kitchen.shifts')).toEqual([{ label: 'Brunch', from: '09:00', to: '11:00' }]);
    expect(rowTitles()).toEqual(['Brunch']);
    expect(x.store.refreshDirty()).toBe(true);
  });

  it('alta al inicio (newEntryPosition: start)', () => {
    const x = eventos({ reviews: { items: [{ name: 'Ana', rating: 5, date: '2026-01-01', quote: 'Genial' }] } }, 'reviews');
    mount(x);
    click($('#cms-btn-add'));
    fillField('name', 'Beto');
    typeInto($('[data-field="rating"] input') as HTMLInputElement, '4');
    click($('[data-field="date"] button[aria-haspopup="dialog"]'));
    click($('[data-date-today]'));
    fillField('quote', 'Muy bueno');
    click($('[data-slot="apply"]'));
    expect(rowTitles()).toEqual(['Beto', 'Ana']);
  });

  it('editar reemplaza el objeto en su lugar y conserva las claves que el formulario no toca', () => {
    const x = eventos({ kitchen: { shifts: [{ label: 'Mediodía', from: '12:00', to: '15:00', note: 'x' }] } });
    mount(x);
    click($('[data-action="edit"]', rows()[0]!));
    fillField('label', 'Almuerzo');
    click($('[data-slot="apply"]'));
    expect(x.store.get('kitchen.shifts')).toEqual([{ label: 'Almuerzo', from: '12:00', to: '15:00', note: 'x' }]);
  });

  it('borrar desde la fila pide confirmación', async () => {
    const x = eventos({ kitchen: { shifts: shifts() } });
    mount(x);
    click($('[data-action="delete"]', rows()[0]!));
    expect(await answerDialog(false)).toContain('Mediodía');
    expect(rowTitles()).toEqual(['Mediodía', 'Noche']);
    click($('[data-action="delete"]', rows()[0]!));
    await answerDialog(true);
    expect(rowTitles()).toEqual(['Noche']);
    expect(x.setCount).toHaveBeenLastCalledWith(1);
  });

  it('borrar desde el editor pide confirmación', async () => {
    const x = eventos({ kitchen: { shifts: shifts() } });
    mount(x);
    click($('[data-action="edit"]', rows()[1]!));
    click($('[data-slot="delete"]'));
    await answerDialog(true);
    await tick();
    expect(x.store.get('kitchen.shifts')).toEqual([shifts()[0]]);
  });

  it('borrar desde el editor encuentra la fila aunque los datos se hayan recargado', async () => {
    const x = eventos({ kitchen: { shifts: shifts() } });
    mount(x);
    click($('[data-action="edit"]', rows()[1]!));
    x.store.replaceDoc({ data: { kitchen: { shifts: shifts() } }, collections: {} }, 'remote');
    click($('[data-slot="delete"]'));
    await answerDialog(true);
    await tick();
    expect(x.store.get('kitchen.shifts')).toEqual([shifts()[0]]);
  });

  it('busca en todos los valores del objeto', () => {
    const x = eventos({ kitchen: { shifts: shifts() } });
    mount(x);
    typeInto($('#cms-search') as HTMLInputElement, '23:30');
    expect(rowTitles()).toEqual(['Noche']);
    typeInto($('#cms-search') as HTMLInputElement, 'nada');
    expect($('[data-cms-list]').textContent).toContain('No hay coincidencias para "nada"');
  });

  it('álbumes: foto, badge y textos con <script> como texto', () => {
    const evil = '<script>window.__pwn=1</script>';
    const x = eventos(
      { eventGallery: { albums: [{ title: evil, category: 'Bodas', date: 'Octubre 2026', images: ['/images/uno.webp', '/images/dos.webp'] }] } },
      'galleryAlbums',
    );
    mount(x);
    const row = rows()[0]!;
    expect($('[data-slot="title"]', row).textContent).toBe(evil);
    expect($('[data-slot="secondary"]', row).textContent).toBe('Octubre 2026');
    expect($('[data-slot="badge"]', row).textContent).toBe('Bodas');
    expect($('img', row).getAttribute('src')).toBe('/images/uno.webp');
    expect($('[data-cms-list]').querySelector('script')).toBeNull();
  });

  it('fillTemplate ignora plantillas sin valores', () => {
    expect(fillTemplate('{from} a {to} hs', { from: '1', to: '2' })).toBe('1 a 2 hs');
    expect(fillTemplate('{from} a {to} hs', {})).toBe('');
    expect(fillTemplate('{rating} ★ · {date}', { rating: 5 })).toBe('5 ★ ·');
  });
});

describe('single', () => {
  it('escribe cada cambio en `data` y marca el borrador (sin botón Aplicar)', () => {
    const x = eventos({ website: { name: 'Salón', address: 'Calle 1' } }, 'website');
    mount(x);
    expect(($('[data-field="name"] input') as HTMLInputElement).value).toBe('Salón');
    expect(x.store.refreshDirty()).toBe(false);
    typeInto($('[data-field="name"] input') as HTMLInputElement, 'Salón Nuevo');
    expect(x.store.get('website.name')).toBe('Salón Nuevo');
    expect(x.store.get('website.address')).toBe('Calle 1');
    expect(x.store.refreshDirty()).toBe(true);
  });

  it('no crea el objeto de `rootKey` hasta el primer cambio', () => {
    const x = eventos({}, 'website');
    mount(x);
    expect(x.store.doc.data).toEqual({});
    typeInto($('[data-field="name"] input') as HTMLInputElement, 'Salón');
    expect(x.store.doc.data).toEqual({ website: { name: 'Salón' } });
  });

  it('vuelve a armar el formulario cuando llegan los datos del servidor, pero no con cambios propios', () => {
    const x = eventos({}, 'website');
    mount(x);
    x.store.replaceDoc({ data: { website: { name: 'Del servidor' } }, collections: {} }, 'remote');
    const input = $('[data-field="name"] input') as HTMLInputElement;
    expect(input.value).toBe('Del servidor');
    typeInto(input, 'Editado');
    expect($('[data-field="name"] input')).toBe(input);
  });

  it('sin rootKey edita la raíz de `data`', () => {
    h = setup(loadFixture('suplementos'), 'taxonomies', { data: { filters: ['A'] } });
    mount(h);
    expect($$('[data-field]').length).toBeGreaterThan(0);
  });

  it('con secciones monta cada una en su bloque (formulario y lista)', () => {
    const config = parseConfig({
      version: 2,
      site: { id: 'sec' },
      tabs: [
        {
          slug: 'config',
          title: 'Config',
          type: 'single',
          sections: [
            { title: 'Textos', type: 'single', rootKey: 'texts', fields: [{ name: 'headline', label: 'Titular', type: 'string' }] },
            { title: 'Turnos', type: 'object_list', rootKey: 'shifts', itemLabel: 'turno', displayField: 'label', fields: [{ name: 'label', label: 'Nombre', type: 'string', required: true }] },
          ],
        },
      ],
    }).config;
    h = setup(config, 'config', { data: { texts: { headline: 'Hola' }, shifts: [{ label: 'Tarde' }] } });
    mount(h);
    const [a, b] = $$('[data-section-body]');
    expect(($('input', a!) as HTMLInputElement).value).toBe('Hola');
    expect($('[data-slot="title"]', b!).textContent).toBe('Tarde');
    click($('[data-action="add"]', b!));
    fillField('label', 'Noche');
    click($('[data-slot="apply"]'));
    expect(h.store.get('shifts')).toEqual([{ label: 'Noche' }, { label: 'Tarde' }]);
  });
});
