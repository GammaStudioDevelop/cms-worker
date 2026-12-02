import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  // Esquema anonimizado del sitio D1 de referencia; los tests lo aplican con applyD1Migrations.
  const migrations = await readD1Migrations('./test/fixtures/d1-reference/migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './test/wrangler.jsonc' },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      passWithNoTests: false,
    },
  };
});
