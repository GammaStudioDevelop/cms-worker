// `import.meta.glob` de Vite (boot.ts carga así los módulos de `views/`), sin depender de `vite/client`.
interface ImportMeta {
  glob<T = unknown>(pattern: string, options?: { eager?: boolean }): Record<string, T>;
}
