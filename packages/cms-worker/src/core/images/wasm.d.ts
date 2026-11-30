// Los .wasm de jSquash se importan como WebAssembly.Module (regla CompiledWasm, default de wrangler
// y de @cloudflare/vitest-pool-workers). Workers no permite compilar WASM en runtime.
declare module '*.wasm' {
  const wasmModule: WebAssembly.Module;
  export default wasmModule;
}
