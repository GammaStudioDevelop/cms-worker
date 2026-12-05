import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Las pruebas corren sin animaciones (prefers-reduced-motion: reduce): los modales se quitan en el acto.
    setupFiles: ['./test/setup.ts'],
  },
});
