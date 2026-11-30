import type { CmsEnv } from './src/config';

declare global {
  namespace Cloudflare {
    interface Env extends CmsEnv {}
  }
}
