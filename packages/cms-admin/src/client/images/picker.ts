/**
 * Biblioteca de imágenes ya subidas (misma vista que el panel D1 anterior): buscador, filtro por ítem,
 * grilla, "Generar versiones" y "Listo". Todo se construye con h(): nombres y URLs son siempre texto.
 */
import { enter, leave } from '../motion';
import { h, safeUrl } from '../dom';
import { showToast } from '../ui/toast';
import { backfillVariants, countMissing } from './backfill';
import type { ImageDeps, ImageSettings, LibraryImage, VariantSpec } from '../images/types';
import type { ImagePick } from '../fields/types';

const MOUNT_ID = 'cms-image-picker-root';

export interface PickerDeps {
  listImages: () => Promise<LibraryImage[]>;
  resolveImageUrl: (url: string) => string;
  imagePrefixes: readonly string[];
  /** Valor a guardar para una foto de la biblioteca. */
  toStored: (img: LibraryImage) => string;
  backfill?: { variants: VariantSpec[]; settings: ImageSettings; deps: ImageDeps };
}

export interface PickerRequest {
  multiple: boolean;
  current: string[];
  targetLabel?: string;
  /** Id del ítem en edición: si viene, aparece el filtro "Solo de este ítem". */
  itemId?: string;
}

const ICON_BTN = 'p-2 rounded-xl bg-cms-tertiary hover:bg-cms-surface text-cms-muted hover:text-cms-main transition-colors border border-cms-border cursor-pointer';
const fmtSize = (n?: number): string => (!n ? '' : n > 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function svgIcon(paths: string[]): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('class', 'w-4 h-4');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function getMount(): HTMLElement {
  let el = document.getElementById(MOUNT_ID);
  if (!el) {
    el = h('div', { id: MOUNT_ID });
    document.body.appendChild(el);
  }
  return el;
}

export function openImagePicker(deps: PickerDeps, req: PickerRequest): Promise<ImagePick | ImagePick[] | null> {
  return new Promise((resolve) => {
    const picked: ImagePick[] = [];
    const assigned = new Set(req.current.map((u) => deps.resolveImageUrl(u)));
    let images: LibraryImage[] = [];
    let query = '';
    let onlyItem = false;
    let backfilling = false;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const title = h('h3', { id: 'cms-picker-title', class: 'text-sm font-cms-display font-cms-heading text-cms-main tracking-tight truncate' }, 'Biblioteca de imágenes');
    const subtitle = h(
      'p',
      { class: 'text-xs text-cms-muted truncate' },
      req.multiple ? 'Hacé clic en las fotos que quieras agregar.' : req.targetLabel ? `Elegí la imagen para "${req.targetLabel}".` : 'Elegí una imagen que ya esté subida.',
    );
    const backfillLabel = h('span', null, 'Generar versiones');
    const backfillBtn = h('button', { type: 'button', dataset: { action: 'backfill' }, class: 'hidden items-center gap-1.5 px-3 py-2 rounded-xl bg-cms-accent hover:bg-cms-accent-dark text-white text-xs font-bold transition-colors cursor-pointer', title: 'Generar las versiones livianas de las fotos que todavía no las tienen' }, backfillLabel);
    const refreshBtn = h('button', { type: 'button', dataset: { action: 'refresh' }, class: ICON_BTN, title: 'Recargar la biblioteca', 'aria-label': 'Recargar la biblioteca' }, svgIcon(['M21 12a9 9 0 1 1-3-6.7', 'M21 3v6h-6']));
    const closeBtn = h('button', { type: 'button', dataset: { action: 'close' }, class: ICON_BTN, title: 'Cerrar', 'aria-label': 'Cerrar' }, svgIcon(['M18 6 6 18', 'M6 6l12 12']));

    const search = h('input', { type: 'text', role: 'searchbox', inputmode: 'search', enterkeyhint: 'search', autocomplete: 'off', placeholder: 'Buscar por nombre de archivo...', 'aria-label': 'Buscar por nombre de archivo', dataset: { role: 'search' }, class: 'w-full bg-cms-surface border border-cms-border rounded-xl pl-4 pr-4 py-2 text-xs text-cms-main placeholder:text-cms-muted focus:outline-none focus:border-cms-accent' });
    const filterBtn = h('button', { type: 'button', dataset: { action: 'filter' }, class: `${req.itemId ? '' : 'hidden '}px-3 py-2 rounded-xl bg-cms-tertiary hover:bg-cms-surface text-cms-muted hover:text-cms-main text-xs font-semibold border border-cms-border transition-colors cursor-pointer truncate`, 'aria-pressed': 'false' }, 'Solo de este ítem');
    const count = h('span', { class: 'text-xs text-cms-muted font-medium shrink-0 px-2' }, '0 fotos');
    const grid = h('div', { class: 'flex-1 overflow-y-auto p-4 sm:p-6', dataset: { role: 'grid' } });
    const footerText = h('span', { class: 'text-xs text-cms-muted truncate' });
    const doneBtn = h('button', { type: 'button', dataset: { action: 'done' }, class: 'px-4 py-2 rounded-xl bg-cms-accent hover:bg-cms-accent-dark text-white text-xs font-bold shadow-md active:scale-95 transition-all cursor-pointer shrink-0' }, 'Listo');

    const panel = h(
      'div',
      { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cms-picker-title', tabindex: '-1', class: 'w-full max-w-4xl max-h-full bg-cms-surface border border-cms-border rounded-3xl shadow-2xl flex flex-col overflow-hidden' },
      h('div', { class: 'px-6 py-4 bg-cms-surface border-b border-cms-border flex items-center justify-between gap-3 shrink-0' }, h('div', { class: 'flex flex-col min-w-0' }, title, subtitle), h('div', { class: 'flex items-center gap-2 shrink-0' }, backfillBtn, refreshBtn, closeBtn)),
      h('div', { class: 'p-4 bg-cms-surface/50 border-b border-cms-border flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shrink-0' }, h('div', { class: 'flex-1' }, search), h('div', { class: 'flex items-center gap-2' }, filterBtn, count)),
      grid,
      h('div', { class: 'px-6 py-3.5 bg-cms-surface border-t border-cms-border flex items-center justify-between gap-3 shrink-0' }, footerText, doneBtn),
    );
    const overlay = h('div', { class: 'fixed inset-0 z-60 flex items-center justify-center p-4 sm:p-6 bg-black/70 backdrop-blur-sm', dataset: { cmsImagePicker: '' } }, panel);

    const finish = (value: ImagePick | ImagePick[] | null): void => {
      document.removeEventListener('keydown', onKey, true);
      void leave(overlay);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
      resolve(value);
    };
    const finishMulti = (): void => finish(picked.length ? picked : null);
    const closeAction = (): void => (req.multiple ? finishMulti() : finish(null));

    function onKey(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return;
      // Si hay otra modal encima (confirmación de versiones), que la cierre ella.
      if (document.querySelector('[data-cms-dialog]')) return;
      e.preventDefault();
      closeAction();
    }

    function footer(): void {
      const n = assigned.size;
      footerText.textContent = req.multiple ? `${n} ${n === 1 ? 'foto' : 'fotos'} en este campo` : 'Hacé clic en una imagen para usarla.';
    }

    function message(text: string, hint?: string): HTMLElement {
      return h('div', { class: 'p-12 text-center flex flex-col items-center justify-center gap-2 rounded-2xl bg-cms-tertiary/40 border border-cms-border text-cms-muted' }, h('h4', { class: 'text-xs font-semibold text-cms-main' }, text), hint ? h('p', { class: 'text-xs max-w-sm' }, hint) : null);
    }

    function card(img: LibraryImage, avif: LibraryImage | undefined): HTMLElement {
      const resolved = deps.resolveImageUrl(img.url);
      const isAssigned = assigned.has(resolved);
      const src = safeUrl(resolved, { kind: 'image', allowedPrefixes: deps.imagePrefixes });
      const fallback = h('div', { class: 'flex flex-col items-center justify-center p-3 text-center text-cms-muted gap-1' }, h('span', { class: 'text-xs font-medium' }, src ? 'Error de carga' : 'Imagen no disponible'));
      const thumb = h('div', { class: 'relative aspect-square w-full bg-cms-tertiary overflow-hidden flex items-center justify-center' });
      if (src) {
        const el = h('img', { alt: img.name, loading: 'lazy', decoding: 'async', class: 'w-full h-full object-cover group-hover:scale-105 transition-transform duration-300' });
        el.setAttribute('src', src);
        el.addEventListener('error', () => thumb.replaceChildren(fallback), { once: true });
        thumb.appendChild(el);
      } else thumb.appendChild(fallback);
      const label = isAssigned ? (req.multiple ? '✓ Agregada' : '✓ Actual') : req.multiple ? '+ Añadir' : 'Usar';
      thumb.appendChild(h('div', { class: 'absolute top-2 right-2' }, h('span', { class: `px-2 py-0.5 rounded-full text-xs font-bold shadow-sm backdrop-blur-md ${isAssigned ? 'bg-cms-accent text-white' : 'bg-black/60 text-white opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity'}` }, label)));

      const el = h(
        'button',
        { type: 'button', dataset: { image: img.name }, class: `group relative text-left rounded-2xl overflow-hidden border transition-all flex flex-col justify-between bg-cms-surface cursor-pointer ${isAssigned ? 'border-cms-accent ring-2 ring-cms-accent/30 shadow-md' : 'border-cms-border hover:border-cms-accent/60 hover:shadow-lg'}`, 'aria-pressed': String(isAssigned) },
        thumb,
        h(
          'div',
          { class: 'p-2.5 flex flex-col gap-1 border-t border-cms-border/70 bg-cms-surface/90 w-full' },
          h('span', { class: 'text-xs font-mono font-medium text-cms-main truncate', title: img.name }, img.name),
          h('div', { class: 'flex items-center justify-between text-xs text-cms-muted' }, h('span', { class: 'truncate' }, fmtSize(img.size) || 'Biblioteca'), h('span', { class: isAssigned ? 'text-cms-accent font-semibold' : 'text-cms-muted group-hover:text-cms-accent font-medium' }, isAssigned ? 'En uso' : 'Clic para usar')),
        ),
      );
      // Sin URL segura no se puede elegir (nunca se guarda un `javascript:` de la biblioteca).
      if (!src) el.setAttribute('disabled', '');
      el.addEventListener('click', () => {
        if (!src) return;
        const pick: ImagePick = avif ? { url: deps.toStored(img), avifUrl: deps.toStored(avif) } : deps.toStored(img);
        if (!req.multiple) return finish(pick);
        if (isAssigned) return void showToast(`"${img.name}" ya está en este campo`, 'info');
        picked.push(pick);
        assigned.add(resolved);
        footer();
        render();
      });
      return el;
    }

    function render(): void {
      const n = countMissing(images);
      if (!backfilling) {
        backfillBtn.classList.toggle('hidden', n === 0 || !deps.backfill);
        backfillBtn.classList.toggle('flex', n > 0 && Boolean(deps.backfill));
        backfillLabel.textContent = `Generar versiones (${n})`;
      }
      // El AVIF de una portada se elige junto con su WebP: no se lista aparte.
      const stems = new Map(images.filter((i) => /\.webp$/i.test(i.name)).map((i) => [i.name.replace(/\.webp$/i, '').toLowerCase(), i]));
      const avifOf = new Map<LibraryImage, LibraryImage>();
      const all = images.filter((i) => {
        if (!/\.avif$/i.test(i.name)) return true;
        const webp = stems.get(i.name.replace(/\.avif$/i, '').toLowerCase());
        if (webp) avifOf.set(webp, i);
        return !webp;
      });
      const q = query.toLowerCase().trim();
      const id = (req.itemId ?? '').toLowerCase();
      const shown = all.filter((i) => (!onlyItem || !id || i.name.toLowerCase().includes(id)) && (!q || i.name.toLowerCase().includes(q) || i.url.toLowerCase().includes(q)));
      count.textContent = `${shown.length} de ${all.length} fotos`;
      if (!shown.length) return grid.replaceChildren(message('No se encontraron imágenes', 'Probá con otra búsqueda o subí una imagen nueva.'));
      const g = h('div', { class: 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5' });
      for (const i of shown) g.appendChild(card(i, avifOf.get(i)));
      grid.replaceChildren(g);
    }

    async function load(): Promise<void> {
      grid.replaceChildren(message('Cargando la biblioteca de imágenes...'));
      try {
        images = await deps.listImages();
      } catch (err) {
        images = [];
        grid.replaceChildren(message('No se pudo cargar la biblioteca', err instanceof Error ? err.message : undefined));
        return;
      }
      render();
    }

    search.addEventListener('input', () => {
      query = search.value;
      render();
    });
    filterBtn.addEventListener('click', () => {
      onlyItem = !onlyItem;
      filterBtn.setAttribute('aria-pressed', String(onlyItem));
      filterBtn.classList.toggle('bg-cms-accent', onlyItem);
      filterBtn.classList.toggle('text-white', onlyItem);
      render();
    });
    refreshBtn.addEventListener('click', () => void load());
    closeBtn.addEventListener('click', closeAction);
    doneBtn.addEventListener('click', closeAction);
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) closeAction();
    });
    backfillBtn.addEventListener('click', () => {
      const bf = deps.backfill;
      if (!bf || backfilling) return;
      void (async () => {
        backfilling = true;
        backfillBtn.classList.add('opacity-70', 'pointer-events-none');
        try {
          const fresh = await deps.listImages();
          const res = await backfillVariants(fresh, bf.variants, bf.settings, bf.deps, (i, total) => (backfillLabel.textContent = `Generando ${i}/${total}...`));
          if (res === null) return;
        } catch (err) {
          showToast(`No se pudieron generar las versiones: ${err instanceof Error ? err.message : 'error desconocido'}`, 'error');
        } finally {
          backfilling = false;
          backfillBtn.classList.remove('opacity-70', 'pointer-events-none');
        }
        await load();
      })();
    });

    footer();
    document.addEventListener('keydown', onKey, true);
    getMount().appendChild(overlay);
    enter(overlay, 'fade');
    enter(panel, 'pop');
    search.focus();
    void load();
  });
}
