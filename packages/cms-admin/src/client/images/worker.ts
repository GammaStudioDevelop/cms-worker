// Codificar AVIF/WebP lleva varios segundos de CPU: en un Worker la pantalla del panel no se congela.
import { encodeImage } from './core';
import type { EncodeOptions } from './types';

interface WorkerScope {
  onmessage: ((event: MessageEvent<{ id: number; file: Blob; options: EncodeOptions }>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

scope.onmessage = async (event) => {
  const { id, file, options } = event.data;
  try {
    const result = await encodeImage(file, options);
    const transfer = [result.webp, result.avif, ...Object.values(result.variants)].filter((b): b is ArrayBuffer => Boolean(b));
    scope.postMessage({ id, result }, transfer);
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
