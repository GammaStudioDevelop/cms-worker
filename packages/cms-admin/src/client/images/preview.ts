/** Vista previa antes/después del quitado de fondo. Devuelve qué versión usar (o cancelar). */
import { enter, leave } from '../motion';
import { h } from '../dom';
import type { BackgroundChoice } from './types';

const BTN = 'rounded-xl px-4 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-cms-accent cursor-pointer transition active:scale-95';

export function askBackgroundChoice(original: Blob, result: Blob): Promise<BackgroundChoice> {
  return new Promise<BackgroundChoice>((resolve) => {
    const urls: string[] = [];
    const preview = (blob: Blob, alt: string, label: string): HTMLElement => {
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = h('img', { alt, draggable: 'false', class: 'w-full h-full object-contain' });
      img.setAttribute('src', url);
      return h(
        'figure',
        { class: 'flex flex-1 flex-col gap-2 min-w-0' },
        h('div', { class: 'aspect-square w-full overflow-hidden rounded-xl border border-cms-border bg-cms-tertiary' }, img),
        h('figcaption', { class: 'text-xs font-medium text-cms-muted text-center' }, label),
      );
    };

    const btn = (action: BackgroundChoice, label: string, cls: string): HTMLButtonElement =>
      h('button', { type: 'button', dataset: { action }, class: `${BTN} ${cls}` }, label);
    const useResult = btn('result', 'Usar sin fondo', 'bg-cms-accent text-white hover:bg-cms-accent-dark');
    const useOriginal = btn('original', 'Usar original', 'border border-cms-border text-cms-main hover:bg-cms-tertiary');
    const cancel = btn('cancel', 'Cancelar', 'text-cms-muted hover:text-cms-main');

    const panel = h(
      'div',
      { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cms-bg-preview-title', tabindex: '-1', class: 'w-full max-w-2xl rounded-2xl border border-cms-border bg-cms-surface p-5 shadow-2xl flex flex-col gap-4' },
      h('h2', { id: 'cms-bg-preview-title', class: 'text-base font-bold text-cms-main' }, 'Fondo quitado'),
      h('div', { class: 'flex gap-3' }, preview(original, 'Foto original', 'Original'), preview(result, 'Foto sin fondo', 'Sin fondo')),
      h('div', { class: 'flex flex-wrap justify-end gap-2' }, cancel, useOriginal, useResult),
    );
    const overlay = h('div', { class: 'fixed inset-0 z-60 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4', dataset: { cmsDialog: 'background-preview' } }, panel);

    const finish = (choice: BackgroundChoice): void => {
      document.removeEventListener('keydown', onKey, true);
      void leave(overlay);
      urls.forEach((u) => URL.revokeObjectURL(u));
      resolve(choice);
    };
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish('cancel');
      }
    }
    for (const b of [useResult, useOriginal, cancel]) b.addEventListener('click', () => finish(b.dataset.action as BackgroundChoice));
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    enter(overlay, 'fade');
    enter(panel, 'pop');
    useResult.focus();
  });
}
