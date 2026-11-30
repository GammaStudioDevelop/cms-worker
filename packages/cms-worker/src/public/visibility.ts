import type { ProductsDoc, SiteData } from '../storage/types';

/**
 * Req. 5: quita solo `internalFields` de cada item de cada colección (arrays de products doc);
 * los productos `hidden` SÍ se publican. Sin internalFields devuelve la entrada intacta.
 */
export function applyInternalFields(
  input: { data: SiteData; products: ProductsDoc },
  internalFields: readonly string[],
): { data: SiteData; products: ProductsDoc } {
  if (internalFields.length === 0) return input;
  const strip = (item: unknown): unknown => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    const copy = { ...(item as Record<string, unknown>) };
    for (const f of internalFields) delete copy[f];
    return copy;
  };
  const products: ProductsDoc = {};
  for (const [key, value] of Object.entries(input.products)) {
    products[key] = Array.isArray(value) ? value.map(strip) : value;
  }
  return { data: input.data, products };
}
