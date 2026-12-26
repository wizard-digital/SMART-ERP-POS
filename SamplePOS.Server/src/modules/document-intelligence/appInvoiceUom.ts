import type { Pool } from 'pg';
import { uomNamesCompatible } from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import { resolveCanonicalProductUom } from '../products/uomService.js';

/** Preserve the unit printed on an ERP invoice when creating its purchase order. */
export async function resolveAppInvoiceUom(
  db: Pool,
  productId: string,
  documentUom: string | null | undefined,
  lineNumber: number,
): Promise<string | null> {
  const r = await db.query(
    `SELECT u.id, u.name, u.symbol, (u.id = p.base_uom_id) AS is_base
       FROM products p
       JOIN uoms u ON u.id = p.base_uom_id
          OR u.id = p.purchase_uom_id
          OR u.id IN (SELECT pu.uom_id FROM product_uoms pu WHERE pu.product_id = p.id)
          OR u.id IN (SELECT c.from_uom_id FROM item_uom_conversions c WHERE c.item_id = p.id)
      WHERE p.id = $1`,
    [productId],
  );
  const rows = r.rows as Array<{ id: string; name: string | null; symbol: string | null; is_base: boolean | null }>;
  const base = rows.find((u) => u.is_base);
  const unit = documentUom?.trim();
  if (!unit) return base?.id ?? null;

  const matches = (u: (typeof rows)[number]) =>
    [u.symbol, u.name].some((label) => Boolean(label?.trim()) && uomNamesCompatible(unit, label));
  if (base && matches(base)) return base.id;

  const candidates = rows.filter((u) => !u.is_base && matches(u));
  if (candidates.length === 1) {
    const resolved = await resolveCanonicalProductUom(productId, candidates[0]!.id, db);
    if (resolved.baseUomId && resolved.conversionFactor > 0) return candidates[0]!.id;
  }
  if (!rows.length) return null;
  throw Object.assign(
    new Error(
      `Line ${lineNumber}: unit "${unit}" does not identify a single configured unit for this product. Correct the document unit or configure the product's units before creating a purchase order.`,
    ),
    { statusCode: 409 },
  );
}
