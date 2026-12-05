// Sin movimiento en las pruebas: `reducedMotion()` lee matchMedia en cada llamada (test/client/motion.test.ts lo pisa).
if (typeof window !== 'undefined') {
  window.matchMedia = ((query: string) =>
    ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
}
