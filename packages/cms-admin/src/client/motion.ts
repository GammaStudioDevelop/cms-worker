/**
 * Movimiento del panel con la Web Animations API (`element.animate`): sin dependencias ni CSS propio.
 *
 * - `reducedMotion()` lee `prefers-reduced-motion: reduce` en cada llamada (puede cambiar en caliente). Con "reducir
 *   movimiento" no se anima nada: `enter`/`stagger` no hacen nada y `exit` resuelve de inmediato.
 * - Si `element.animate` no existe (happy-dom, navegadores viejos) todo es un no-op: el panel funciona igual.
 * - Las entradas usan `fill: 'backwards'` (el estado final es el natural del elemento: nunca queda invisible ni corrido).
 *   Las salidas usan `fill: 'forwards'` solo porque el elemento se quita al terminar; si la animación falla, se resuelve igual.
 * - Presets: `fade`, `fadeUp` (sube 8px), `fadeDown` (baja 8px, desplegables), `pop` (escala 0.96 -> 1, modales y miniaturas),
 *   `slideIn` (desde la derecha, toasts), `slideUp` (desde abajo).
 * - Duraciones suaves (200-420 ms) y escalonado con tope (`STAGGER_STEP` ms por ítem, máximo `STAGGER_MAX` ítems con demora;
 *   el resto entra a la vez, sin demora).
 *
 * API: `enter(el, preset, opts?)`, `stagger(els, preset, opts?)`, `exit(el, preset?)` (Promise), `leave(el, preset?)` (exit + remove,
 * sincrónico si no se anima) y `pulse(el)`.
 * Pasá `signal` (abort de la vista) para cancelar animaciones en curso cuando el elemento se va.
 */

import { h } from './dom';

export type MotionPreset = 'fade' | 'fadeUp' | 'fadeDown' | 'pop' | 'slideIn' | 'slideUp';

export interface MotionOptions {
  /** Milisegundos (por defecto, el del preset). */
  duration?: number;
  /** Demora en ms antes de empezar. */
  delay?: number;
  easing?: string;
  /** Solo `stagger`/`revealWords`: ms entre ítems (por defecto `STAGGER_STEP`). */
  step?: number;
  /** Cancela la animación si se aborta (la vista se desmontó). */
  signal?: AbortSignal;
}

export const STAGGER_STEP = 45;
export const STAGGER_MAX = 12;
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';

interface PresetDef {
  from: Keyframe;
  to: Keyframe;
  duration: number;
}

const PRESETS: Record<MotionPreset, PresetDef> = {
  fade: { from: { opacity: 0 }, to: { opacity: 1 }, duration: 240 },
  fadeUp: { from: { opacity: 0, transform: 'translateY(8px)' }, to: { opacity: 1, transform: 'translateY(0)' }, duration: 380 },
  fadeDown: { from: { opacity: 0, transform: 'translateY(-8px)' }, to: { opacity: 1, transform: 'translateY(0)' }, duration: 260 },
  pop: { from: { opacity: 0, transform: 'scale(0.96)' }, to: { opacity: 1, transform: 'scale(1)' }, duration: 300 },
  slideIn: { from: { opacity: 0, transform: 'translateX(16px)' }, to: { opacity: 1, transform: 'translateX(0)' }, duration: 380 },
  slideUp: { from: { opacity: 0, transform: 'translateY(16px)' }, to: { opacity: 1, transform: 'translateY(0)' }, duration: 380 },
};

