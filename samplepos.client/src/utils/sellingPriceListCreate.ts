/**
 * Price-list create form: Code and Name must be real values, not placeholders.
 */

export function sellingPriceListCreatePayload(code: string, name: string): {
  code: string;
  name: string;
} | null {
  const nextCode = code.trim();
  const nextName = name.trim();
  if (!nextCode || !nextName) return null;
  return { code: nextCode, name: nextName };
}
