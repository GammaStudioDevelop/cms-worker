import { ConfigError } from './errors.ts';
import { normalizeConfig } from './normalize.ts';
import type { CmsConfig, ConfigIssue, NormalizeOptions } from './types.ts';
import { validateConfig } from './validate.ts';

export { ConfigError, formatIssue, formatIssues } from './errors.ts';
export { normalizeConfig, normalizeField, DEFAULT_OPTIMIZE_IMAGES, DEFAULT_SITE, DEFAULT_TEMPORAL } from './normalize.ts';
export { validateConfig } from './validate.ts';
export type { ValidateResult } from './validate.ts';
export * from './types.ts';
export {
  CONFIG_VERSION,
  DEFAULT_VARIANTS,
  FIELD_TYPES,
  FIELD_TYPE_ALIASES,
  SCHEMA_ID,
  TAB_TYPES,
} from './vocab.ts';

export interface ParsedConfig {
  config: CmsConfig;
  /** Avisos de normalización y de validación (no invalidan la config). */
  warnings: ConfigIssue[];
  migrated: boolean;
}

/**
 * Normaliza (v1 -> v2, defaults, alias) y valida. Lanza `ConfigError` con la ruta de cada clave inválida.
 * Es lo que usan `cmsStaticPaths`, `resolveTab` y el shell del panel.
 */
export function parseConfig(input: unknown, options: NormalizeOptions = {}): ParsedConfig {
  const { config, warnings, migrated } = normalizeConfig(input, options);
  const result = validateConfig(config);
  if (!result.valid) throw new ConfigError([...result.errors, ...warnings, ...result.warnings]);
  return { config, warnings: [...warnings, ...result.warnings], migrated };
}
