// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFieldGroup, createFieldWidget, resolveFieldType } from '../../../src/client/fields';
import type { FieldContext, FieldInput } from '../../../src/client/fields';

const f = (over: Partial<FieldInput> & { type: string }): FieldInput => ({ name: 'x', label: 'Campo', ...over }) as FieldInput;
const input = (el: HTMLElement) => el.querySelector('input,textarea') as HTMLInputElement;
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const pickDay = (el: HTMLElement, iso: string) => {
  el.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!.click();
  // El calendario flota en <body> (capa propia), no dentro del campo.
  document.querySelector<HTMLElement>(`[data-date-day="${iso}"]`)!.click();
};
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => document.body.replaceChildren());

describe('registro y alias', () => {
  it('resuelve alias a tipos canónicos', () => {
    expect(resolveFieldType('int')).toBe('number');
    expect(resolveFieldType('float')).toBe('number');
    expect(resolveFieldType('string_list')).toBe('tags');
    expect(resolveFieldType('talles')).toBe('variants');
    expect(resolveFieldType('select')).toBe('select');
  });

  it.each(['string', 'textarea', 'phone', 'number', 'int', 'integer', 'float', 'boolean', 'date', 'time', 'select', 'tags', 'string_list', 'color', 'image', 'image_list', 'variants', 'talles', 'desconocido'])(
    'crea el widget de %s con label asociado',
    (t) => {
      const w = createFieldWidget(f({ type: t, options: ['a'] }), undefined, {});
      document.body.appendChild(w.el);
      expect(w.el.textContent).toContain('Campo');
      const label = w.el.querySelector('label,span[id$="-label"]') as HTMLElement;
      expect(label).toBeTruthy();
      if (label.tagName === 'LABEL') expect(w.el.querySelector(`#${label.getAttribute('for')}`)).toBeTruthy();
      else expect(w.el.querySelector(`[aria-labelledby~="${label.id}"]`)).toBeTruthy();
      w.destroy();
    },
  );
});

describe('texto', () => {
  it('string/textarea devuelven texto y validan required', () => {
    const w = createFieldWidget(f({ type: 'string', required: true }), 'hola');
    expect(w.getValue()).toBe('hola');
    type(input(w.el), '  ');
    expect(w.validate()).toMatch(/obligatorio/);
    expect(w.el.querySelector('[role="alert"]')!.textContent).toMatch(/obligatorio/);
    expect(input(w.el).getAttribute('aria-invalid')).toBe('true');
    type(input(w.el), 'ok');
    expect(w.validate()).toBeNull();
    expect(input(w.el).getAttribute('aria-invalid')).toBeNull();
    const a = createFieldWidget(f({ type: 'textarea', rows: 5 }), 'a\nb');
    expect(a.el.querySelector('textarea')!.getAttribute('rows')).toBe('5');
    expect(a.getValue()).toBe('a\nb');
  });

  it('muestra texto con <script> como texto, sin crear nodos', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const w = createFieldWidget(f({ type: 'string', hint: evil, label: evil }), evil);
    document.body.appendChild(w.el);
    expect(w.el.querySelector('script,img')).toBeNull();
    expect(w.el.textContent).toContain('<script>');
    const t = createFieldWidget(f({ type: 'tags' }), [evil]);
    document.body.appendChild(t.el);
    expect(t.el.querySelector('script,img')).toBeNull();
    expect(t.getValue()).toEqual([evil]);
    const v = createFieldWidget(f({ type: 'variants' }), [{ name: evil, stock: true }]);
    expect(v.el.querySelector('script,img')).toBeNull();
  });

  it('phone: valor crudo + formattedName y syncTo', () => {
    const w = createFieldWidget(f({ type: 'phone', formattedName: 'whatsappFormatted', syncTo: ['a.b'] }), '2235060789');
    expect(w.getValue()).toBe('2235060789');
    expect(w.extra!()).toEqual({ whatsappFormatted: '+54 9 223 506-0789', 'a.b': '2235060789' });
    expect(input(w.el).type).toBe('tel');
  });

  it('suggestionsSource arma un datalist desde data', () => {
    const ctx: FieldContext = { getData: () => ({ brands: ['Nike', { name: 'Adidas' }] }) };
    const w = createFieldWidget(f({ type: 'string', suggestionsSource: 'data.brands' }), '', ctx);
    input(w.el).dispatchEvent(new Event('focus'));
    const opts = Array.from(w.el.querySelectorAll('datalist option')).map((o) => o.getAttribute('value'));
    expect(opts).toEqual(['Nike', 'Adidas']);
  });
});

