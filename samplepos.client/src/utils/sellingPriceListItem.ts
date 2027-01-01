/**
 * Price-list item save: a blank unit price is not zero.
 */

export function sellingPriceListItemPayload(input: {
  productId: string | null | undefined;
  uomId: string;
  unitPrice: string;
}): { productId: string; uomId: string | null; unitPrice: number } | null {
  const productId = input.productId?.trim();
  if (!productId) return null;
  const raw = input.unitPrice.trim();
  if (!raw) return null;
  const unitPrice = Number(raw);
  if (!Number.isFinite(unitPrice) || unitPrice < 0) return null;
  return {
    productId,
    uomId: input.uomId.trim() || null,
    unitPrice,
  };
}
