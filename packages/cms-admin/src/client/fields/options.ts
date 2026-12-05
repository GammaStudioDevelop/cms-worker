import { getPath } from '../paths';
import type { SelectOption } from '../ui/select';
import type { FieldContext, FieldInput, TreeNode } from './types';

type Source = string | readonly string[] | undefined;

function asText(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

/** Reemplaza `{data.<ruta>}` por el valor de `data.json` (vacío si no existe). */
export function interpolateLabel(label: string, ctx: FieldContext): string {
  return label.replace(/\{data\.([\w.-]+)\}/g, (_, path: string) => asText(getPath(ctx.getData?.(), path)));
}

/** `options` de la config (texto u objeto `{value,label}`) → opciones del select. */
export function normalizeOptions(options: readonly unknown[] | undefined, ctx: FieldContext = {}): SelectOption[] {
  const out: SelectOption[] = [];
  for (const opt of options ?? []) {
    if (typeof opt === 'object' && opt !== null) {
      const o = opt as { value?: unknown; label?: unknown; name?: unknown };
      const value = asText(o.value ?? o.name);
      if (!value && o.value === undefined && o.name === undefined) continue;
      out.push({ value, label: interpolateLabel(asText(o.label ?? value), ctx) });
    } else {
      const value = asText(opt);
      if (value !== '') out.push({ value, label: interpolateLabel(value, ctx) });
    }
  }
  return out;
}

function flattenTree(nodes: readonly TreeNode[] | undefined, depth: number, out: SelectOption[]): void {
  for (const node of nodes ?? []) {
    if (!node || !node.name) continue;
    out.push({ value: node.name, label: node.name, depth });
    flattenTree(node.subcategories, depth + 1, out);
  }
}

function fromSource(source: string, ctx: FieldContext): SelectOption[] {
  if (source.startsWith('tree:')) {
    const out: SelectOption[] = [];
    flattenTree(ctx.getTree?.(source.slice(5)), 0, out);
    return out;
  }
  if (source.startsWith('data.')) {
    const raw = getPath(ctx.getData?.(), source.slice(5));
    return normalizeOptions(Array.isArray(raw) ? raw : [], ctx);
  }
  if (source.startsWith('collection.')) {
    const [slug, ...rest] = source.slice(11).split('.');
    const path = rest.join('.');
    const seen = new Set<string>();
    const out: SelectOption[] = [];
    for (const item of ctx.getCollection?.(slug ?? '') ?? []) {
      const raw = path ? getPath(item, path) : item;
      for (const v of Array.isArray(raw) ? raw : [raw]) {
        const value = asText(v).trim();
        if (value && !seen.has(value)) {
          seen.add(value);
          out.push({ value, label: value });
        }
      }
    }
    return out;
  }
  return [];
}

/** Opciones desde `optionsSource` / `suggestionsSource` (una ruta o varias; se unen sin repetir). */
export function resolveSource(source: Source, ctx: FieldContext): SelectOption[] {
  if (!source) return [];
  const list = typeof source === 'string' ? [source] : source;
  const seen = new Set<string>();
  const out: SelectOption[] = [];
  for (const s of list) {
    for (const opt of fromSource(s, ctx)) {
      if (!seen.has(opt.value)) {
        seen.add(opt.value);
        out.push(opt);
      }
    }
  }
  return out;
}

/** Opciones del campo: `options` fijas primero y luego las de `optionsSource`. */
export function resolveFieldOptions(field: FieldInput, ctx: FieldContext): SelectOption[] {
  const fixed = normalizeOptions(field.options, ctx);
  const seen = new Set(fixed.map((o) => o.value));
  return [...fixed, ...resolveSource(field.optionsSource, ctx).filter((o) => !seen.has(o.value))];
}

/** ¿El origen de opciones es un árbol? (`tree:<treeKey>`) */
export function isTreeSource(source: Source): boolean {
  const list = typeof source === 'string' ? [source] : (source ?? []);
  return list.some((s) => s.startsWith('tree:'));
}
