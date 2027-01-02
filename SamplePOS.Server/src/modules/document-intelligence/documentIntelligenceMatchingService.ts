import type { Pool } from 'pg';
import {
  descriptionSimilarityScore,
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
  needsMatchingReview,
  uomNamesCompatible,
  type DocCatalogueCandidate,
  type DocIntelligenceMatchingState,
  type DocLineMatchResult,
  type DocSupplierCandidate,
  type DocSupplierMatchResult,
} from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import type {
  DocIntelligenceExtractedHeader,
  DocIntelligenceExtractedLine,
  DocIntelligenceState,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import { applyDocIntelligenceStatus } from '../../../../shared/domain/documentIntelligenceSsot.js';
import { filterProductLines } from '../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { docIntCatalogueLookup } from './docIntCatalogueLookup.js';
import {
  docIntCodeIsBatchNumber,
  productDescriptionConflicts,
  productSuggestionScore,
  rankProductSuggestions,
} from '../../../../shared/domain/documentIntelligenceProductSuggestions.js';
import { supplierProductMappingRepository } from './supplierProductMappingRepository.js';

/**
 * Truncated ERP invoice codes such as "SKU…" / "PRD…" keep only a generic
 * family label after PDF ellipsis. They do not identify a catalogue SKU.
 */
export function truncatedPrintedCodePrefix(printedCode: string, truncated: boolean): string {
  if (!truncated) return '';
  const prefix = printedCode.trim().replace(/(?:…|\.\.\.)$/, '').trim();
  if (!prefix || /^(sku|prd)$/i.test(prefix)) return '';
  return prefix.toLowerCase();
}

async function loadSupplierCandidates(
  pool: Pool,
  header: DocIntelligenceExtractedHeader,
): Promise<{
  exactNameMatches: DocSupplierCandidate[];
  taxIdMatches: DocSupplierCandidate[];
  fuzzyNameCandidates: DocSupplierCandidate[];
}> {
  const name = header.supplierName?.trim() || '';
  const taxId = header.taxId?.trim() || '';

  const exactNameMatches: DocSupplierCandidate[] = [];
  const taxIdMatches: DocSupplierCandidate[] = [];
  const fuzzyNameCandidates: DocSupplierCandidate[] = [];

  if (taxId) {
    const r = await pool.query(
      `SELECT "Id" as id, "CompanyName" as name, "SupplierCode" as supplier_number,
              "TaxId" as tax_id, "IsActive" as is_active
       FROM suppliers
       WHERE LOWER(TRIM(COALESCE("TaxId", ''))) = LOWER(TRIM($1))
       LIMIT 20`,
      [taxId],
    );
    for (const row of r.rows) {
      taxIdMatches.push({
        supplierId: String(row.id),
        name: String(row.name),
        supplierNumber: row.supplier_number != null ? String(row.supplier_number) : null,
        taxId: row.tax_id != null ? String(row.tax_id) : null,
        isActive: Boolean(row.is_active),
      });
    }
  }

  if (name) {
    const exact = await pool.query(
      `SELECT "Id" as id, "CompanyName" as name, "SupplierCode" as supplier_number,
              "TaxId" as tax_id, "IsActive" as is_active
       FROM suppliers
       WHERE LOWER(TRIM("CompanyName")) = LOWER(TRIM($1))
       LIMIT 20`,
      [name],
    );
    for (const row of exact.rows) {
      exactNameMatches.push({
        supplierId: String(row.id),
        name: String(row.name),
        supplierNumber: row.supplier_number != null ? String(row.supplier_number) : null,
        taxId: row.tax_id != null ? String(row.tax_id) : null,
        isActive: Boolean(row.is_active),
      });
    }

    const fuzzy = await pool.query(
      `SELECT "Id" as id, "CompanyName" as name, "SupplierCode" as supplier_number,
              "TaxId" as tax_id, "IsActive" as is_active
       FROM suppliers
       WHERE "IsActive" = TRUE AND "CompanyName" ILIKE $1
       ORDER BY "CompanyName"
       LIMIT 10`,
      [`%${name.slice(0, 60)}%`],
    );
    for (const row of fuzzy.rows) {
      const id = String(row.id);
      if (exactNameMatches.some((e) => e.supplierId === id)) continue;
      fuzzyNameCandidates.push({
        supplierId: id,
        name: String(row.name),
        supplierNumber: row.supplier_number != null ? String(row.supplier_number) : null,
        taxId: row.tax_id != null ? String(row.tax_id) : null,
        isActive: Boolean(row.is_active),
        score: descriptionSimilarityScore(name, String(row.name)),
      });
    }
  }

  return { exactNameMatches, taxIdMatches, fuzzyNameCandidates };
}

async function matchOneLine(
  pool: Pool,
  line: DocIntelligenceExtractedLine,
  supplierId: string | null,
  catalogue: () => Promise<DocCatalogueCandidate[]>,
): Promise<DocLineMatchResult> {
  let mappingProduct: DocCatalogueCandidate | null = null;
  if (supplierId && line.supplierProductCode?.trim()) {
    const mapping = await supplierProductMappingRepository.findActive(
      pool,
      supplierId,
      line.supplierProductCode,
    );
    if (mapping) {
      mappingProduct = await docIntCatalogueLookup.byId(pool, mapping.localProductId);
    }
  }

  const barcodeMatches = line.barcode?.trim()
    ? await docIntCatalogueLookup.byBarcode(pool, line.barcode)
    : [];
  let skuMatches = line.sku?.trim()
    ? await docIntCatalogueLookup.bySku(pool, line.sku)
    : [];
  let sku = line.sku ?? null;
  if (line.raw?.layout === 'app-invoice') {
    const normalize = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    // Another issuer's code can coincide with a local SKU. Require the printed product name too.
    skuMatches = skuMatches.filter((c) => normalize(c.name) === normalize(line.description));
    const printed = typeof line.raw.printedCode === 'string' ? line.raw.printedCode.trim() : '';
    if (!sku && printed && /^\d+$/.test(printed)) {
      const hits = (await docIntCatalogueLookup.bySku(pool, printed))
        .filter((c) => normalize(c.name) === normalize(line.description));
      if (hits.length) {
        sku = printed;
        skuMatches = hits;
      }
    }
    if (printed && line.raw.printedCodeTruncated !== true && !skuMatches.length && !barcodeMatches.length) {
      const hits = (await docIntCatalogueLookup.byBarcode(pool, printed))
        .filter((c) => normalize(c.name) === normalize(line.description));
      if (hits.length) {
        sku = printed;
        skuMatches = hits;
      }
    }
  }
  const supplierCodeMatches = line.supplierProductCode?.trim()
    ? await docIntCatalogueLookup.bySupplierProductCode(pool, line.supplierProductCode)
    : [];

  let descriptionCandidates: DocCatalogueCandidate[] = [];
  if (line.description?.trim()) {
    descriptionCandidates = rankProductSuggestions(line.description, await catalogue());
  }

  // An identifier or saved mapping must not silently select a different strength,
  // dosage form, size, or variant. Require the reviewer to choose the product.
  const conflicting: DocCatalogueCandidate[] = [];
  const consistent = (products: DocCatalogueCandidate[], reportConflict = true) => products.filter((p) => {
    if (line.description?.trim() && productDescriptionConflicts(line.description, p.name).length) {
      if (reportConflict) conflicting.push(p);
      return false;
    }
    return true;
  });
  // A batch number identifies a delivery, not a product. Use it only when the product name agrees.
  // Different products may share a batch label, so an unrelated batch mapping is not a product-code conflict.
  const codeIsBatch = docIntCodeIsBatchNumber(line);
  const batchSafe = (p: DocCatalogueCandidate) =>
    !codeIsBatch || (Boolean(line.description?.trim()) && productSuggestionScore(line.description, p.name) >= 0.8);
  const mapped = mappingProduct ? (consistent([mappingProduct], !codeIsBatch)[0] ?? null) : null;
  const safeMapping = mapped && batchSafe(mapped) ? mapped : null;
  const safeBarcodes = consistent(barcodeMatches);
  const safeSkus = consistent(skuMatches);
  const safeSupplierCodes = consistent(supplierCodeMatches, !codeIsBatch).filter(batchSafe);

  const result = matchDocIntelligenceLine({
    sourceLineNumber: line.sourceLineNumber,
    barcode: line.barcode,
    sku: line.sku?.trim() ? line.sku : sku,
    supplierProductCode: line.supplierProductCode,
    description: line.description,
    brand: line.brand,
    packSize: line.packSize,
    uom: line.uom,
    mappingProduct: safeMapping,
    barcodeMatches: safeBarcodes,
    skuMatches: safeSkus,
    supplierCodeMatches: safeSupplierCodes,
    descriptionCandidates,
  });

  if (conflicting.length && !result.localProductId) {
    return {
      ...result,
      status: descriptionCandidates.length ? 'AMBIGUOUS' : 'UNRESOLVED',
      candidates: descriptionCandidates.map((c) => ({ ...c, matchedOn: 'DESCRIPTION' as const })),
      reason: `The product code refers to "${conflicting[0]!.name}", which differs from the invoice description. Select the correct product.`,
    };
  }

  // ERP invoices print the full product name even when the code column is truncated.
  // Only a unique, complete name match is selected automatically; similar names remain candidates.
  if (
    line.raw?.layout === 'app-invoice' &&
    line.description?.trim() &&
    !result.localProductId &&
    (result.status === 'MISSING' || (result.status === 'AMBIGUOUS' && result.candidates.every((c) => c.matchedOn === 'DESCRIPTION')))
  ) {
    const exact = await docIntCatalogueLookup.byExactName(pool, line.description);
    if (exact.length > 1) {
      return {
        sourceLineNumber: line.sourceLineNumber,
        status: 'AMBIGUOUS',
        localProductId: null,
        matchedOn: null,
        candidates: exact.slice(0, 10).map((c) => ({ ...c, matchedOn: 'DESCRIPTION' as const })),
        reason: `${exact.length} catalogue products have this exact name — select the correct product`,
        uomCompatible: null,
      };
    }
    if (exact.length === 1) {
      const hit = exact[0]!;
      const printed = typeof line.raw.printedCode === 'string' ? line.raw.printedCode.trim() : '';
      const prefix = truncatedPrintedCodePrefix(printed, line.raw.printedCodeTruncated === true);
      const prefixMatches = !prefix || [hit.sku, hit.barcode ?? ''].some((v) => v.toLowerCase().startsWith(prefix));
      if (prefixMatches) {
        const compatible =
          !line.uom ||
          (!hit.baseUomName && !hit.purchaseUomName) ||
          Boolean(hit.baseUomName && uomNamesCompatible(line.uom, hit.baseUomName)) ||
          Boolean(hit.purchaseUomName && uomNamesCompatible(line.uom, hit.purchaseUomName));
        return {
          sourceLineNumber: line.sourceLineNumber,
          status: compatible ? 'MATCHED_DESCRIPTION' : 'UOM_INCOMPATIBLE',
          localProductId: compatible ? hit.productId : null,
          matchedOn: 'DESCRIPTION',
          candidates: [{ ...hit, score: 1, matchedOn: 'DESCRIPTION' }],
          reason: compatible ? null : `Extracted UoM "${line.uom}" incompatible with product UoM`,
          uomCompatible: compatible,
        };
      }
    }
  }
  return result;
}

/**
 * Run supplier + line matching against authoritative catalogue.
 * Staging only — never creates products, stock, or postings.
 */
export async function runDocumentMatching(
  pool: Pool,
  header: DocIntelligenceExtractedHeader,
  lines: DocIntelligenceExtractedLine[],
  priorSupplierId?: string | null,
): Promise<DocIntelligenceMatchingState> {
  let supplier: DocSupplierMatchResult | null = null;

  if (priorSupplierId) {
    const r = await pool.query(
      `SELECT "Id" as id, "CompanyName" as name, "SupplierCode" as supplier_number,
              "TaxId" as tax_id, "IsActive" as is_active
       FROM suppliers WHERE "Id" = $1`,
      [priorSupplierId],
    );
    if (r.rows[0]) {
      supplier = {
        status: 'MATCHED_MANUAL',
        supplierId: String(r.rows[0].id),
        matchedOn: 'MANUAL',
        candidates: [
          {
            supplierId: String(r.rows[0].id),
            name: String(r.rows[0].name),
            supplierNumber: r.rows[0].supplier_number != null ? String(r.rows[0].supplier_number) : null,
            taxId: r.rows[0].tax_id != null ? String(r.rows[0].tax_id) : null,
            isActive: Boolean(r.rows[0].is_active),
            matchedOn: 'MANUAL',
          },
        ],
        reason: null,
      };
    }
  }

  if (!supplier) {
    const loaded = await loadSupplierCandidates(pool, header);
    supplier = matchDocIntelligenceSupplier({
      supplierName: header.supplierName,
      taxId: header.taxId,
      ...loaded,
    });
  }

  const supplierId = supplier.supplierId;
  const lineResults: DocLineMatchResult[] = [];
  let cataloguePromise: Promise<DocCatalogueCandidate[]> | undefined;
  const catalogue = () => cataloguePromise ??= docIntCatalogueLookup.activeCatalogue(pool);
  // Defence-in-depth: never match financial-summary chrome as catalogue products.
  for (const line of filterProductLines(lines)) {
    lineResults.push(await matchOneLine(pool, line, supplierId, catalogue));
  }

  // Header-only docs (PDF text): still produce supplier match with empty lines.
  return {
    matchedAt: new Date().toISOString(),
    supplier,
    lines: lineResults,
  };
}

export function applyMatchingToState(
  state: DocIntelligenceState,
  matching: DocIntelligenceMatchingState,
  actorUserId?: string | null,
): DocIntelligenceState {
  let next: DocIntelligenceState = {
    ...state,
    matching,
    updatedAt: new Date().toISOString(),
  };

  if (needsMatchingReview(matching) && (next.status === 'EXTRACTED' || next.status === 'NEEDS_REVIEW')) {
    next = applyDocIntelligenceStatus(next, 'NEEDS_REVIEW', {
      by: actorUserId ?? null,
      note: 'matching-review-required',
    });
  }

  return next;
}
