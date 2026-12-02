import type { D1Migration } from 'cloudflare:test';
import type { CmsEnv } from './src/config';

declare global {
  namespace Cloudflare {
    interface Env extends CmsEnv {
      /** Solo tests: migraciones de test/fixtures/d1-reference (vitest.config.ts). */
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
