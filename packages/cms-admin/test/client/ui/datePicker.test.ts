// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFieldWidget } from '../../../src/client/fields';
import type { FieldInput } from '../../../src/client/fields';
import { createDatePicker, formatLongDate } from '../../../src/client/ui/datePicker';
import { todayISO } from '../../../src/client/format';

const f = (over: Partial<FieldInput> & { type: string }): FieldInput => ({ name: 'x', label: 'Campo', ...over }) as FieldInput;
const day = (iso: string) => document.querySelector<HTMLElement>(`[data-date-day="${iso}"]`)!;
const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

function mount(opts: Partial<Parameters<typeof createDatePicker>[0]> = {}) {
  const onChange = vi.fn();
  const p = createDatePicker({ id: 'dp', today: () => '2027-03-03', onChange, ...opts });
  document.body.appendChild(p.el);
  return { p, onChange };
}

beforeEach(() => document.body.replaceChildren());

describe('createDatePicker', () => {
  it('formatea la fecha larga en español', () => {
    expect(formatLongDate('2027-03-03')).toBe('miércoles 3 de marzo de 2027');
    expect(formatLongDate('basura')).toBe('');
  });

  it('abre, marca hoy y seleccionado, elige un día', () => {
    const { p, onChange } = mount({ value: '2027-03-10' });
    expect(p.button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(p.button.getAttribute('aria-expanded')).toBe('false');
    p.button.click();
    expect(p.isOpen()).toBe(true);
    expect(p.button.getAttribute('aria-expanded')).toBe('true');
    expect(day('2027-03-03').getAttribute('aria-current')).toBe('date');
    expect(day('2027-03-10').getAttribute('aria-pressed')).toBe('true');
    expect(day('2027-03-03').getAttribute('aria-label')).toContain('3 de marzo de 2027');
    day('2027-03-15').click();
    expect(p.isOpen()).toBe(false);
    expect(p.getValue()).toBe('2027-03-15');
    expect(onChange).toHaveBeenCalledWith('2027-03-15');
    expect(p.input.value).toBe('15/03/2027');
  });

  it('navega entre meses', () => {
    const { p } = mount({ value: '2027-03-31' });
    p.button.click();
    document.querySelector<HTMLElement>('[data-date-nav="1"]')!.click();
    expect(day('2027-04-30')).toBeTruthy();
    expect(document.querySelector('[data-date-day="2027-03-01"]')).toBeNull();
  });

  it('deshabilita días fuera de rango', () => {
    const { p, onChange } = mount({ value: '2027-03-10', min: '2027-03-05', max: '2027-03-20' });
    p.button.click();
    expect(day('2027-03-04').getAttribute('aria-disabled')).toBe('true');
    expect(day('2027-03-21').getAttribute('aria-disabled')).toBe('true');
    day('2027-03-04').click();
    expect(onChange).not.toHaveBeenCalled();
    expect(p.isOpen()).toBe(true);
    expect(day('2027-03-05').getAttribute('aria-disabled')).toBeNull();
  });

  it('limpia solo si no es obligatorio', () => {
    const a = mount({ value: '2027-03-10' });
    a.p.button.click();
    document.querySelector<HTMLElement>('[data-date-clear]')!.click();
    expect(a.p.getValue()).toBe('');
    expect(a.onChange).toHaveBeenCalledWith('');
    document.body.replaceChildren();
    const b = mount({ value: '2027-03-10', required: true });
    b.p.button.click();
    expect(document.querySelector('[data-date-clear]')).toBeNull();
  });

  it('Escape y clic afuera cierran; el teclado mueve el foco', () => {
    const { p } = mount({ value: '2027-03-10' });
    p.button.click();
    key(day('2027-03-10'), 'ArrowRight');
    expect(document.activeElement).toBe(day('2027-03-11'));
    key(day('2027-03-11'), 'ArrowDown');
    expect(document.activeElement).toBe(day('2027-03-18'));
    key(day('2027-03-18'), 'Escape');
    expect(p.isOpen()).toBe(false);
    p.button.click();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(p.isOpen()).toBe(false);
  });

  it('escribir con máscara, pegar formatos y validar', () => {
    const { p, onChange } = mount({ min: '2027-01-01' });
    const typeText = (v: string) => {
      p.input.value = v;
      p.input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    typeText('03022027');
    expect(p.input.value).toBe('03/02/2027');
    expect(p.getValue()).toBe('2027-02-03');
    expect(onChange).toHaveBeenCalledWith('2027-02-03');
    for (const pasted of ['3/2/2027', '03-02-2027', '2027-02-03']) {
      typeText('');
      typeText(pasted);
      expect(p.input.value).toBe('03/02/2027');
      expect(p.getValue()).toBe('2027-02-03');
    }
    typeText('3102');
    expect(p.input.value).toBe('31/02');
    typeText('31022027');
    expect(p.issue()).toBe('format');
    expect(p.input.getAttribute('aria-invalid')).toBe('true');
    expect(p.getValue()).toBe('2027-02-03');
    typeText('01012026');
    expect(p.issue()).toBe('range');
    expect(p.getValue()).toBe('2027-02-03');
    typeText('05022027');
    expect(p.issue()).toBeNull();
    expect(p.input.hasAttribute('aria-invalid')).toBe(false);
    expect(p.getValue()).toBe('2027-02-05');
    typeText('');
    p.input.dispatchEvent(new Event('blur'));
    expect(p.getValue()).toBe('');
  });

  it('Enter confirma lo escrito', () => {
    const { p } = mount();
    p.input.value = '1/2/2027';
    key(p.input, 'Enter');
    expect(p.getValue()).toBe('2027-02-01');
    expect(p.input.value).toBe('01/02/2027');
  });

  it('vista de meses y años: elegir mes, año y día', () => {
    const { p, onChange } = mount({ value: '2027-03-10', min: '2026-06-15', max: '2030-12-31' });
    p.button.click();
    document.querySelector<HTMLElement>('[data-date-view-month]')!.click();
    expect(document.querySelectorAll('[data-date-month]').length).toBe(12);
    document.querySelector<HTMLElement>('[data-date-month="7"]')!.click();
    expect(day('2027-07-10')).toBeTruthy();
    document.querySelector<HTMLElement>('[data-date-view-year]')!.click();
    expect(document.querySelectorAll('[data-date-year]').length).toBe(12);
    expect(document.querySelector('[data-date-year="2025"]')!.getAttribute('aria-disabled')).toBe('true');
    document.querySelector<HTMLElement>('[data-date-nav="1"]')!.click();
    expect(document.querySelector('[data-date-year="2029"]')).toBeTruthy();
    document.querySelector<HTMLElement>('[data-date-year="2029"]')!.click();
    expect(day('2029-07-10')).toBeTruthy();
    day('2029-07-20').click();
    expect(p.getValue()).toBe('2029-07-20');
    expect(onChange).toHaveBeenCalledWith('2029-07-20');
    expect(p.input.value).toBe('20/07/2029');
  });

  it('meses fuera de rango quedan deshabilitados', () => {
    const { p } = mount({ value: '2027-03-10', min: '2027-02-10' });
    p.button.click();
    document.querySelector<HTMLElement>('[data-date-view-month]')!.click();
    expect(document.querySelector('[data-date-month="1"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(document.querySelector('[data-date-month="2"]')!.getAttribute('aria-disabled')).toBeNull();
  });

  it('Escape cierra desde la vista de meses sin propagarse', () => {
    const { p } = mount({ value: '2027-03-10' });
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    p.button.click();
    document.querySelector<HTMLElement>('[data-date-view-month]')!.click();
    key(document.querySelector<HTMLElement>('[data-date-month="3"]')!, 'Escape');
    expect(p.isOpen()).toBe(false);
    expect(outer).not.toHaveBeenCalled();
  });

  it('readonly no abre', () => {
    const { p } = mount({ readonly: true });
    p.button.click();
    expect(p.isOpen()).toBe(false);
  });
});

describe('campo date con el selector', () => {
  it('conserva el valor original sin tocar y respeta minDays', () => {
    const iso = '2026-12-31T23:00:00.000Z';
    const w = createFieldWidget(f({ type: 'date', minDays: 7 }), iso, { timeZone: 'UTC' });
    document.body.appendChild(w.el);
    expect(w.getValue()).toBe(iso);
    expect(w.validate()).toBeNull();
    expect(w.el.querySelector<HTMLInputElement>('input')!.value).toBe('31/12/2026');
    const btn = w.el.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!;
    btn.click();
    const today = todayISO('UTC');
    const todayEl = document.querySelector<HTMLElement>(`[data-date-day="${today}"]`);
    // hoy está antes del mínimo (hoy + 7): deshabilitado
    if (todayEl) expect(todayEl.getAttribute('aria-disabled')).toBe('true');
  });

  it('limpiar un campo no obligatorio deja vacío y obligatorio valida', () => {
    const w = createFieldWidget(f({ type: 'date', required: true }), '');
    expect(w.validate()).toMatch(/obligatorio/);
    const o = createFieldWidget(f({ type: 'date' }), '2027-01-05');
    document.body.appendChild(o.el);
    o.el.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!.click();
    document.querySelector<HTMLElement>('[data-date-clear]')!.click();
    expect(o.getValue()).toBe('');
  });

  it('escribir una fecha inválida o fuera de mínimo marca error y no cambia el valor', () => {
    const w = createFieldWidget(f({ type: 'date', minDays: 7 }), '2099-01-05', { timeZone: 'UTC' });
    document.body.appendChild(w.el);
    const input = w.el.querySelector<HTMLInputElement>('input')!;
    const typeText = (v: string) => {
      input.value = v;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    typeText('31022099');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(w.validate()).toMatch(/fecha válida/);
    expect(w.getValue()).toBe('2099-01-05');
    typeText('01012000');
    expect(w.validate()).toMatch(/mínima/);
    expect(w.getValue()).toBe('2099-01-05');
    typeText('03022099');
    expect(w.validate()).toBeNull();
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(w.getValue()).toBe('2099-02-03');
  });

  it('foco va al input', () => {
    const w = createFieldWidget(f({ type: 'date' }), '');
    document.body.appendChild(w.el);
    w.focus();
    expect(document.activeElement?.getAttribute('inputmode')).toBe('numeric');
  });
});

describe('como el de Google: tocar el campo abre el calendario y marca lo que se escribe', () => {
  const type = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const typing = () => document.querySelector<HTMLElement>('[data-date-typing]')?.dataset.dateDay;

  it('al enfocar el campo se abre y el foco sigue en el texto', () => {
    const { p } = mount();
    p.input.focus();
    expect(p.isOpen()).toBe(true);
    expect(document.activeElement).toBe(p.input);
  });

  it('"15" marca el 15 del mes a la vista; "15/06" salta a junio; "15/06/2028" a junio de 2028', () => {
    const { p, onChange } = mount();
    p.input.focus();
    type(p.input, '15');
    expect(typing()).toBe('2027-03-15');
    type(p.input, '15/06');
    expect(typing()).toBe('2027-06-15');
    type(p.input, '15/06/202');
    expect(typing()).toBe('2027-06-15');
    expect(onChange).not.toHaveBeenCalled();
    type(p.input, '15/06/2028');
    expect(p.getValue()).toBe('2028-06-15');
    expect(p.isOpen()).toBe(false);
    expect(onChange).toHaveBeenCalledWith('2028-06-15');
  });

  it('un día que no existe en ese mes no se marca', () => {
    const { p } = mount();
    p.input.focus();
    type(p.input, '31/04');
    expect(typing()).toBeUndefined();
  });

  it('elegir un día con el mouse cierra y no se vuelve a abrir al devolver el foco', () => {
    const { p } = mount();
    p.input.focus();
    day('2027-03-20').click();
    expect(p.getValue()).toBe('2027-03-20');
    expect(p.isOpen()).toBe(false);
    expect(document.activeElement).toBe(p.input);
  });
});
