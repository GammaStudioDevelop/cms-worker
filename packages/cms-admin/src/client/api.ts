/**
 * API pública del shell para vistas y extensiones (reemplaza `window.__GAMMA_CMS__` del panel D1 actual).
 *
 * - `registerView(type, mount)`: cada tipo de pestaña (collection, single, ...) engancha su vista acá.
 *   Un módulo en `src/client/views/*.ts` se registra solo al importarse (boot.ts los carga todos).
 * - El shell no sabe nada de los datos de cada vista: les entrega el store, la sincronización,
 *   el tracker de trabajo, los nodos del toolbar y una señal de desmontaje.
 * Sin efectos al importar: sirve también en el servidor (CmsPage usa `titleParts`).
 */
import { cloneTemplate, slot } from './dom';
import { hasIcon } from '../icons';
import type { CmsConfig, TabConfig, TabType } from '../config/types.ts';
import type { FieldContext } from './fields/types';
import type { CmsSync } from './sync';
import type { CmsStore } from './store';
import type { WorkTracker } from './session';

/** Nodos del toolbar de la página (null si la pestaña no los muestra). */
export interface CmsToolbarRefs {
  title: HTMLElement | null;
  searchWrap: HTMLElement | null;
  searchInput: HTMLInputElement | null;
  clearSearch: HTMLButtonElement | null;
  addButton: HTMLButtonElement | null;
}

export interface CmsViewContext {
  config: CmsConfig;
  tab: TabConfig;
  /** Contenedor de la vista (`#cms-view-root`). */
  root: HTMLElement;
  store: CmsStore;
  sync: CmsSync;
  work: WorkTracker;
  toolbar: CmsToolbarRefs;
  /** Contexto de los widgets de campo (datos, árbol, imágenes). Lo arma `boot.ts` con `createWidgetContext`. */
  fieldContext: FieldContext;
  /** Resuelve cuando terminó la carga inicial de datos (aunque falle); null si los datos ya estaban. Ver `skeleton.ts`. */
  pending?: Promise<void> | null;
  /** Se aborta al dejar la página: úsala para listeners (`addEventListener(..., { signal })`). */
  signal: AbortSignal;
  /** Actualiza el número del menú lateral de esta pestaña (o de otra por slug). */
  setCount(count: number | null, slug?: string): void;
  /** Vuelve a pedir los números del menú que salen del sitio (pestañas `extension` con `count`). */
  refreshCounts(): Promise<void>;
  /** Aviso de lista vacía (plantilla `CmsEmptyState`). */
  createEmptyState(title: string, text: string): HTMLElement;
}

export type CmsViewCleanup = () => void;
/** Monta la vista; puede devolver una función de limpieza (también sirve `ctx.signal`). */
export type CmsViewMount = (ctx: CmsViewContext) => void | CmsViewCleanup | Promise<void | CmsViewCleanup>;

const views = new Map<TabType, CmsViewMount>();

/** Registra (o reemplaza) la vista de un tipo de pestaña. */
export function registerView(type: TabType, mount: CmsViewMount): void {
  views.set(type, mount);
}

export function getView(type: TabType): CmsViewMount | undefined {
  return views.get(type);
}

/** Solo tests. */
export function clearViews(): void {
  views.clear();
}

/** Aviso de lista vacía a partir del `<template id="cms-empty-state-template">`. */
export function createEmptyState(title: string, text: string): HTMLElement {
  const el = cloneTemplate('cms-empty-state-template');
  const t = slot(el, 'title');
  const p = slot(el, 'text');
  if (t) t.textContent = title;
  if (p) p.textContent = text;
  return el;
}

/** Título de una pestaña partido en el lugar de `{count}`: `["📦 Productos (", ")"]`. Sin `{count}` -> `[title]`. */
export function titleParts(title: string): string[] {
  return title.split('{count}');
}

/** Título sin `{count}` (para `<title>` y toolbar): "📦 Productos ({count})" -> "📦 Productos". */
export function plainTitle(title: string): string {
  return title
    .replace(/\s*[([]?\s*\{count\}\s*[)\]]?/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Un emoji (con variación, modificador de piel, ZWJ, bandera o keycap) en cualquier lugar del texto. */
const EMOJI = /(?:\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[#*0-9]️?⃣)️?/gu;

/** Texto sin emojis, para la pestaña del navegador (`<title>`): "📦 Catálogo" -> "Catálogo". */
export function withoutEmoji(text: string): string {
  return text.replace(EMOJI, '').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Título de una pestaña para el menú y la barra: el texto va tal cual está en el JSON (con emoji o sin él,
 * como lo haya escrito el sitio) y el ícono solo si el nombre existe.
 */
export function titleWithIcon(title: string, icon: string | undefined): { text: string; icon: string | undefined } {
  return { text: title, icon: hasIcon(icon) ? icon : undefined };
}

const DEFAULT_LABELS: Record<string, string> = {
  back: 'Volver al sitio',
  menu: 'Menú',
  sections: 'Secciones',
  save: 'Guardar',
  reset: 'Restablecer',
  deploy: 'Publicar',
  logout: 'Salir',
  draft: 'Cambios sin guardar',
  search: 'Buscar...',
  clearSearch: 'Limpiar búsqueda',
  add: 'Nuevo',
};

/** Texto de la interfaz: `site.labels[key]` si el sitio lo define, si no el default. */
export function label(labels: Record<string, string> | undefined, key: string): string {
  const v = labels?.[key];
  return typeof v === 'string' && v.trim() ? v : (DEFAULT_LABELS[key] ?? key);
}

/** Verbos con los que un `entryLabel` ya dice la acción ("Nuevo producto", "Agregar socio"): no se les antepone `add`. */
const ACTION_LABEL = /^\s*(nuev[oa]s?|agregar|añadir|crear|alta)(\s|$)/i;

/** Texto del botón de alta: `entryLabel` tal cual si ya trae el verbo; si no, "<add> <entryLabel>". */
export function addButtonLabel(labels: Record<string, string> | undefined, entryLabel: string | undefined): string {
  const entry = (entryLabel ?? '').trim();
  if (!entry) return label(labels, 'add');
  return ACTION_LABEL.test(entry) ? entry : `${label(labels, 'add')} ${entry}`;
}

/** Ruta de una pestaña: la predeterminada (`default` o la primera) cuelga de `site.basePath`; el resto, de `<basePath>/<slug>`. */
export function tabHref(config: Pick<CmsConfig, 'site' | 'tabs'>, tab: Pick<TabConfig, 'slug'>): string {
  const base = (config.site.basePath || '/admin/cms').replace(/\/+$/, '');
  const home = config.tabs.find((t) => t.default) ?? config.tabs[0];
  return home && home.slug === tab.slug ? base || '/' : `${base}/${tab.slug}`;
}


// Sin secuencias de escape literales en el fuente: se arman con códigos de carácter.
const BACKSLASH = String.fromCharCode(92);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const esc = (hex: string) => `${BACKSLASH}u${hex}`;
const JSON_ESCAPES: Record<string, string> = {
  '<': esc('003c'),
  '>': esc('003e'),
  '&': esc('0026'),
  [LS]: esc('2028'),
  [PS]: esc('2029'),
};
const JSON_UNSAFE = new RegExp(`[<>&${LS}${PS}]`, 'g');

/** JSON apto para incrustar en `<script type="application/json">` (sin `<`, `>`, `&` ni separadores de línea). */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value ?? null).replace(JSON_UNSAFE, (ch) => JSON_ESCAPES[ch] ?? ch);
}
