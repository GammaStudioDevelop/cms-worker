import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures');

/** Nombres de los 7 fixtures (por rubro/variante, anonimizados). */
export const FIXTURES = ['ropa-a', 'portfolio-redes', 'rugby-catalogo', 'suplementos', 'motos-accesorios', 'eventos', 'antiguedades-d1'] as const;

export const fixturePath = (name: string, kind: 'v1' | 'v2'): string => path.join(FIXTURES_DIR, `${name}.${kind}.json`);
export const readFixture = (name: string, kind: 'v1' | 'v2'): unknown => JSON.parse(fs.readFileSync(fixturePath(name, kind), 'utf8'));

/** Config v2 mínima válida para armar casos de prueba. */
export function baseConfig(extra: Record<string, unknown> = {}): Record<string, any> {
  return {
    version: 2,
    site: { id: 'demo' },
    tabs: [
      {
        slug: 'products',
        title: '📦 Productos',
        type: 'collection',
        fields: [{ name: 'name', label: 'Nombre', type: 'string' }],
      },
    ],
    ...extra,
  };
}
