/**
 * Esqueletos de carga (clase estándar `animate-pulse` de Tailwind) para las vistas que esperan el primer `GET /data`.
 *
 * `ctx.pending` es una promesa que resuelve cuando terminó la carga inicial (también si falló) o `null` si los datos ya
 * estaban (SSR con `initial` o sesión de la página anterior): en ese caso no se muestra nada. Cada vista crea un
 * `createDataGate(ctx, host, skeleton)` y dibuja con `gate.open(render)`: sin datos pone el esqueleto y, al llegar, lo saca
 * con `fade` y recién entonces dibuja (el contenido real hace su entrada escalonada). Mientras `gate.ready` es false, la
 * vista no debe repintar (así no pisa el esqueleto). Si falla la carga se dibuja igual: queda el estado vacío existente.
 */
import { h } from './dom';
import { leave } from './motion';

const BLOCK = 'bg-cms-tertiary rounded-lg';

/** Tarjetas fantasma con la forma de `CmsCard` (imagen, dos líneas y pie). */
export function skeletonCards(count = 6): HTMLElement[] {
  return Array.from({ length: count }, () =>
    h(
      'article',
      { 'aria-hidden': 'true', dataset: { cmsSkeleton: 'card' }, class: 'animate-pulse flex flex-col rounded-2xl bg-cms-surface border border-cms-border overflow-hidden' },
      h('div', { class: 'h-48 w-full bg-cms-tertiary' }),
      h(
        'div',
        { class: 'p-4 flex flex-col gap-3' },
        h('div', { class: `h-3 w-3/4 ${BLOCK}` }),
        h('div', { class: `h-3 w-1/2 ${BLOCK}` }),
        h('div', { class: 'pt-3 border-t border-cms-border flex items-center justify-between gap-2' }, h('div', { class: `h-3 w-16 ${BLOCK}` }), h('div', { class: `h-6 w-20 ${BLOCK}` })),
      ),
    ),
  );
}

/** Filas fantasma para listas (`<li>`). */
export function skeletonRows(count = 4): HTMLElement[] {
  return Array.from({ length: count }, () =>
    h(
      'li',
      { 'aria-hidden': 'true', dataset: { cmsSkeleton: 'row' }, class: 'animate-pulse list-none flex items-center gap-3 p-3 rounded-2xl bg-cms-surface border border-cms-border' },
      h('div', { class: 'w-12 h-12 shrink-0 rounded-xl bg-cms-tertiary' }),
      h('div', { class: 'flex flex-1 flex-col gap-2 min-w-0' }, h('div', { class: `h-3 w-1/2 ${BLOCK}` }), h('div', { class: `h-3 w-1/3 ${BLOCK}` })),
    ),
  );
}

/** Bloque de formulario fantasma con 4 campos. */
export function skeletonForm(fields = 4): HTMLElement[] {
  return [
    h(
      'div',
      { 'aria-hidden': 'true', dataset: { cmsSkeleton: 'form' }, class: 'animate-pulse flex flex-col gap-4' },
      ...Array.from({ length: fields }, () =>
        h('div', { class: 'flex flex-col gap-2' }, h('div', { class: `h-3 w-24 ${BLOCK}` }), h('div', { class: 'h-9 w-full rounded-xl bg-cms-tertiary' })),
      ),
    ),
  ];
}

/** Filas fantasma del árbol de categorías. */
export function skeletonTree(count = 4): HTMLElement[] {
  return Array.from({ length: count }, () =>
    h('div', { 'aria-hidden': 'true', dataset: { cmsSkeleton: 'node' }, class: 'animate-pulse h-10 w-full rounded-xl bg-cms-tertiary border border-cms-border' }),
  );
}

export interface DataGate {
  /** false mientras se muestra el esqueleto: la vista no debe repintar. */
  readonly ready: boolean;
  /** Primer dibujo: de inmediato si hay datos; si no, esqueleto -> espera -> fade -> `first()`. */
  open(first: () => void): void;
}

export function createDataGate(
  ctx: { pending?: Promise<void> | null; signal: AbortSignal },
  host: HTMLElement,
  skeleton: () => HTMLElement[],
): DataGate {
  let ready = false;
  return {
    get ready() {
      return ready;
    },
    open(first) {
      const pending = ctx.pending;
      if (!pending) {
        ready = true;
        first();
        return;
      }
      const ghosts = skeleton();
      host.replaceChildren(...ghosts);
      void pending.then(async () => {
        if (ctx.signal.aborted) return;
        await Promise.all(ghosts.map((g) => leave(g, 'fade')));
        if (ctx.signal.aborted) return;
        ready = true;
        first();
      });
    },
  };
}
