/** Rutas con puntos sobre objetos/arrays: `getPath(obj, 'a.b.0.c')`. Bloquea `__proto__`/`constructor`/`prototype`. */

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

export type Dict = Record<string, unknown>;

function segments(path: string): string[] {
  return path === '' ? [] : path.split('.');
}

function isObj(v: unknown): v is Dict {
  return typeof v === 'object' && v !== null;
}

export function getPath(obj: unknown, path: string, fallback?: unknown): unknown {
  let cur: unknown = obj;
  for (const key of segments(path)) {
    if (!isObj(cur) || FORBIDDEN.has(key) || !Object.prototype.hasOwnProperty.call(cur, key)) return fallback;
    cur = (cur as Dict)[key];
  }
  return cur === undefined ? fallback : cur;
}

export function hasPath(obj: unknown, path: string): boolean {
  const none = Symbol();
  return getPath(obj, path, none) !== none;
}

/** Asigna creando objetos intermedios (o arrays si el siguiente segmento es un índice). Devuelve `obj`. */
export function setPath<T extends object>(obj: T, path: string, value: unknown): T {
  const keys = segments(path);
  if (!keys.length) throw new Error('Ruta vacía');
  if (keys.some((k) => FORBIDDEN.has(k))) throw new Error(`Ruta no permitida: ${path}`);
  let cur = obj as Dict;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]!;
    const next = cur[key];
    if (!isObj(next)) cur[key] = /^\d+$/.test(keys[i + 1]!) ? [] : {};
    cur = cur[key] as Dict;
  }
  cur[keys[keys.length - 1]!] = value;
  return obj;
}

/** Devuelve el objeto en `path`, creándolo si no existe. */
export function ensureObject(obj: object, path: string): Dict {
  const cur = getPath(obj, path);
  if (isObj(cur) && !Array.isArray(cur)) return cur as Dict;
  const created: Dict = {};
  setPath(obj, path, created);
  return created;
}

/** Devuelve el array en `path`, creándolo si no existe. */
export function ensureList<T = unknown>(obj: object, path: string): T[] {
  const cur = getPath(obj, path);
  if (Array.isArray(cur)) return cur as T[];
  const created: T[] = [];
  setPath(obj, path, created);
  return created;
}

/** Borra la clave en `path` (no falla si no existe). */
export function deletePath(obj: object, path: string): boolean {
  const keys = segments(path);
  if (!keys.length) return false;
  const parent = keys.length === 1 ? obj : getPath(obj, keys.slice(0, -1).join('.'));
  const last = keys[keys.length - 1]!;
  if (!isObj(parent) || FORBIDDEN.has(last) || !Object.prototype.hasOwnProperty.call(parent, last)) return false;
  delete (parent as Dict)[last];
  return true;
}
