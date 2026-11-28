/**
 * Product category name SSOT — normalize + compare.
 * Duplicate names are not allowed regardless of case / surrounding spaces.
 */
export function normalizeProductCategoryName(name: string): string {
  return String(name ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

export function productCategoryNamesEqual(a: string, b: string): boolean {
  return (
    normalizeProductCategoryName(a).toLowerCase() ===
    normalizeProductCategoryName(b).toLowerCase()
  );
}

/**
 * Combobox "+ Create" gate (SSOT).
 * Offer Create only when the typed name is non-empty, search has finished,
 * there is no case-insensitive exact match, AND the search returned zero rows.
 * Partial hits (typing "medicine" when "MEDICINE A" exists) must NOT offer Create.
 */
export function shouldOfferCreateProductCategory(opts: {
  search: string;
  isLoading?: boolean;
  searchHitNames: readonly string[];
}): boolean {
  const typed = normalizeProductCategoryName(opts.search);
  if (!typed || opts.isLoading) return false;
  // Any search hit (exact or partial) means the operator can pick from the list.
  return (opts.searchHitNames ?? []).length === 0;
}