/** true si la persona pidió reducir el movimiento (se lee cada vez). */
export function reducedMotion(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

const canAnimate = (el: Element): boolean => typeof (el as Partial<HTMLElement>).animate === 'function' && !reducedMotion();

function run(el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions, signal?: AbortSignal): Animation | null {
  if (signal?.aborted) return null;
  try {
    const anim = el.animate(keyframes, options);
    // Cancelar rechaza `finished`: se absorbe para no dejar rechazos sin atender.
    anim.finished?.catch(() => {});
    if (signal) signal.addEventListener('abort', () => anim.cancel(), { once: true });
    return anim;
  } catch {
    return null;
  }
}

/** Anima la entrada de un elemento. No hace nada con reduced motion o sin `animate`. */
export function enter(el: Element | null | undefined, preset: MotionPreset, opts: MotionOptions = {}): void {
  if (!el || !canAnimate(el)) return;
  const def = PRESETS[preset];
  run(
    el,
    [def.from, def.to],
    { duration: opts.duration ?? def.duration, delay: opts.delay ?? 0, easing: opts.easing ?? EASE_OUT, fill: 'backwards' },
    opts.signal,
  );
}

/** Entrada escalonada: `STAGGER_STEP` ms por ítem, solo los primeros `STAGGER_MAX` llevan demora. */
export function stagger(els: Iterable<Element>, preset: MotionPreset, opts: MotionOptions = {}): void {
  let i = 0;
  for (const el of els) {
    enter(el, preset, { ...opts, delay: (opts.delay ?? 0) + Math.min(i, STAGGER_MAX) * (opts.step ?? STAGGER_STEP) });
    i++;
  }
}

/** Salida rápida; resuelve al terminar (o ya, si no se anima). El llamador quita el elemento después. */
export function exit(el: Element | null | undefined, preset: MotionPreset = 'fade', opts: MotionOptions = {}): Promise<void> {
  if (!el || !canAnimate(el)) return Promise.resolve();
  const def = PRESETS[preset];
  return new Promise<void>((resolve) => {
    const anim = run(
      el,
      [def.to, def.from],
      { duration: opts.duration ?? 200, easing: opts.easing ?? EASE_IN, fill: 'forwards' },
      opts.signal,
    );
    if (!anim) return resolve();
    anim.addEventListener('finish', () => resolve(), { once: true });
    anim.addEventListener('cancel', () => resolve(), { once: true });
  });
}

/**
 * Quita `el` del documento con una salida corta. Sin animación (reduced motion, sin `animate`) lo quita en el acto, de forma
 * sincrónica. Mientras sale ignora el puntero. Devuelve cuando ya no está.
 */
export function leave(el: HTMLElement, preset: MotionPreset = 'fade', opts: MotionOptions = {}): Promise<void> {
  if (!canAnimate(el)) {
    el.remove();
    return Promise.resolve();
  }
  el.classList.add('pointer-events-none');
  return exit(el, preset, opts).then(() => el.remove());
}

/**
 * Entrada palabra por palabra de un texto (`fadeUp` escalonado, 60 ms por palabra). El elemento conserva el texto completo
 * para lectores de pantalla (`aria-label`) y cada palabra va en un `<span aria-hidden>` con `inline-block`. Con reduced motion,
 * sin `animate`, sin texto o si el elemento tiene hijos (ícono, etc.) no toca nada: queda el texto plano.
 */
export function revealWords(el: HTMLElement | null | undefined, opts: MotionOptions = {}): void {
  if (!el || !canAnimate(el) || el.children.length > 0 || el.dataset.cmsWords) return;
  const text = (el.textContent ?? '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return;
  el.dataset.cmsWords = '1';
  el.setAttribute('aria-label', text);
  const spans = words.map((w) => h('span', { class: 'inline-block', 'aria-hidden': 'true' }, w));
  el.replaceChildren(...spans.flatMap((s, i) => (i < spans.length - 1 ? [s, document.createTextNode(' ')] : [s])));
  stagger(spans, 'fadeUp', { step: 60, ...opts });
}

/** Pulso sutil (escala 1 -> 1.04 -> 1), p. ej. el botón Guardar o un contador que cambió. */
export function pulse(el: Element | null | undefined, opts: MotionOptions = {}): void {
  if (!el || !canAnimate(el)) return;
  run(
    el,
    [{ transform: 'scale(1)' }, { transform: 'scale(1.04)', offset: 0.4 }, { transform: 'scale(1)' }],
    { duration: opts.duration ?? 420, easing: opts.easing ?? EASE_OUT },
    opts.signal,
  );
}