describe('number (y alias)', () => {
  it('devuelve number; int redondea; vacío = 0', () => {
    const n = createFieldWidget(f({ type: 'float', step: 0.5, unit: 'kg' }), 1.5);
    expect(n.getValue()).toBe(1.5);
    type(input(n.el), '2.25');
    expect(n.getValue()).toBe(2.25);
    expect(n.el.textContent).toContain('kg');
    type(input(n.el), '');
    expect(n.getValue()).toBe(0);
    const i = createFieldWidget(f({ type: 'int' }), 3);
    type(input(i.el), '4.7');
    expect(i.getValue()).toBe(5);
    const up = i.el.querySelector<HTMLButtonElement>('[data-step="up"]')!;
    const down = i.el.querySelector<HTMLButtonElement>('[data-step="down"]')!;
    up.click();
    expect(i.getValue()).toBe(6);
    down.click();
    down.click();
    expect(i.getValue()).toBe(4);
    expect(typeof createFieldWidget(f({ type: 'integer' }), '7').getValue()).toBe('number');
  });

  it('flechas: respetan step, min/max y ↑/↓ del teclado; sin flechas nativas', () => {
    const w = createFieldWidget(f({ type: 'number', step: 5, min: 0, max: 12 }), 8);
    const el = input(w.el);
    expect(el.type).toBe('text');
    w.el.querySelector<HTMLButtonElement>('[data-step="up"]')!.click();
    expect(w.getValue()).toBe(12);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(w.getValue()).toBe(7);
    for (let k = 0; k < 3; k++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(w.getValue()).toBe(0);
    const d = createFieldWidget(f({ type: 'float' }), 1.1);
    d.el.querySelector<HTMLButtonElement>('[data-step="up"]')!.click();
    expect(d.getValue()).toBe(1.11);
  });

  it('min/max/required', () => {
    const w = createFieldWidget(f({ type: 'number', min: 1, max: 10, required: true }), 5);
    type(input(w.el), '0');
    expect(w.validate()).toMatch(/mínimo 1/);
    type(input(w.el), '11');
    expect(w.validate()).toMatch(/máximo 10/);
    type(input(w.el), '');
    expect(w.validate()).toMatch(/obligatorio/);
    type(input(w.el), '3');
    expect(w.validate()).toBeNull();
  });
});

describe('boolean', () => {
  it('alterna con click, role switch, labels y default', () => {
    const w = createFieldWidget(f({ type: 'boolean', labels: { on: 'Publicado', off: 'Borrador' } }), undefined);
    const b = w.el.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(w.getValue()).toBe(false);
    expect(b.getAttribute('aria-checked')).toBe('false');
    expect(b.textContent).toContain('Borrador');
    b.click();
    expect(w.getValue()).toBe(true);
    expect(b.textContent).toContain('Publicado');
    expect(createFieldWidget(f({ type: 'boolean', default: true }), undefined).getValue()).toBe(true);
  });
});

describe('date / time', () => {
  it('date: conserva el ISO original si no se toca y guarda YYYY-MM-DD si se cambia', () => {
    const iso = '2026-12-31T23:00:00.000Z';
    const w = createFieldWidget(f({ type: 'date' }), iso, { timeZone: 'UTC' });
    document.body.appendChild(w.el);
    expect(w.getValue()).toBe(iso);
    pickDay(w.el, '2026-12-15');
    expect(w.getValue()).toBe('2026-12-15');
  });

  it('date: default today y minDays', () => {
    const w = createFieldWidget(f({ type: 'date', default: 'today', minDays: 7 }), '');
    document.body.appendChild(w.el);
    expect(w.getValue()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const req = createFieldWidget(f({ type: 'date', required: true }), '');
    expect(req.validate()).toMatch(/obligatorio/);
  });

  it('time: HH:MM válido o vacío', () => {
    const w = createFieldWidget(f({ type: 'time', required: true }), '25:99x');
    expect(w.getValue()).toBe('');
    expect(w.validate()).toMatch(/obligatorio/);
    type(input(w.el), '09:30');
    expect(w.getValue()).toBe('09:30');
  });
});

describe('color', () => {
  it('hex en minúsculas y validación', () => {
    const w = createFieldWidget(f({ type: 'color' }), '#E31E24');
    expect(w.getValue()).toBe('#e31e24');
    const text = w.el.querySelector('input[type="text"]') as HTMLInputElement;
    type(text, 'rojo');
    expect(w.validate()).toMatch(/hexadecimal/);
    type(text, '#ABCDEF');
    expect(w.validate()).toBeNull();
    expect(w.getValue()).toBe('#abcdef');
    expect((w.el.querySelector('input[type="color"]') as HTMLInputElement).value).toBe('#abcdef');
  });
});

describe('variants / talles', () => {
  it('devuelve [{name, stock}], por defecto S/M/L o defaultVariants', () => {
    const w = createFieldWidget(f({ type: 'talles' }), undefined);
    expect(w.getValue()).toEqual([
      { name: 'S', stock: true },
      { name: 'M', stock: true },
      { name: 'L', stock: true },
    ]);
    expect(createFieldWidget(f({ type: 'variants', defaultVariants: ['38', '39'] }), []).getValue()).toEqual([
      { name: '38', stock: true },
      { name: '39', stock: true },
    ]);
  });

  it('alta, baja y stock', () => {
    const w = createFieldWidget(f({ type: 'variants' }), [{ name: 'S', stock: true }, { name: 'M', stock: false }]);
    const add = w.el.querySelector('input[type="text"]') as HTMLInputElement;
    add.value = 'xl';
    add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(w.getValue()).toEqual([
      { name: 'S', stock: true },
      { name: 'M', stock: false },
      { name: 'XL', stock: true },
    ]);
    (w.el.querySelector('button[aria-pressed]') as HTMLButtonElement).click();
    expect(w.getValue()[0]).toEqual({ name: 'S', stock: false });
    (w.el.querySelector('button[aria-label^="Eliminar S"]') as HTMLButtonElement).click();
    expect(w.getValue().map((t) => t.name)).toEqual(['M', 'XL']);
  });
});

describe('select', () => {
  const open = (w: { el: HTMLElement }) => (w.el.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement).click();
  const optionEls = () => Array.from(document.querySelectorAll('[role="option"]')) as HTMLElement[];

  it('elige una opción con teclado y mouse; value/label y aria', () => {
    const w = createFieldWidget(f({ type: 'select', options: ['Moto', { value: '60', label: 'Oferta alta' }] }), '60');
    document.body.appendChild(w.el);
    const btn = w.el.querySelector('button')!;
    expect(btn.textContent).toContain('Oferta alta');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    open(w);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(optionEls().map((o) => o.textContent)).toContain('Moto');
    optionEls()[1]!.click();
    expect(w.getValue()).toBe('60');
    open(w);
    optionEls()[0]!.click();
    expect(w.getValue()).toBe('Moto');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    // teclado
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    const panel = document.querySelector('[role="listbox"]')!.parentElement!;
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(w.getValue()).toBe('60');
    // Esc cierra
    open(w);
    document.querySelector('[role="listbox"]')!.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  });

  it('valor guardado que ya no está en la lista: se muestra; validateOptions lo rechaza', () => {
    const w = createFieldWidget(f({ type: 'select', options: ['A', 'B'], validateOptions: true }), 'Z');
    expect(w.el.querySelector('button')!.textContent).toContain('Z');
    expect(w.getValue()).toBe('Z');
    expect(w.validate()).toMatch(/ya no está en la lista/);
    w.setValue('A');
    expect(w.validate()).toBeNull();
    const lax = createFieldWidget(f({ type: 'select', options: ['A'] }), 'Z');
    expect(lax.validate()).toBeNull();
  });

  it('valor ausente: placeholder; required lo exige', () => {
    const w = createFieldWidget(f({ type: 'select', options: ['A'], required: true, placeholder: 'Elegí' }), undefined);
    expect(w.getValue()).toBe('');
    expect(w.el.querySelector('button')!.textContent).toBe('Elegí');
    expect(w.validate()).toMatch(/obligatorio/);
  });

  it('optionsSource desde data.<ruta>, con etiquetas {data.x}', () => {
    const data = { brands: ['Honda', 'Yamaha'], shop: { name: 'Motos' } };
    const w = createFieldWidget(f({ type: 'select', optionsSource: 'data.brands', options: [{ value: 'x', label: 'Tienda {data.shop.name}' }] }), '', { getData: () => data });
    document.body.appendChild(w.el);
    open(w);
    expect(optionEls().map((o) => o.textContent)).toEqual(['Tienda Motos', 'Honda', 'Yamaha']);
  });

  it('optionsSource desde otra colección (valores únicos, aplana arrays)', () => {
    const items = [{ models: ['A', 'B'] }, { models: ['B', 'C'] }, { models: 'D' }, {}];
    const w = createFieldWidget(f({ type: 'select', optionsSource: ['collection.products.models'] }), '', { getCollection: (s) => (s === 'products' ? items : []) });
    document.body.appendChild(w.el);
    open(w);
    expect(optionEls().map((o) => o.textContent)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('multiple: chips con aria-pressed, devuelve string[]', () => {
    const w = createFieldWidget(f({ type: 'select', multiple: true, options: ['Lun', 'Mar', 'Mié'] }), ['Mar']);
    const chips = Array.from(w.el.querySelectorAll('button')) as HTMLButtonElement[];
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    chips[0]!.click();
    expect(w.getValue()).toEqual(['Mar', 'Lun']);
    (w.el.querySelectorAll('button')[1] as HTMLButtonElement).click();
    expect(w.getValue()).toEqual(['Lun']);
  });

  it('búsqueda filtra opciones', () => {
    const options = Array.from({ length: 12 }, (_, i) => `Opción ${i + 1}`);
    const w = createFieldWidget(f({ type: 'select', options }), '');
    document.body.appendChild(w.el);
    open(w);
    const search = document.querySelector('input[type="text"]') as HTMLInputElement;
    type(search, 'opción 12');
    expect(optionEls().map((o) => o.textContent)).toEqual(['Opción 12']);
    type(search, 'zzz');
    expect(document.querySelector('[role="listbox"]')!.textContent).toBe('Sin resultados');
  });
});

describe('tags / string_list', () => {
  it('agrega con Enter sin repetir (sin distinguir mayúsculas) y quita', () => {
    const w = createFieldWidget(f({ type: 'string_list' }), ['a']);
    const add = w.el.querySelector('input[type="text"]') as HTMLInputElement;
    for (const v of ['b', 'B', 'a']) {
      add.value = v;
      add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }
    expect(w.getValue()).toEqual(['a', 'b']);
    (w.el.querySelector('button[aria-label="Quitar a"]') as HTMLButtonElement).click();
    expect(w.getValue()).toEqual(['b']);
  });

  it('opciones desde data y árbol tree:', () => {
    const tree = [{ name: 'Ropa', subcategories: [{ name: 'Remeras' }] }, { name: 'Calzado' }];
    const w = createFieldWidget(f({ type: 'tags', optionsSource: 'tree:categoryTree', required: true }), [], { getTree: () => tree });
    document.body.appendChild(w.el);
    expect(w.el.querySelector('input[type="text"]')).toBeNull(); // lista cerrada: solo del árbol
    expect(w.validate()).toMatch(/obligatorio/);
    (w.el.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement).click();
    let rows = Array.from(document.querySelectorAll('[role="option"]'));
    expect(rows.map((r) => r.firstElementChild!.textContent)).toEqual(['Ropa', 'Calzado']); // hijas plegadas
    (rows[0]!.querySelector('button') as HTMLButtonElement).click(); // despliega
    rows = Array.from(document.querySelectorAll('[role="option"]'));
    expect(rows.map((r) => r.firstElementChild!.textContent)).toEqual(['Ropa', 'Remeras', 'Calzado']);
    (rows[1]!.firstElementChild as HTMLElement).click();
    expect(w.getValue()).toEqual(['Remeras']);
    expect(w.validate()).toBeNull();
  });

  it('validateOptions rechaza etiquetas fuera de la lista', () => {
    const w = createFieldWidget(f({ type: 'tags', options: ['a'], validateOptions: true }), ['a', 'z']);
    expect(w.validate()).toMatch(/z/);
  });

  it('etiquetas personalizadas', () => {
    const w = createFieldWidget(f({ type: 'tags', options: ['a'], selectLabel: 'Elegí:', chipsLabel: 'Tus tags:', emptyLabel: 'Nada' }), []);
    expect(w.el.textContent).toContain('Elegí:');
    expect(w.el.textContent).toContain('Tus tags:');
    expect(w.el.textContent).toContain('Nada');
  });
});

describe('image / image_list', () => {
  const ctxBase = (over: Partial<FieldContext> = {}): FieldContext => ({ imagePrefixes: ['https://cdn.example.com/'], ...over });

  it('image: muestra vista previa con alt, elige, quita y guarda avifName', async () => {
    const onPickImage = vi.fn().mockResolvedValue({ url: 'https://cdn.example.com/a.webp', avifUrl: 'https://cdn.example.com/a.avif' });
    const w = createFieldWidget(f({ type: 'image', avifName: 'heroAvif', required: true }), '', ctxBase({ onPickImage }), { avifValue: '' });
    expect(w.validate()).toMatch(/obligatorio/);
    const pick = Array.from(w.el.querySelectorAll('button')).find((b) => /^Elegir im[aá]gen(es)?$/.test(b.textContent ?? ''))!;
    pick.click();
    await tick();
    expect(onPickImage).toHaveBeenCalledOnce();
    expect(w.getValue()).toBe('https://cdn.example.com/a.webp');
    expect(w.extra!()).toEqual({ heroAvif: 'https://cdn.example.com/a.avif' });
    const img = w.el.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('https://cdn.example.com/a.webp');
    expect(img.getAttribute('alt')).toMatch(/Vista previa/);
    expect(w.validate()).toBeNull();
    (Array.from(w.el.querySelectorAll('button')).find((b) => b.textContent === 'Quitar') as HTMLButtonElement).click();
    expect(w.getValue()).toBe('');
    expect(w.extra!()).toEqual({ heroAvif: '' });
  });

  it('image: rechaza URLs peligrosas en la vista previa y sube archivos con onUpload', async () => {
    const w = createFieldWidget(f({ type: 'image' }), 'javascript:alert(1)', ctxBase());
    expect(w.el.querySelector('img')).toBeNull();
    const onUpload = vi.fn().mockResolvedValue('/media/x.webp');
    const u = createFieldWidget(f({ type: 'image' }), '', ctxBase({ onUpload }));
    const file = new File(['x'], 'x.png', { type: 'image/png' });
    const fi = u.el.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(fi, 'files', { value: [file], configurable: true });
    fi.dispatchEvent(new Event('change'));
    await tick();
    expect(onUpload.mock.calls[0]![1]).toEqual([file]);
    expect(u.getValue()).toBe('/media/x.webp');
  });

  it('image_list: al arrastrar una foto sobre otra, la de destino muestra el borde de color', () => {
    const w = createFieldWidget(f({ type: 'image_list' }), ['/m/0.webp', '/m/1.webp', '/m/2.webp'], ctxBase());
    document.body.appendChild(w.el);
    const items = () => Array.from(w.el.querySelectorAll('li')) as HTMLElement[];
    items()[0]!.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(items()[0]!.classList.contains('opacity-50')).toBe(true);
    items()[2]!.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    expect(items()[2]!.classList.contains('ring-2')).toBe(true);
    expect(items()[0]!.classList.contains('ring-2')).toBe(false);
    items()[2]!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    expect(w.getValue()).toEqual(['/m/1.webp', '/m/2.webp', '/m/0.webp']);
    expect(items().some((li) => li.classList.contains('ring-2') || li.classList.contains('opacity-50'))).toBe(false);
  });

  it('image_list: agrega varias, ordena, quita y respeta max', async () => {
    const onPickImage = vi.fn().mockResolvedValue(['/m/1.webp', '/m/2.webp', '/m/3.webp']);
    const w = createFieldWidget(f({ type: 'image_list', max: 2 }), ['/m/0.webp'], ctxBase({ onPickImage }));
    document.body.appendChild(w.el);
    const pick = Array.from(w.el.querySelectorAll('button')).find((b) => /^Elegir im[aá]gen(es)?$/.test(b.textContent ?? ''))!;
    pick.click();
    await tick();
    expect(w.getValue()).toEqual(['/m/0.webp', '/m/1.webp']); // max 2
    expect((Array.from(w.el.querySelectorAll('button')).find((b) => /^Elegir im[aá]gen(es)?$/.test(b.textContent ?? '')) as HTMLButtonElement).disabled).toBe(true);
    (w.el.querySelector('button[aria-label="Mover foto 2 antes"]') as HTMLButtonElement).click();
    expect(w.getValue()).toEqual(['/m/1.webp', '/m/0.webp']);
    expect(w.el.textContent).toContain('★ Portada');
    (w.el.querySelector('button[aria-label="Quitar foto 1"]') as HTMLButtonElement).click();
    expect(w.getValue()).toEqual(['/m/0.webp']);
    expect(w.el.querySelector('img')!.getAttribute('alt')).toContain('foto 1');
  });

  const dropEvent = (type: string, dt: Partial<DataTransfer>): Event => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: dt });
    return e;
  };

  it('zona de subida: soltar archivos sube; el arrastre de miniaturas (text/plain) no', async () => {
    const onUpload = vi.fn().mockResolvedValue(['/m/new.webp']);
    const w = createFieldWidget(f({ type: 'image_list' }), ['/m/0.webp', '/m/1.webp'], ctxBase({ onUpload }));
    document.body.appendChild(w.el);
    const zone = w.el.querySelector('[role="button"]') as HTMLElement;
    expect(zone.textContent).toContain('Subí fotos o arrastralas acá');
    const file = new File(['x'], 'x.png', { type: 'image/png' });
    // reordenar: sin 'Files' no se sube
    const reorder = dropEvent('drop', { types: ['text/plain'], files: [] as unknown as FileList });
    zone.dispatchEvent(reorder);
    expect(reorder.defaultPrevented).toBe(false);
    expect(onUpload).not.toHaveBeenCalled();
    // archivos: se sube (solo imágenes)
    zone.dispatchEvent(dropEvent('drop', { types: ['Files'], files: [file, new File(['y'], 'y.txt', { type: 'text/plain' })] as unknown as FileList }));
    await tick();
    expect(onUpload).toHaveBeenCalledOnce();
    expect(onUpload.mock.calls[0]![1]).toEqual([file]);
    expect(w.getValue()).toEqual(['/m/0.webp', '/m/1.webp', '/m/new.webp']);
  });

  it('zona de subida: Enter abre el selector, busy marca aria-busy y se deshabilita al llegar al máximo', async () => {
    let release!: (v: string) => void;
    const onUpload = vi.fn().mockReturnValue(new Promise<string>((r) => (release = r)));
    const w = createFieldWidget(f({ type: 'image' }), '', ctxBase({ onUpload }));
    document.body.appendChild(w.el);
    const zone = w.el.querySelector('[role="button"]') as HTMLElement;
    expect(zone.textContent).toContain('Subí una foto o arrastrala acá');
    const click = vi.spyOn(w.el.querySelector('input[type="file"]') as HTMLInputElement, 'click');
    zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(click).toHaveBeenCalledOnce();
    zone.dispatchEvent(dropEvent('drop', { types: ['Files'], files: [new File(['x'], 'x.png', { type: 'image/png' })] as unknown as FileList }));
    expect(zone.getAttribute('aria-busy')).toBe('true');
    release('/m/x.webp');
    await tick();
    expect(zone.getAttribute('aria-busy')).toBe('false');
    expect(w.getValue()).toBe('/m/x.webp');
    // con foto: "Cambiar" y "Quitar", sin nombre de archivo técnico
    const labels = Array.from(w.el.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Cambiar', 'Quitar']));
    expect(w.el.textContent).not.toContain('x.webp');

    const full = createFieldWidget(f({ type: 'image_list', max: 1 }), ['/m/0.webp'], ctxBase({ onUpload }));
    expect((full.el.querySelector('[role="button"]') as HTMLElement).getAttribute('aria-disabled')).toBe('true');
    const ro = createFieldWidget(f({ type: 'image', readonly: true }), '', ctxBase({ onUpload }));
    expect((ro.el.querySelector('[role="button"]') as HTMLElement).getAttribute('aria-disabled')).toBe('true');
  });

  it('image_list con allowUrl: agrega URL https', () => {
    const w = createFieldWidget(f({ type: 'image_list', allowUrl: true }), [], ctxBase());
    const url = w.el.querySelector('input[type="url"]') as HTMLInputElement;
    url.value = 'https://otro.com/a.jpg';
    (Array.from(w.el.querySelectorAll('button')).find((b) => b.textContent === 'Usar enlace') as HTMLButtonElement).click();
    expect(w.getValue()).toEqual(['https://otro.com/a.jpg']);
  });

  it('errores del callback se avisan y no rompen', async () => {
    const onPickImage = vi.fn().mockRejectedValue(new Error('boom'));
    const w = createFieldWidget(f({ type: 'image_list' }), [], ctxBase({ onPickImage }));
    (Array.from(w.el.querySelectorAll('button')).find((b) => /^Elegir im[aá]gen(es)?$/.test(b.textContent ?? '')) as HTMLButtonElement).click();
    await tick();
    expect(w.getValue()).toEqual([]);
    expect(document.body.textContent).toContain('boom');
  });
});

describe('createFieldGroup + showWhen', () => {
  const fields: FieldInput[] = [
    f({ name: 'type', type: 'select', options: ['Moto', 'Repuesto'] }),
    f({ name: 'cond.estado', type: 'select', options: ['0 km', 'Usado'], required: true, showWhen: { field: 'type', in: ['Moto'] } }),
    f({ name: 'nota', type: 'string', showWhen: { field: 'type', notIn: ['Moto'] } }),
    f({ name: 'ext', type: 'string', showWhen: { field: 'type', equals: 'Repuesto' } }),
    f({ name: 'precio', type: 'number' }),
  ];
  const pick = (g: ReturnType<typeof createFieldGroup>, label: string) => {
    const b = g.el.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
    b.click();
    (Array.from(document.querySelectorAll('[role="option"]')).find((o) => o.textContent === label) as HTMLElement).click();
  };

  it('muestra/oculta según el valor, no valida ni guarda ocultos', () => {
    const g = createFieldGroup(fields, { type: 'Moto', precio: 5 });
    document.body.appendChild(g.el);
    const vis = () => Array.from(g.widgets).filter(([, w]) => w.isVisible()).map(([n]) => n);
    expect(vis()).toEqual(['type', 'cond.estado', 'precio']);
    expect(g.validate().map((e) => e.name)).toEqual(['cond.estado']);
    expect(g.getValues()).toEqual({ type: 'Moto', cond: { estado: '' }, precio: 5 });
    pick(g, 'Repuesto');
    expect(vis()).toEqual(['type', 'nota', 'ext', 'precio']);
    expect(g.widgets.get('cond.estado')!.el.hasAttribute('hidden')).toBe(true);
    expect(g.validate()).toEqual([]);
    const v = g.getValues();
    expect(v).toEqual({ type: 'Repuesto', nota: '', ext: '', precio: 5 });
    expect(g.getValues({ includeHidden: true })).toHaveProperty('cond.estado', '');
    g.destroy();
  });

  it('dependencia vacía (datos viejos): se muestra todo', () => {
    const g = createFieldGroup(fields, {});
    expect(Array.from(g.widgets.values()).every((w) => w.isVisible())).toBe(true);
  });

  it('rutas con puntos, fallbackName y notificación de cambios', () => {
    const g = createFieldGroup(
      [f({ name: 'owners.m.phone', type: 'phone', fallbackName: 'legacyPhone', formattedName: 'owners.m.fmt', syncTo: ['wa'] })],
      { legacyPhone: '1155550000' },
    );
    const seen: string[] = [];
    g.onChange((n) => seen.push(n));
    expect(g.getValues()).toEqual({ owners: { m: { phone: '1155550000', fmt: '+54 9 11 5555-0000' } }, wa: '1155550000' });
    type(input(g.el), '2235060789');
    expect(seen).toEqual(['owners.m.phone']);
    g.setValues({ owners: { m: { phone: '1' } } });
    expect(input(g.el).value).toBe('1');
  });
});
