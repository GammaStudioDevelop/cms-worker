/**
 * Utilidades de DOM seguras (diseño § 5). Regla del panel: nada de innerHTML/outerHTML/
 * insertAdjacentHTML con datos; todo se construye con createElement + textContent.
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

/** Escapa texto para usarlo en HTML o en valores de atributo (comillas simples y dobles incluidas). */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'`]/g, (ch) => ESCAPES[ch] ?? ch);
}

/** Alias explícito para valores de atributo. */
export const escapeAttr = escapeHtml;

export interface SafeUrlOptions {
  /** 'image' además permite data:image/(png|jpeg|gif|webp|avif) y blob:. Por defecto 'link'. */
  kind?: 'link' | 'image';
  /** Prefijos https adicionales permitidos (p. ej. `site.imagePrefix`). Se compara por origen + ruta. */
  allowedPrefixes?: readonly string[];
  /** Origen de referencia (por defecto `location.origin`). */
  origin?: string;
}

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i;

/**
 * Devuelve la URL si es segura o `''`. Acepta rutas relativas y URLs del mismo origen
 * (http/https), `https:` solo si es del mismo origen o empieza con un prefijo permitido.
 * Rechaza siempre `javascript:`, `vbscript:` y `data:` (salvo imágenes raster con kind 'image').
 */
export function safeUrl(value: unknown, options: SafeUrlOptions = {}): string {
  if (typeof value !== 'string') return '';
  // Los navegadores ignoran espacios y caracteres de control dentro del esquema ("java\tscript:").
  const raw = value.trim();
  // eslint-disable-next-line no-control-regex
  const compact = raw.replace(/[\u0000-\u0020\u007f-\u009f]/g, '');
  if (!compact) return '';
  const kind = options.kind ?? 'link';
  if (/^data:/i.test(compact)) return kind === 'image' && DATA_IMAGE.test(compact) ? compact : '';
  if (/^blob:/i.test(compact)) return kind === 'image' ? compact : '';
  const origin = options.origin ?? (typeof location !== 'undefined' ? location.origin : 'https://localhost');
  let parsed: URL;
  try {
    parsed = new URL(raw, origin);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
  if (parsed.origin === origin) return raw;
  if (parsed.protocol !== 'https:') return '';
  for (const prefix of options.allowedPrefixes ?? []) {
    if (matchesPrefix(parsed, prefix)) return raw;
  }
  return '';
}

/** Prefijo permitido: mismo origen exacto y la ruta empieza con la del prefijo (en el límite de un segmento). */
function matchesPrefix(url: URL, prefix: string): boolean {
  if (!prefix) return false;
  let allowed: URL;
  try {
    allowed = new URL(prefix);
  } catch {
    return false;
  }
  if (allowed.protocol !== 'https:' || url.origin !== allowed.origin) return false;
  const dir = allowed.pathname.endsWith('/') ? allowed.pathname : `${allowed.pathname}/`;
  return url.pathname === allowed.pathname || url.pathname.startsWith(dir);
}

export type Child = Node | string | number | null | undefined | false | readonly Child[];
type Attrs = Record<string, unknown> | null | undefined;

const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'poster']);

/**
 * Constructor de elementos seguro: `h('button', { class: 'x', onclick: fn, dataset: { id } }, 'Texto')`.
 * - hijos string/number como nodos de texto (nunca HTML);
 * - `on*` solo acepta funciones (addEventListener); atributos `on*` con string se descartan;
 * - `href/src/...` pasan por `safeUrl` (`kind: 'image'` para src);
 * - `class`/`className`, `dataset`, `style` (objeto), `true` = atributo booleano, `false/null/undefined` = omitido.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Attrs,
  ...children: Child[]
): HTMLElementTagNameMap[K];
export function h(tag: string, attrs?: Attrs, ...children: Child[]): HTMLElement;
export function h(tag: string, attrs?: Attrs, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (name === 'class' || name === 'className') {
        el.className = String(value);
      } else if (name === 'dataset' && typeof value === 'object') {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (v !== null && v !== undefined) el.dataset[k] = String(v);
        }
      } else if (name === 'style' && typeof value === 'object') {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (v !== null && v !== undefined) el.style.setProperty(k, String(v));
        }
      } else if (/^on/i.test(name)) {
        if (typeof value === 'function') {
          el.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
        }
      } else if (URL_ATTRS.has(name.toLowerCase())) {
        const safe = safeUrl(value, { kind: name.toLowerCase() === 'src' || name === 'poster' ? 'image' : 'link' });
        if (safe) el.setAttribute(name, safe);
      } else if (value === true) {
        el.setAttribute(name, '');
      } else {
        el.setAttribute(name, String(value));
      }
    }
  }
  append(el, children);
  return el;
}

/** Agrega hijos como texto/nodos (aplana arrays, ignora null/false). */
export function append(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else if (typeof child === 'string' || typeof child === 'number') parent.appendChild(document.createTextNode(String(child)));
    else parent.appendChild(child as Node);
  }
}

/** Asigna texto plano (reemplaza el contenido). */
export function setText(el: Element, text: unknown): void {
  el.textContent = text === null || text === undefined ? '' : String(text);
}

/** Vacía un elemento sin usar innerHTML. */
export function clearChildren(el: Element): void {
  el.replaceChildren();
}

/** Reemplaza el contenido por los hijos dados. */
export function replaceChildren(el: Element, ...children: Child[]): void {
  el.replaceChildren();
  append(el, children);
}

/** Atributo seguro: URLs filtradas, `on*` prohibido. Devuelve true si se aplicó. */
export function setAttr(el: Element, name: string, value: unknown): boolean {
  if (/^on/i.test(name) || value === null || value === undefined || value === false) return false;
  if (URL_ATTRS.has(name.toLowerCase())) {
    const safe = safeUrl(value, { kind: name.toLowerCase() === 'src' ? 'image' : 'link' });
    if (!safe) return false;
    el.setAttribute(name, safe);
    return true;
  }
  el.setAttribute(name, value === true ? '' : String(value));
  return true;
}

/** Clona un `<template id>` estático y devuelve el primer elemento. Rellenar con `slot()`. */
export function cloneTemplate(id: string): HTMLElement {
  const tpl = document.getElementById(id);
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error(`Template #${id} no encontrado`);
  const first = (tpl.content.cloneNode(true) as DocumentFragment).firstElementChild;
  if (!(first instanceof HTMLElement)) throw new Error(`Template #${id} vacío`);
  return first;
}

/** Busca `[data-slot="name"]` dentro de `root`. */
export function slot<T extends HTMLElement = HTMLElement>(root: ParentNode, name: string): T | null {
  return root.querySelector<T>(`[data-slot="${name.replace(/["\\]/g, '')}"]`);
}

/** Maneja imágenes rotas sin `onerror` inline. */
export function onImageError(img: HTMLImageElement, handler: () => void): void {
  img.addEventListener('error', handler, { once: true });
}

/** Cambia el ícono de un botón por un spinner (`[data-cms-spinner]` + `[data-cms-icon]`) mientras trabaja. */
export function setBusyIcon(button: Element | null | undefined, busy: boolean): void {
  button?.querySelector('[data-cms-spinner]')?.classList.toggle('hidden', !busy);
  button?.querySelector('[data-cms-icon]')?.classList.toggle('hidden', busy);
}
