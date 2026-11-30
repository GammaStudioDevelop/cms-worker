// Req. 10: global_fetch_strictly_public no es verificable en runtime (es un flag de compatibilidad
// del wrangler.jsonc de cada sitio, no de la libreria). Se verifica que el README raiz lo documente
// como requisito, en una seccion de requisitos/seguridad (no basta la mencion suelta actual).
import { describe, expect, it } from 'vitest';
// @ts-ignore: import ?raw resuelto por vite; sin tipos de vite/client en este tsconfig.
import readme from '../../../../README.md?raw';

const text = readme as string;

function section(md: string, headingRe: RegExp): string | null {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,4}\s/.test(l) && headingRe.test(l));
  if (start < 0) return null;
  const level = /^#+/.exec(lines[start]!)![0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+)\s/.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

describe('req. 10: global_fetch_strictly_public documentado', () => {
  it('el README tiene una seccion de requisitos/seguridad', () => {
    expect(section(text, /requisit|seguridad/i)).not.toBeNull();
  });

  it('esa seccion declara global_fetch_strictly_public como requisito del wrangler.jsonc de cada sitio', () => {
    const s = section(text, /requisit|seguridad/i) ?? '';
    expect(s).toContain('global_fetch_strictly_public');
    expect(s).toMatch(/obligatori|requisito|requerid|debe/i);
    expect(s).toContain('wrangler.jsonc');
    expect(s).toContain('compatibility_flags');
  });
});
