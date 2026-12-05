/**
 * Widgets `image` e `image_list`: solo la parte de campo (vista previa, orden, quitar y una zona de subida
 * que dispara `ctx.onUpload` / `ctx.onPickImage`). Optimizar, subir y la biblioteca los pone el editor (7.8c).
 * La zona acepta clic, teclado y archivos soltados desde la compu (solo si el arrastre trae `Files`: el
 * arrastre de miniaturas para reordenar usa `text/plain` y no se confunde).
 */
import { enter } from '../motion';
import { h, safeUrl } from '../dom';
import { showToast } from '../ui/toast';
import { BOX_CLASS, BTN_GHOST_CLASS, INPUT_CLASS, assemble, createShell, markControl, requiredMessage, uid } from './common';
import type { FieldContext, FieldInput, FieldWidget, ImagePick } from './types';

interface Pick {
  url: string;
  avifUrl: string;
}

function toPicks(result: ImagePick | readonly ImagePick[] | null | undefined): Pick[] {
  if (result === null || result === undefined) return [];
  const list = Array.isArray(result) ? (result as readonly ImagePick[]) : [result as ImagePick];
  const out: Pick[] = [];
  for (const r of list) {
    const url = typeof r === 'string' ? r.trim() : String(r?.url ?? '').trim();
    if (url) out.push({ url, avifUrl: typeof r === 'object' && r?.avifUrl ? String(r.avifUrl) : '' });
  }
  return out;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** URL a mostrar en `<img>`: filtrada con `safeUrl` (mismo origen o `site.imagePrefix`); `https` libre si `allowUrl`. */
function displayUrl(field: FieldInput, ctx: FieldContext, url: string): string {
  const resolved = ctx.resolveImageUrl ? ctx.resolveImageUrl(url) : url;
  const safe = safeUrl(resolved, { kind: 'image', allowedPrefixes: ctx.imagePrefixes });
  if (safe) return safe;
  return field.allowUrl && /^https:\/\//i.test(resolved) ? safeUrl(resolved, { kind: 'image', allowedPrefixes: [resolved] }) : '';
}

function previewImg(field: FieldInput, ctx: FieldContext, url: string, alt: string, cls: string): HTMLElement {
  const src = displayUrl(field, ctx, url);
  const fallback = h('span', { class: 'text-xs text-cms-muted p-2 text-center' }, src ? 'Error al cargar' : 'Imagen no disponible');
  const box = h('div', { class: `flex items-center justify-center overflow-hidden bg-cms-tertiary ${cls}` });
  if (!src) {
    box.appendChild(fallback);
    return box;
  }
  const img = h('img', { alt, loading: 'lazy', decoding: 'async', draggable: 'false', class: 'w-full h-full object-cover' });
  img.setAttribute('src', src);
  img.addEventListener('error', () => box.replaceChildren(fallback), { once: true });
  box.appendChild(img);
  return box;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Ícono de trazo simple (24x24), construido sin HTML. */
function icon(path: string, cls: string): SVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('aria-hidden', 'true');
  const el = document.createElementNS(SVG_NS, 'path');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('d', path);
  svg.appendChild(el);
  return svg;
}
const ICON_UPLOAD = 'M3 16.5v1.5a2 2 0 002 2h14a2 2 0 002-2v-1.5M12 16V4m0 0l-4 4m4-4l4 4';
/** Fotos (marco con montaña y sol): botón de la biblioteca. */
const ICON_PHOTOS = 'M4 5h16a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1zm-1 11l5-5 4 4 3-3 6 6M15.5 9.5h.01';

const ZONE_BASE =
  'flex flex-col items-center justify-center gap-1 w-full px-4 rounded-xl border-2 border-dashed text-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent';
const ZONE_IDLE = 'border-cms-border bg-cms-surface/40 text-cms-muted hover:border-cms-accent/60 hover:bg-cms-accent/5 hover:text-cms-main cursor-pointer';
const ZONE_DRAG = 'border-cms-accent bg-cms-accent/10 text-cms-main cursor-copy';
const ZONE_BUSY = 'border-cms-border bg-cms-surface/40 text-cms-muted cursor-progress';
const ZONE_OFF = 'border-cms-border bg-cms-surface/20 text-cms-muted opacity-60 cursor-not-allowed';
const LINK_BTN =
  'inline-flex items-center rounded-md px-1.5 py-1 text-xs font-semibold text-cms-muted hover:text-cms-main hover:underline underline-offset-2 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline';
/** "Elegir imagen": mismo ancho que la zona de subida, debajo de ella. */
const LIBRARY_BTN =
  'w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-cms-accent hover:bg-cms-accent-dark text-white text-xs font-bold shadow-sm active:scale-95 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-cms-accent disabled:active:scale-100';
const DRAG_RING = ['ring-2', 'ring-cms-accent'];
/** Reordenar miniaturas: la que se arrastra queda tenue y la de destino con borde de color. */
const DRAG_SOURCE = ['opacity-50'];
const DROP_TARGET = ['ring-2', 'ring-cms-accent', 'ring-offset-2', 'ring-offset-cms-surface'];

const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files');

interface Actions {
  /** Zona de subida (clic, teclado o soltar archivos). */
  zone: HTMLElement;
  /** Biblioteca (y enlace opcional): acciones secundarias. */
  tools: HTMLElement;
  /** Abre el selector de archivos (o la biblioteca si no se puede subir). */
  change(): void;
  /** Acepta archivos soltados sobre `host`; el estado "arrastrando" se ve en la zona y en `host`. */
  attachDrop(host: HTMLElement): void;
  /** Recalcula habilitado/deshabilitado (p. ej. al llegar al máximo). */
  refresh(): void;
  setBusy(busy: boolean): void;
  /** Hay alguna forma de agregar fotos ahora mismo. */
  canAct(): boolean;
  destroy(): void;
}

/** Zona de subida + acciones secundarias (biblioteca y, si el campo lo permite, pegar un enlace). */
function createActions(
  field: FieldInput,
  ctx: FieldContext,
  multiple: boolean,
  getCurrent: () => string[],
  apply: (picks: Pick[]) => void,
  canAdd: () => boolean,
  opts: { compact: () => boolean },
): Actions {
  let busy = false;
  let dragging = false;
  let depth = 0;
  const hosts: HTMLElement[] = [];
  const uploadId = uid('cms-upload');
  const fileInput = h('input', { type: 'file', id: uploadId, accept: 'image/*', multiple: multiple || undefined, class: 'hidden', tabindex: '-1', 'aria-hidden': 'true' });
  const title = multiple ? 'Subí fotos o arrastralas acá' : 'Subí una foto o arrastrala acá';
  const zoneTitle = h('span', { class: 'text-xs font-semibold' }, title);
  const zoneHint = h('span', { class: 'text-xs text-cms-muted', 'aria-live': 'polite' });
  const zoneIcon = icon(ICON_UPLOAD, 'w-6 h-6');
  const zone = h('div', { role: 'button', tabindex: '0', 'aria-label': title }, zoneIcon, zoneTitle, zoneHint);
  const tools = h('div', { class: 'flex flex-col gap-2' });

  const uploadOk = (): boolean => Boolean(ctx.onUpload) && !field.readonly && canAdd();
  const pickOk = (): boolean => Boolean(ctx.onPickImage) && !field.readonly && canAdd();

  const run = async (job: () => Promise<ImagePick | readonly ImagePick[] | null | undefined>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      apply(toPicks(await job()));
    } catch (err) {
      showToast(`No se pudo agregar la foto: ${err instanceof Error ? err.message : 'error desconocido'}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const req = () => ({ multiple, current: getCurrent() });
  const upload = (files: File[]): void => {
    if (!files.length || !ctx.onUpload) return;
    void run(() => ctx.onUpload!(field, files, req()));
  };
  const openFiles = (): void => {
    if (!busy && uploadOk()) fileInput.click();
  };

  const libraryLabel = multiple ? 'Elegir imágenes' : 'Elegir imagen';
  const libraryBtn = h(
    'button',
    { type: 'button', class: LIBRARY_BTN, 'aria-label': `${libraryLabel} de las fotos ya subidas`, onclick: () => void run(() => ctx.onPickImage!(field, req())) },
    icon(ICON_PHOTOS, 'w-4 h-4 shrink-0'),
    h('span', null, libraryLabel),
  );
  tools.appendChild(libraryBtn);

  zone.addEventListener('click', openFiles);
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFiles();
    }
  });
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    upload(files);
  });
  tools.appendChild(fileInput);

  if (field.allowUrl) {
    const input = h('input', {
      type: 'url',
      placeholder: 'https://...',
      'aria-label': `Enlace de la imagen para ${field.label || field.name}`,
      class: `${INPUT_CLASS} flex-1 min-w-40`,
      disabled: field.readonly,
    });
    const add = (): void => {
      const url = input.value.trim();
      if (!url) return;
      if (!/^https:\/\//i.test(url) && !url.startsWith('/')) {
        showToast('El enlace de la imagen debe empezar con https://', 'warning');
        return;
      }
      if (!canAdd()) return;
      input.value = '';
      apply([{ url, avifUrl: '' }]);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    tools.appendChild(h('div', { class: 'flex flex-wrap items-center gap-2' }, input, h('button', { type: 'button', class: LINK_BTN, onclick: add }, 'Usar enlace')));
  }

  function setDragging(on: boolean): void {
    dragging = on;
    for (const host of hosts) DRAG_RING.forEach((c) => host.classList.toggle(c, on));
    refresh();
  }

  function attachDrop(host: HTMLElement): void {
    hosts.push(host);
    host.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      if (uploadOk() && !busy) setDragging(true);
    });
    host.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = uploadOk() && !busy ? 'copy' : 'none';
    });
    host.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0 && dragging) setDragging(false);
    });
    host.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return; // el reordenamiento de miniaturas no trae archivos
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (busy || !uploadOk()) return;
      const all = Array.from(e.dataTransfer?.files ?? []);
      const images = all.filter((f) => f.type.startsWith('image/'));
      if (!images.length) {
        showToast('Solo se pueden subir fotos (JPG, PNG o WebP).', 'warning');
        return;
      }
      upload(multiple ? images : images.slice(0, 1));
    });
  }

  function refresh(): void {
    const canUpload = uploadOk();
    const off = !canUpload && !busy;
    const state = busy ? ZONE_BUSY : off ? ZONE_OFF : dragging ? ZONE_DRAG : ZONE_IDLE;
    zone.className = `${ZONE_BASE} ${opts.compact() ? 'py-4' : 'py-7'} ${state}`;
    zone.setAttribute('aria-busy', String(busy));
    zone.setAttribute('aria-disabled', String(off));
    zone.tabIndex = off ? -1 : 0;
    zone.setAttribute('title', off ? zoneReason() : '');
    zoneTitle.textContent = dragging ? 'Soltá para subir' : title;
    zoneHint.textContent = busy ? 'Procesando...' : off ? zoneReason() : '';
    libraryBtn.disabled = busy || !pickOk();
    libraryBtn.title = !ctx.onPickImage ? 'La biblioteca no está disponible' : '';
    tools.setAttribute('aria-busy', String(busy));
  }

  function zoneReason(): string {
    if (field.readonly) return '';
    if (!ctx.onUpload) return 'La subida no está disponible';
    if (!canAdd()) return 'Llegaste al máximo de fotos';
    return '';
  }

  function setBusy(v: boolean): void {
    busy = v;
    refresh();
  }

  attachDrop(zone);
  refresh();
  return {
    zone,
    tools,
    change: () => {
      if (uploadOk()) openFiles();
      else if (pickOk()) void run(() => ctx.onPickImage!(field, req()));
    },
    attachDrop,
    refresh,
    setBusy,
    canAct: () => !busy && (uploadOk() || pickOk()),
    destroy: () => undefined,
  };
}

/** `image`: una foto; con `avifName` guarda además la versión AVIF en esa ruta (`extra()`). */
export function createImageWidget(field: FieldInput, value: unknown, ctx: FieldContext, opts: { avifValue?: string } = {}): FieldWidget<string> {
  const shell = createShell(field, { wide: true, labelFor: false });
  let url = str(value);
  let avif = field.avifName ? str(opts.avifValue) : '';

  const box = h('div', { role: 'group', 'aria-labelledby': shell.labelId, class: `${BOX_CLASS} p-4 transition-shadow` });
  markControl(shell, box);
  const preview = h('div', { class: 'flex flex-col gap-2.5' });

  const actions = createActions(
    field,
    ctx,
    false,
    () => (url ? [url] : []),
    (picks) => {
      const p = picks[0];
      if (!p) return;
      url = p.url;
      avif = field.avifName ? p.avifUrl : '';
      render();
      enter(preview.firstElementChild, 'pop');
      shell.emit();
    },
    () => true,
    { compact: () => false },
  );
  actions.attachDrop(box);

  function clear(): void {
    url = '';
    avif = '';
    render();
    shell.emit();
  }

  function render(): void {
    preview.replaceChildren();
    actions.zone.classList.toggle('hidden', Boolean(url));
    if (url) {
      const change = h('button', { type: 'button', class: BTN_GHOST_CLASS, disabled: field.readonly || !actions.canAct(), onclick: () => actions.change() }, 'Cambiar');
      const remove = h('button', { type: 'button', class: `${BTN_GHOST_CLASS} hover:text-red-600 hover:border-red-500/40`, disabled: field.readonly, onclick: () => clear() }, 'Quitar');
      preview.append(
        previewImg(field, ctx, url, `Vista previa: ${field.label || field.name}`, 'w-full h-48 rounded-xl border border-cms-border'),
        h('div', { class: 'flex flex-wrap items-center gap-2' }, change, remove),
      );
    }
    actions.refresh();
  }
  render();
  box.append(preview, actions.zone, actions.tools);
  shell.body.appendChild(box);

  return assemble(field, shell, {
    getValue: () => url,
    setValue: (v) => {
      url = str(v);
      render();
    },
    extra: field.avifName ? () => ({ [field.avifName!]: avif }) : undefined,
    validate: () => (field.required && !url ? requiredMessage(field) : null),
    focusEl: () => (url ? preview.querySelector('button') : actions.zone),
    destroy: () => actions.destroy(),
  });
}

/** `image_list`: galería ordenable (flechas o arrastrar); la primera es la portada. */
export function createImageListWidget(field: FieldInput, value: unknown, ctx: FieldContext): FieldWidget<string[]> {
  const shell = createShell(field, { wide: true, labelFor: false });
  let images = strList(value);
  const max = field.max;
  const full = (): boolean => max !== undefined && images.length >= max;

  const box = h('div', { role: 'group', 'aria-labelledby': shell.labelId, class: `${BOX_CLASS} p-3.5 transition-shadow` });
  markControl(shell, box);
  const grid = h('ul', { class: 'grid grid-cols-2 sm:grid-cols-4 gap-2.5' });
  const empty = h('p', { class: 'text-xs text-cms-muted text-center' });
  let dragFrom: number | null = null;
  // Miniaturas ya mostradas: solo las que llegan nuevas entran con `pop`.
  let seen = new Set(images);

  function move(from: number, to: number): void {
    if (to < 0 || to >= images.length || from === to) return;
    const [item] = images.splice(from, 1);
    images.splice(to, 0, item!);
    render();
    shell.emit();
  }

  const actions = createActions(
    field,
    ctx,
    true,
    () => [...images],
    (picks) => {
      let added = false;
      for (const p of picks) {
        if (full()) {
          showToast(`Máximo ${max} fotos.`, 'warning');
          break;
        }
        if (!images.includes(p.url)) {
          images.push(p.url);
          added = true;
        }
      }
      if (added) {
        render();
        shell.emit();
      }
    },
    () => !full(),
    { compact: () => images.length > 0 },
  );
  actions.attachDrop(box);

  const clearDragMarks = (): void => {
    for (const li of grid.children) (li as HTMLElement).classList.remove(...DROP_TARGET, ...DRAG_SOURCE);
  };

  const ctrl = 'w-7 h-7 inline-flex items-center justify-center rounded-full bg-black/70 text-white text-xs font-bold shadow cursor-pointer hover:bg-black/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-cms-accent disabled:opacity-30 disabled:cursor-not-allowed';
  function render(): void {
    grid.replaceChildren();
    grid.classList.toggle('hidden', images.length === 0);
    empty.textContent = images.length ? '' : (field.emptyLabel ?? '');
    empty.classList.toggle('hidden', images.length > 0 || !field.emptyLabel);
    images.forEach((imgUrl, i) => {
      const li = h(
        'li',
        {
          class: 'relative rounded-xl overflow-hidden border border-cms-border shadow-sm',
          draggable: field.readonly ? undefined : 'true',
          title: 'Arrastrá o usá las flechas para cambiar el orden (la primera es la portada)',
          ondragstart: (e: DragEvent) => {
            dragFrom = i;
            e.dataTransfer?.setData('text/plain', String(i));
            (e.currentTarget as HTMLElement).classList.add(...DRAG_SOURCE);
          },
          // Borde de color en la foto sobre la que va a caer (solo al reordenar, no al soltar archivos).
          ondragover: (e: Event) => {
            e.preventDefault();
            if (dragFrom !== null && dragFrom !== i) (e.currentTarget as HTMLElement).classList.add(...DROP_TARGET);
          },
          ondragleave: (e: DragEvent) => {
            const el = e.currentTarget as HTMLElement;
            if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove(...DROP_TARGET);
          },
          ondrop: (e: Event) => {
            if (dragFrom === null) return; // archivos soltados: los atiende la caja
            e.preventDefault();
            clearDragMarks();
            move(dragFrom, i);
            dragFrom = null;
          },
          ondragend: () => {
            dragFrom = null;
            clearDragMarks();
          },
        },
        previewImg(field, ctx, imgUrl, `${field.label || field.name}: foto ${i + 1}`, 'w-full h-28'),
        i === 0 ? h('span', { class: 'absolute top-1.5 left-1.5 text-xs font-semibold bg-cms-accent text-white px-2 py-0.5 rounded-full shadow pointer-events-none' }, '★ Portada') : null,
        field.readonly
          ? null
          : h(
              'div',
              { class: 'absolute bottom-1.5 right-1.5 flex items-center gap-1' },
              h('button', { type: 'button', class: ctrl, disabled: i === 0, 'aria-label': `Mover foto ${i + 1} antes`, onclick: () => move(i, i - 1) }, '←'),
              h('button', { type: 'button', class: ctrl, disabled: i === images.length - 1, 'aria-label': `Mover foto ${i + 1} después`, onclick: () => move(i, i + 1) }, '→'),
              h(
                'button',
                {
                  type: 'button',
                  class: `${ctrl} hover:bg-red-600`,
                  'aria-label': `Quitar foto ${i + 1}`,
                  onclick: () => {
                    images.splice(i, 1);
                    render();
                    shell.emit();
                  },
                },
                '✕',
              ),
            ),
      );
      grid.appendChild(li);
      if (!seen.has(imgUrl)) enter(li, 'pop');
    });
    seen = new Set(images);
    actions.refresh();
  }
  render();
  box.append(grid, empty, actions.zone, actions.tools);
  shell.body.appendChild(box);

  return assemble(field, shell, {
    getValue: () => [...images],
    setValue: (v) => {
      images = strList(v);
      seen = new Set(images);
      render();
    },
    validate() {
      if (!images.length) return field.required ? requiredMessage(field) : null;
      if (field.min !== undefined && images.length < field.min) return `«${field.label || field.name}»: al menos ${field.min} fotos.`;
      if (max !== undefined && images.length > max) return `«${field.label || field.name}»: máximo ${max} fotos.`;
      return null;
    },
    focusEl: () => actions.zone,
    destroy: () => actions.destroy(),
  });
}
