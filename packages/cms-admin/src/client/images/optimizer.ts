/** Puente al Web Worker del optimizador, con respaldo en el hilo principal si el Worker no carga. */
import type { EncodeFn, EncodeOptions, EncodeResult } from './types';

interface Job {
  resolve: (r: EncodeResult) => void;
  reject: (e: Error) => void;
}

class WorkerUnavailableError extends Error {}

let worker: Worker | null = null;
let workerBroken = false;
let nextId = 1;
const pending = new Map<number, Job>();

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return null;
  }
  worker.onmessage = (event: MessageEvent<{ id: number; result?: EncodeResult; error?: string }>) => {
    const job = pending.get(event.data.id);
    if (!job) return;
    pending.delete(event.data.id);
    if (event.data.error) job.reject(new Error(event.data.error));
    else job.resolve(event.data.result as EncodeResult);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    workerBroken = true;
    worker?.terminate();
    worker = null;
    const jobs = [...pending.values()];
    pending.clear();
    jobs.forEach((job) => job.reject(new WorkerUnavailableError()));
  };
  return worker;
}

function runInWorker(file: Blob, options: EncodeOptions): Promise<EncodeResult> {
  const w = getWorker();
  if (!w) return Promise.reject(new WorkerUnavailableError());
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, file, options });
  });
}

/** Motor por defecto: Worker y, si no puede, hilo principal (`core.ts` se carga recién ahí). */
export const encodeWithWorker: EncodeFn = async (file, options) => {
  try {
    return await runInWorker(file, options);
  } catch (err) {
    if (!(err instanceof WorkerUnavailableError)) throw err;
    const { encodeImage } = await import('./core');
    return encodeImage(file, options);
  }
};
