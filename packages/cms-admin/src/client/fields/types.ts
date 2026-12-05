import type { FieldConfig } from '../../config/types';

/** Campo tal como llega del JSON: acepta los alias (`int`, `string_list`, `talles`...) sin normalizar. */
export type FieldInput = Omit<FieldConfig, 'type'> & { type: string };

/** Foto elegida/subida: solo la URL, o la URL con su versión AVIF. */
export type ImagePick = string | { url: string; avifUrl?: string };

/** Nodo del árbol de categorías (`tree:<treeKey>`). */
export interface TreeNode {
  name: string;
  subcategories?: readonly TreeNode[];
}

export interface ImageRequest {
  /** `true` en `image_list`: se puede devolver varias fotos. */
  multiple: boolean;
  /** URLs que ya tiene el campo. */
  current: string[];
}

/** Acceso a datos y callbacks que el editor inyecta en los widgets. */
export interface FieldContext {
  /** `data.json` completo (para `optionsSource: "data.<ruta>"` y `{data.<ruta>}` en labels). */
  getData?: () => unknown;
  /** Ítems de una colección por `slug` (para `collection.<slug>.<campo>`). */
  getCollection?: (slug: string) => readonly unknown[];
  /** Árbol de categorías por clave (para `tree:<treeKey>`). */
  getTree?: (treeKey: string) => readonly TreeNode[];
  /** Abre la biblioteca de imágenes (paso 7.8c). Devuelve la(s) elegida(s) o `null` si se canceló. */
  onPickImage?: (field: FieldInput, req: ImageRequest) => Promise<ImagePick | readonly ImagePick[] | null | undefined>;
  /** Recibe los archivos elegidos para optimizarlos y subirlos (paso 7.8c). */
  onUpload?: (field: FieldInput, files: File[], req: ImageRequest) => Promise<ImagePick | readonly ImagePick[] | null | undefined>;
  /** Prefijos https permitidos para mostrar imágenes (`site.imagePrefix`). */
  imagePrefixes?: readonly string[];
  /** Convierte la URL guardada en la URL a mostrar. */
  resolveImageUrl?: (url: string) => string;
  /** Zona horaria para fechas con hora (por defecto la de `format.ts`). */
  timeZone?: string;
}

export interface WidgetOptions {
  /** Valor actual de `avifName` (imagen con versión AVIF). */
  avifValue?: string;
}

export interface FieldWidget<V = unknown> {
  readonly field: FieldInput;
  readonly el: HTMLElement;
  /** Valor con el formato que se guarda en los datos. */
  getValue(): V;
  setValue(value: unknown): void;
  /** Mensaje de error (y lo muestra bajo el campo) o `null` si es válido. */
  validate(): string | null;
  /** Otras rutas (con puntos) a escribir junto con el valor: `formattedName`, `syncTo`, `avifName`. */
  extra?(): Record<string, unknown>;
  /** Se llama cada vez que el usuario cambia el valor. Devuelve la función para desuscribirse. */
  onChange(cb: () => void): () => void;
  setVisible(visible: boolean): void;
  isVisible(): boolean;
  focus(): void;
  destroy(): void;
}

export type WidgetFactory = (field: FieldInput, value: unknown, ctx: FieldContext, opts: WidgetOptions) => FieldWidget;
