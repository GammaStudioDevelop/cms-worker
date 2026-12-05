import { enter, leave } from '../motion';
import { h } from '../dom';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

const CONTAINER_ID = 'cms-toast-container';

const STYLES: Record<ToastType, { border: string; badge: string; icon: string }> = {
  success: { border: 'border-cms-accent/40', badge: 'bg-cms-accent/20 text-cms-accent', icon: '✓' },
  warning: { border: 'border-amber-500/40', badge: 'bg-amber-500/20 text-amber-600', icon: '!' },
  error: { border: 'border-red-500/40', badge: 'bg-red-500/20 text-red-600', icon: '✕' },
  info: { border: 'border-cms-border', badge: 'bg-cms-tertiary text-cms-muted', icon: 'i' },
};

function getContainer(): HTMLElement {
  let c = document.getElementById(CONTAINER_ID);
  if (!c) {
    c = h('div', {
      id: CONTAINER_ID,
      role: 'status',
      'aria-live': 'polite',
      class: 'fixed bottom-4 right-4 z-50 flex flex-col gap-2 items-end pointer-events-none',
    });
    document.body.appendChild(c);
  }
  return c;
}

/** Muestra un aviso efímero. El mensaje es SIEMPRE texto plano. Devuelve una función para cerrarlo. */
export function showToast(message: string, type: ToastType = 'success', durationMs = 3500): () => void {
  const s = STYLES[type] ?? STYLES.info;
  const toast = h(
    'div',
    {
      class: `pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl text-xs font-medium shadow-2xl border bg-cms-surface text-cms-main ${s.border}`,
      dataset: { toastType: type },
    },
    h('span', { class: `w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold ${s.badge}`, 'aria-hidden': 'true' }, s.icon),
    h('span', { class: 'leading-snug' }, String(message)),
  );
  getContainer().appendChild(toast);
  // Entrada y salida con la Web Animations API; con reduced motion o sin `animate` aparece/desaparece sin movimiento.
  toast.classList.remove('translate-y-4', 'opacity-0', 'transition-all', 'duration-300');
  enter(toast, 'slideIn');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void leave(toast, 'slideIn');
  };
  if (durationMs > 0) setTimeout(close, durationMs);
  return close;
}
