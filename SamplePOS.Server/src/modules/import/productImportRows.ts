/**
 * Row-level rules for product imports: repeated SKUs as separate batches,
 * expiry handling, and warnings for look-alike product names.
 */

const BATCH_FIELDS = new Set(['quantityOnHand', 'batchNumber', 'expiryDate', 'costPrice']);

interface SeenProduct {
  rowNumber: number;
  master: Record<string, unknown>;
  usesBatchNumbers: boolean;
  batches: Map<string, number>;
}

export type ProductRowCheck =
  | { ok: true }
  | { ok: false; type: 'DUPLICATE' | 'VALIDATION'; message: string };

function batchIdentity(row: Record<string, unknown>): string {
  const batch = typeof row.batchNumber === 'string' ? row.batchNumber.trim() : '';
  if (batch) return `batch:${batch}`;
  return `expiry:${row.expiryDate ?? ''}`;
}

function masterFields(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (BATCH_FIELDS.has(key)) continue;
    out[key] = key === 'sku' ? String(value).toLowerCase() : value;
  }
  return out;
}

/** Loose key used only to warn about products that look like the same item. */
export function productNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/(\d)\s*(mg|ml|mcg|g|kg|l)s\b/g, '$1$2')
    .replace(/(\d)\s+(mg|ml|mcg|g|kg|l)\b/g, '$1$2')
    .replace(/[^a-z0-9.%]+/g, ' ')
    .trim();
}

export function validateProductStockFields(row: Record<string, unknown>): string | null {
  const qty = typeof row.quantityOnHand === 'number' ? row.quantityOnHand : 0;
  if (qty <= 0 && (row.expiryDate || row.batchNumber)) {
    const field = row.expiryDate ? 'Expiry Date' : 'Batch Number';
    return `${field} is stored on a stock batch and needs Quantity On Hand greater than 0. Enter the quantity, or clear ${field} to import the product without stock.`;
  }
  return null;
}

export class ProductImportTracker {
  private readonly products = new Map<string, SeenProduct>();
  private readonly names = new Map<string, { name: string; skus: string[] }>();
  /** Products whose master row has been committed by this job. */
  readonly committed = new Map<string, string>();

  constructor(private readonly multiBatchSkus: ReadonlySet<string>) {}

  isMultiBatch(skuKey: string): boolean {
    return this.multiBatchSkus.has(skuKey);
  }

  /** Check a raw mapped row (before defaults) and remember it when accepted. */
  accept(raw: Record<string, unknown>, rowNumber: number): ProductRowCheck {
    const sku = String(raw.sku);
    const key = sku.toLowerCase();
    const identity = batchIdentity(raw);
    const usesBatchNumbers = identity.startsWith('batch:');
    const master = masterFields(raw);
    const seen = this.products.get(key);

    if (!seen) {
      if (this.multiBatchSkus.has(key)) {
        this.products.set(key, {
          rowNumber,
          master,
          usesBatchNumbers,
          batches: new Map([[identity, rowNumber]]),
        });
      }
      const name = String(raw.name ?? '');
      const nameKey = productNameKey(name);
      const group = this.names.get(nameKey);
      if (group) group.skus.push(sku);
      else this.names.set(nameKey, { name, skus: [sku] });
      return { ok: true };
    }

    const previous = seen.batches.get(identity);
    if (previous !== undefined) {
      return {
        ok: false,
        type: 'DUPLICATE',
        message: `Duplicate row in CSV: ${key} (same batch as row ${previous}). To add another batch, give this row a different Batch Number or Expiry Date.`,
      };
    }
    if (usesBatchNumbers !== seen.usesBatchNumbers) {
      return {
        ok: false,
        type: 'VALIDATION',
        message: `${sku} mixes rows with and without a Batch Number. Fill Batch Number on every row for this SKU or on none.`,
      };
    }
    if (seen.batches.has('expiry:') || identity === 'expiry:') {
      return {
        ok: false,
        type: 'DUPLICATE',
        message: `Duplicate row in CSV: ${key}. Each row for the same SKU needs its own Batch Number or Expiry Date.`,
      };
    }
    if (!(typeof raw.quantityOnHand === 'number' && raw.quantityOnHand > 0)) {
      return {
        ok: false,
        type: 'VALIDATION',
        message: `Additional batch for ${sku} needs Quantity On Hand greater than 0.`,
      };
    }

    const keys = new Set([...Object.keys(seen.master), ...Object.keys(master)]);
    const differing = [...keys].filter((k) => seen.master[k] !== master[k]);
    if (differing.length > 0) {
      return {
        ok: false,
        type: 'VALIDATION',
        message: `${sku} has different product details from row ${seen.rowNumber}: ${differing.join(', ')}. Only Quantity On Hand, Cost Price, Batch Number and Expiry Date may differ between batches.`,
      };
    }

    seen.batches.set(identity, rowNumber);
    return { ok: true };
  }

  lookAlikeWarnings(): string[] {
    const groups = [...this.names.values()].filter((g) => g.skus.length > 1);
    if (groups.length === 0) return [];
    const examples = groups
      .slice(0, 5)
      .map((g) => `${g.name} (${g.skus.join(', ')})`)
      .join(', ');
    const more = groups.length > 5 ? ` and ${groups.length - 5} more` : '';
    return [
      `${groups.length} product name(s) appear under more than one SKU in this file, which creates separate products: ${examples}${more}. Use the same SKU on each row to import them as batches of one product`,
    ];
  }
}
