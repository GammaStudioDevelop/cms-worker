/**
 * Fixture de contrato (paso 0): datos de ejemplo GENÉRICOS (sin datos reales) para el esquema de
 * referencia. Formato del panel, listos para mandar a /api/admin/save o a `saveItems`.
 */
import type { ItemSaveContext, SiteData } from '../../../src/storage/types';
import type { RefCategory } from './mapper';

export const REF_ORIGIN = 'https://d1-reference.example.test';

export const refContext: ItemSaveContext = { imageOrigin: REF_ORIGIN, ownHosts: ['d1-reference.example.test'] };

export const refCategories: RefCategory[] = [
  { id: 1, name: 'Hogar', parentId: null, position: 0, isFilter: true, inMenu: true },
  { id: 2, name: 'Cocina', parentId: 1, position: 1, isFilter: true, inMenu: false },
  { id: 3, name: 'Jardín', parentId: null, position: 2, isFilter: false, inMenu: true },
];

export const refDocument: SiteData = {
  website: { title: 'Tienda de ejemplo', phone: '+00 000 0000', description: 'Texto de ejemplo.' },
  promotions: { enabled: false, items: [] },
  lifecycle: { expirationMonths: 3 },
  categories: refCategories,
};

/** Ítems en formato del panel (sin `_rev`: el panel nuevo los manda con lo que recibió de /data). */
export function refPanelItems(): Record<string, unknown>[] {
  return [
    {
      id: 'item-1',
      name: 'Producto uno',
      description: 'Descripción de ejemplo',
      price: 1000,
      category: ['Hogar', 'Cocina'],
      images: [`${REF_ORIGIN}/images/item-1.webp`, 'https://cdn.example.test/externa.jpg'],
      stock: true,
      hidden: false,
      priority: 0,
      color: 'rojo',
    },
    {
      id: 'item-2',
      name: 'Producto dos',
      description: '',
      price: 2500,
      originalPrice: 3000,
      category: ['Jardín'],
      images: [`${REF_ORIGIN}/images/item-2.webp`],
      stock: false,
      hidden: true,
      priority: 5,
    },
  ];
}
