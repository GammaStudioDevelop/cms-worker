/**
 * Piezas comunes de las vistas de datos (collection, view, single, object_list) y del editor:
 * plantillas del servidor, contexto de los widgets de campo y utilidades de datos.
 */
import type { CmsConfig } from '../config/types.ts';
import type { CmsViewContext } from './api';
import type { FieldContext, TreeNode } from './fields/types';
import { safeUrl } from './dom';
import { configureFormat } from './format';
import type { ImageServices } from './images';
import type { CmsStore } from './store';

/** Clon del primer elemento de `<template data-cms-tpl="<name>">` (lo dibuja el componente de la vista). */
export function cloneTpl(name: string, doc: Document = document): HTMLElement {
  const tpl = doc.querySelector(`template[data-cms-tpl="${name.replace(/["\\]/g, '')}"]`);
  if (!(tpl instanceof HTMLTemplateElement)) throw new Error(`cms-admin: falta la plantilla "${name}" (¿se montó el componente de la vista?)`);
  const first = (tpl.content.cloneNode(true) as DocumentFragment).firstElementChild;
  if (!(first instanceof HTMLElement)) throw new Error(`cms-admin: la plantilla "${name}" está vacía`);
  return first;
}

/**
 * `src` seguro para la miniatura de una tarjeta o fila: pasa por `safeUrl` (mismo origen o `site.imagePrefix`). Si el campo
 * de imagen admite URLs (`allowUrl`) también se acepta `https:` de otro sitio. Devuelve '' si no es seguro.
 */
export function thumbSrc(ctx: Pick<FieldContext, 'resolveImageUrl' | 'imagePrefixes'>, raw: string, allowUrl = false): string {
  const resolved = ctx.resolveImageUrl ? ctx.resolveImageUrl(raw) : raw;
  const safe = safeUrl(resolved, { kind: 'image', allowedPrefixes: ctx.imagePrefixes });
  if (safe) return safe;
  return allowUrl && /^https:\/\//i.test(resolved) ? safeUrl(resolved, { kind: 'image', allowedPrefixes: [resolved] }) : '';
}

/** Arma el contexto de los widgets a partir del store y de los servicios de imágenes. */
export function createWidgetContext(config: Pick<CmsConfig, 'site' | 'tabs'>, store: CmsStore, images?: ImageServices): FieldContext {
  configureFormat({ locale: config.site.locale, currency: config.site.currency, timeZone: config.site.timeZone });
  return {
    getData: () => store.doc.data,
    getCollection: (slug) => {
      const tab = config.tabs.find((t) => t.type === 'collection' && (t.slug === slug || t.collection === slug));
      if (!tab || tab.type !== 'collection') return [];
      const list = store.doc.collections[tab.collection]?.[tab.listKey];
      return Array.isArray(list) ? list : [];
    },
    getTree: (treeKey) => {
      const tree = store.get(treeKey);
      return Array.isArray(tree) ? (tree as TreeNode[]) : [];
    },
    onPickImage: images?.onPickImage,
    onUpload: images?.onUpload,
    imagePrefixes: images?.imagePrefixes,
    resolveImageUrl: images?.resolveImageUrl,
    timeZone: config.site.timeZone,
  };
}

/** Contexto de widgets de una vista. */
export function widgetContext(ctx: Pick<CmsViewContext, 'fieldContext'>): FieldContext {
  return ctx.fieldContext;
}

export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Mezcla `patch` sobre `base` (objetos en profundidad, listas y valores se reemplazan). No modifica `base`. */
export function mergeDeep(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isPlain(v) && isPlain(out[k]) ? mergeDeep(out[k] as Record<string, unknown>, v) : v;
  }
  return out;
}

/** "Nuevo producto" -> "producto" (los fixtures traen el texto del botón en `entryLabel`). */
export function entryNoun(label: string | undefined, fallback = 'elemento'): string {
  const text = String(label ?? '')
    .replace(/^\s*nuev[oa]s?\s+/i, '')
    .trim();
  return text || fallback;
}
