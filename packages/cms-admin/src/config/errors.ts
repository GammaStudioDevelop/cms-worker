import type { ConfigIssue } from './types.ts';

export function formatIssue(issue: ConfigIssue): string {
  const where = issue.path === '' ? '(raíz)' : issue.path;
  return `${issue.severity === 'error' ? 'ERROR' : 'AVISO'} ${where}: ${issue.message}`;
}

export function formatIssues(issues: ConfigIssue[]): string {
  return issues.map(formatIssue).join('\n');
}

/** Se lanza cuando `gammacms.config.json` no es utilizable. `issues` trae cada problema con su ruta. */
export class ConfigError extends Error {
  readonly issues: ConfigIssue[];

  constructor(issues: ConfigIssue[]) {
    const errors = issues.filter((i) => i.severity === 'error');
    super(`gammacms.config.json inválido (${errors.length} ${errors.length === 1 ? 'error' : 'errores'}):\n${formatIssues(errors)}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}
