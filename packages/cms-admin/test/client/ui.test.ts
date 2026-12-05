// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { cmsAlert, cmsConfirm, cmsPrompt } from '../../src/client/ui/confirm';
import { showToast } from '../../src/client/ui/toast';

const tick = () => new Promise((r) => setTimeout(r, 0));
const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]') as HTMLElement | null;
const btn = (action: string) => document.querySelector(`[data-action="${action}"]`) as HTMLButtonElement;
const key = (target: Element, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

beforeEach(() => {
  document.body.replaceChildren();
});

describe('modal', () => {
  it('alert: role alertdialog, cierra con Aceptar', async () => {
    const p = cmsAlert('Hola');
    await tick();
    expect(dialog()!.getAttribute('role')).toBe('alertdialog');
    expect(dialog()!.getAttribute('aria-modal')).toBe('true');
    btn('confirm').click();
    await p;
    expect(dialog()).toBeNull();
  });

  it('confirm: true con Aceptar, false con Cancelar y con Esc; Enter confirma', async () => {
    let p = cmsConfirm({ message: 'ok?' });
    await tick();
    expect(dialog()!.getAttribute('role')).toBe('dialog');
    btn('confirm').click();
    expect(await p).toBe(true);

    p = cmsConfirm({ message: 'ok?' });
    await tick();
    btn('cancel').click();
    expect(await p).toBe(false);

    p = cmsConfirm({ message: 'ok?' });
    await tick();
    key(dialog()!, 'Escape');
    expect(await p).toBe(false);

    p = cmsConfirm({ message: 'ok?' });
    await tick();
    key(dialog()!, 'Enter');
    expect(await p).toBe(true);
  });

  it('prompt: devuelve el texto, valor por defecto, null con Esc', async () => {
    let p = cmsPrompt({ title: 'Nombre', defaultValue: 'abc', placeholder: 'x' });
    await tick();
    const input = document.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('abc');
    expect(document.activeElement).toBe(input);
    input.value = 'nuevo';
    key(input, 'Enter');
    expect(await p).toBe('nuevo');

    p = cmsPrompt({});
    await tick();
    key(dialog()!, 'Escape');
    expect(await p).toBeNull();
  });

  it('foco: inicial en el botón, atrapado con Tab y devuelto al cerrar', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const p = cmsConfirm({ message: 'x' });
    await tick();
    expect(document.activeElement).toBe(btn('confirm'));
    // Tab desde el último vuelve al primero
    key(btn('confirm'), 'Tab');
    expect(document.activeElement).toBe(btn('cancel'));
    btn('cancel').focus();
    key(btn('cancel'), 'Tab');
    expect(document.activeElement).toBe(btn('cancel')); // Shift no: va al último
    btn('cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(btn('confirm'));
    btn('cancel').click();
    await p;
    expect(document.activeElement).toBe(opener);
  });

  it('destructivo: rojo, foco en Cancelar, alertdialog', async () => {
    const p = cmsConfirm({ message: 'borrar', destructive: true, confirmLabel: 'Eliminar' });
    await tick();
    expect(dialog()!.getAttribute('role')).toBe('alertdialog');
    expect(btn('confirm').className).toContain('bg-red-600');
    expect(btn('confirm').textContent).toBe('Eliminar');
    expect(document.activeElement).toBe(btn('cancel'));
    btn('cancel').click();
    await p;
  });

  it('cola: la segunda espera a que se cierre la primera', async () => {
    const p1 = cmsConfirm({ message: 'uno' });
    const p2 = cmsConfirm({ message: 'dos' });
    await tick();
    expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length).toBe(1);
    expect(dialog()!.textContent).toContain('uno');
    btn('confirm').click();
    expect(await p1).toBe(true);
    await tick();
    expect(dialog()!.textContent).toContain('dos');
    btn('cancel').click();
    expect(await p2).toBe(false);
  });

  it('textos con HTML se muestran como texto', async () => {
    const evil = '<script>window.__x=1</script><img src=x onerror="window.__x=1">';
    const p = cmsConfirm({ title: evil, message: evil, confirmLabel: '<b>si</b>' });
    await tick();
    expect(dialog()!.querySelector('script, img, b')).toBeNull();
    expect(dialog()!.textContent).toContain(evil);
    btn('confirm').click();
    await p;
  });
});

describe('toast', () => {
  it('muestra el mensaje como texto', () => {
    showToast('<img src=x onerror=1>', 'error', 0);
    const c = document.getElementById('cms-toast-container')!;
    expect(c.querySelector('img')).toBeNull();
    expect(c.textContent).toContain('<img src=x onerror=1>');
    expect(c.querySelector('[data-toast-type="error"]')).not.toBeNull();
  });
});
