/**
 * Modal única del panel: reemplaza alert/confirm/prompt del navegador (regla de lint).
 * Textos siempre como texto. Cola: si se abren dos a la vez, se muestran de a una.
 */
import { enter, leave } from '../motion';
import { h } from '../dom';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface PromptOptions {
  title?: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

type Kind = 'alert' | 'confirm' | 'prompt';

interface Request {
  kind: Kind;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive: boolean;
  defaultValue: string;
  placeholder: string;
  resolve: (value: boolean | string | null) => void;
}

const ROOT_ID = 'cms-dialog-root';
let queue: Promise<void> = Promise.resolve();
let seq = 0;

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getRoot(): HTMLElement {
  let r = document.getElementById(ROOT_ID);
  if (!r) {
    r = h('div', { id: ROOT_ID });
    document.body.appendChild(r);
  }
  return r;
}

function show(req: Request): Promise<void> {
  return new Promise<void>((done) => {
    const id = `cms-dialog-${++seq}`;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isAlertLike = req.kind === 'alert' || req.destructive;

    const input =
      req.kind === 'prompt'
        ? h('input', {
            type: 'text',
            value: req.defaultValue,
            placeholder: req.placeholder || null,
            'aria-labelledby': `${id}-title`,
            class:
              'mt-3 w-full rounded-xl border border-cms-border bg-cms-surface px-3 py-2 text-sm text-cms-main focus:outline-none focus:ring-2 focus:ring-cms-accent',
          })
        : null;
    if (input) input.value = req.defaultValue;

    const cancelBtn =
      req.kind === 'alert'
        ? null
        : h('button', {
            type: 'button',
            dataset: { action: 'cancel' },
            class:
              'rounded-xl border border-cms-border px-4 py-2 text-sm font-medium text-cms-main hover:bg-cms-tertiary transition active:scale-95 focus:outline-none focus:ring-2 focus:ring-cms-accent',
          }, req.cancelLabel);
    const okBtn = h('button', {
      type: 'button',
      dataset: { action: 'confirm' },
      class: `rounded-xl px-4 py-2 text-sm font-semibold text-white transition active:scale-95 focus:outline-none focus:ring-2 focus:ring-offset-2 ${
        req.destructive ? 'bg-red-600 hover:bg-red-700 focus:ring-red-600' : 'bg-cms-accent hover:bg-cms-accent-dark focus:ring-cms-accent'
      }`,
    }, req.confirmLabel);

    const panel = h(
      'div',
      {
        role: isAlertLike ? 'alertdialog' : 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': `${id}-title`,
        'aria-describedby': `${id}-msg`,
        tabindex: '-1',
        class: 'w-full max-w-sm rounded-2xl border border-cms-border bg-cms-surface p-5 shadow-2xl',
      },
      h('h2', { id: `${id}-title`, class: `text-base font-bold ${req.destructive ? 'text-red-600' : 'text-cms-main'}` }, req.title),
      req.message ? h('p', { id: `${id}-msg`, class: 'mt-2 whitespace-pre-line wrap-break-word text-sm text-cms-muted' }, req.message) : h('span', { id: `${id}-msg`, class: 'sr-only' }),
      input,
      h('div', { class: 'mt-5 flex justify-end gap-2' }, cancelBtn, okBtn),
    );
    const overlay = h('div', { class: 'fixed inset-0 z-60 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4', dataset: { cmsDialog: req.kind } }, panel);

    const finish = (value: boolean | string | null) => {
      overlay.removeEventListener('keydown', onKey);
      void leave(overlay);
      if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus();
      req.resolve(value);
      done();
    };
    const accept = () => finish(req.kind === 'prompt' ? (input?.value ?? '') : true);
    const cancel = () => finish(req.kind === 'prompt' ? null : req.kind === 'alert' ? true : false);

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter') {
        const t = e.target;
        if (t instanceof HTMLButtonElement) return; // el botón enfocado maneja Enter (click)
        e.preventDefault();
        accept();
      } else if (e.key === 'Tab') {
        const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !panel.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    okBtn.addEventListener('click', accept);
    cancelBtn?.addEventListener('click', cancel);
    overlay.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) cancel();
    });

    getRoot().appendChild(overlay);
    enter(overlay, 'fade');
    enter(panel, 'pop');
    // Foco inicial: campo (prompt), "Cancelar" si es destructivo (más seguro), si no el botón principal.
    const initial = input ?? (req.destructive && cancelBtn ? cancelBtn : okBtn);
    initial.focus();
    if (input) input.select();
  });
}

function enqueue<T>(req: Omit<Request, 'resolve'>): Promise<T> {
  return new Promise<T>((resolve) => {
    const full: Request = { ...req, resolve: resolve as Request['resolve'] };
    queue = queue.then(() => show(full));
  });
}

/** Aviso con botón "Aceptar". Resuelve cuando se cierra. */
export async function cmsAlert(message: string, opts: { title?: string; confirmLabel?: string } = {}): Promise<void> {
  await enqueue<boolean>({
    kind: 'alert',
    title: opts.title ?? 'Aviso',
    message: String(message),
    confirmLabel: opts.confirmLabel ?? 'Aceptar',
    cancelLabel: '',
    destructive: false,
    defaultValue: '',
    placeholder: '',
  });
}

/** Confirmación: true = aceptó, false = canceló (Esc, fondo o botón). */
export function cmsConfirm(opts: ConfirmOptions): Promise<boolean> {
  return enqueue<boolean>({
    kind: 'confirm',
    title: opts.title ?? 'Confirmar',
    message: String(opts.message),
    confirmLabel: opts.confirmLabel ?? 'Aceptar',
    cancelLabel: opts.cancelLabel ?? 'Cancelar',
    destructive: opts.destructive === true,
    defaultValue: '',
    placeholder: '',
  });
}

/** Pide un texto: string (puede ser vacío) o null si se cancela. */
export function cmsPrompt(opts: PromptOptions = {}): Promise<string | null> {
  return enqueue<string | null>({
    kind: 'prompt',
    title: opts.title ?? 'Ingresá un valor',
    message: opts.message ?? '',
    confirmLabel: opts.confirmLabel ?? 'Aceptar',
    cancelLabel: opts.cancelLabel ?? 'Cancelar',
    destructive: false,
    defaultValue: opts.defaultValue ?? '',
    placeholder: opts.placeholder ?? '',
  });
}
