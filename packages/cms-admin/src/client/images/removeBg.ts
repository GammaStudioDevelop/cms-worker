/**
 * Quitado de fondo en el navegador: Transformers.js + BiRefNet_lite (MIT), cargados SOLO con `import()`
 * cuando `removeBackground === "browser"` y el usuario sube una foto. La librería NO es dependencia del
 * paquete: se importa en tiempo de ejecución desde un CDN con versión fijada. El modelo (~45 MB) se
 * descarga en ese momento y el navegador lo cachea.
 *
 * CSP necesaria solo con este modo: `script-src` y `connect-src` con https://cdn.jsdelivr.net (librería y
 * wasm de onnxruntime-web), `connect-src` con https://huggingface.co y https://cdn-lfs.huggingface.co
 * (modelo), y `worker-src blob:` / `script-src 'wasm-unsafe-eval'` para ejecutar el wasm.
 */

export const TRANSFORMERS_VERSION = '3.8.1';
export const DEFAULT_TRANSFORMERS_URL = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}/dist/transformers.min.js`;

export const BG_MODEL_ID = 'onnx-community/BiRefNet_lite';

/** Subconjunto de la API de Transformers.js que usamos (evita depender de sus tipos). */
interface Tensor {
  sigmoid(): Tensor;
  mul(n: number): Tensor;
  to(dtype: string): Tensor;
  [index: number]: Tensor;
}
interface RawImageLike {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  resize(w: number, h: number): Promise<RawImageLike>;
}
interface TransformersModule {
  AutoModel: { from_pretrained(id: string, opts?: Record<string, unknown>): Promise<(inputs: Record<string, unknown>) => Promise<Record<string, Tensor>>> };
  AutoProcessor: { from_pretrained(id: string): Promise<(image: unknown) => Promise<{ pixel_values: unknown }>> };
  RawImage: {
    new (data: Uint8ClampedArray, w: number, h: number, channels: number): RawImageLike;
    fromTensor(t: Tensor): RawImageLike;
  };
}

type Loaded = { tf: TransformersModule; model: Awaited<ReturnType<TransformersModule['AutoModel']['from_pretrained']>>; processor: Awaited<ReturnType<TransformersModule['AutoProcessor']['from_pretrained']>> };
let loading: Promise<Loaded> | null = null;

export interface RemoveBgOptions {
  maxSize: number;
  onStatus?: (text: string) => void;
  /** URL ESM de Transformers.js (por defecto, jsDelivr con versión fijada). */
  runtimeUrl?: string;
  /** Reemplazo del `import()` (tests). */
  loadTransformers?: () => Promise<unknown>;
}

const loadRuntime = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);

async function load(opts: RemoveBgOptions): Promise<Loaded> {
  const { onStatus } = opts;
  onStatus?.('Descargando el modelo para quitar el fondo (solo la primera vez)...');
  const tf = (await (opts.loadTransformers ?? (() => loadRuntime(opts.runtimeUrl || DEFAULT_TRANSFORMERS_URL)))()) as TransformersModule;
  const webgpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  let model;
  try {
    model = await tf.AutoModel.from_pretrained(BG_MODEL_ID, { dtype: 'fp32', ...(webgpu ? { device: 'webgpu' } : {}) });
  } catch (err) {
    if (!webgpu) throw err;
    model = await tf.AutoModel.from_pretrained(BG_MODEL_ID, { dtype: 'fp32' });
  }
  const processor = await tf.AutoProcessor.from_pretrained(BG_MODEL_ID);
  return { tf, model, processor };
}

/** Quita el fondo y devuelve un PNG con transparencia (la foto se achica a `maxSize` antes, para ir rápido). */
export async function removeBackgroundInBrowser(file: Blob, opts: RemoveBgOptions): Promise<Blob> {
  loading ??= load(opts).catch((err) => {
    loading = null;
    throw err;
  });
  const { tf, model, processor } = await loading;
  opts.onStatus?.('Quitando el fondo...');

  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, opts.maxSize / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('El navegador no permite procesar imágenes (canvas no disponible).');
    ctx.drawImage(bitmap, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h);

    const image = new tf.RawImage(pixels.data, w, h, 4);
    const { pixel_values } = await processor(image);
    const out = await model({ input_image: pixel_values });
    const tensor = out.output_image ?? Object.values(out)[0];
    if (!tensor) throw new Error('El modelo no devolvió una máscara.');
    const mask = await tf.RawImage.fromTensor(tensor[0]!.sigmoid().mul(255).to('uint8')).resize(w, h);

    // La máscara (1 canal) pasa a ser el canal alfa: el resto de los píxeles no se toca.
    for (let i = 0; i < w * h; i++) pixels.data[i * 4 + 3] = mask.data[i] ?? 0;
    ctx.putImageData(pixels, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo generar la imagen sin fondo.'))), 'image/png'));
  } finally {
    bitmap.close?.();
  }
}
