import type { Pool } from 'pg';
import {
  descriptionSimilarityScore,
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
  needsMatchingReview,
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
import { supplierProductMappingRepository } from './supplierProductMappingRepository.js';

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
  const skuMatches = line.sku?.trim()
    ? await docIntCatalogueLookup.bySku(pool, line.sku)
    : [];
  const supplierCodeMatches = line.supplierProductCode?.trim()
    ? await docIntCatalogueLookup.bySupplierProductCode(pool, line.supplierProductCode)
    : [];

  let descriptionCandidates: DocCatalogueCandidate[] = [];
  if (line.description?.trim()) {
    const raw = await docIntCatalogueLookup.descriptionCandidates(pool, line.description, 15);
    descriptionCandidates = raw
      .map((c) => ({
        ...c,
        score: descriptionSimilarityScore(line.description, c.name, line.brand, line.packSize),
      }))
      .filter((c) => (c.score ?? 0) >= 0.35)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .slice(0, 8);
  }

  return matchDocIntelligenceLine({
    sourceLineNumber: line.sourceLineNumber,
    barcode: line.barcode,
    sku: line.sku ?? null,
    supplierProductCode: line.supplierProductCode,
    description: line.description,
    brand: line.brand,
    packSize: line.packSize,
    uom: line.uom,
    mappingProduct,
    barcodeMatches,
    skuMatches,
    supplierCodeMatches,
    descriptionCandidates,
  });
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
  // Defence-in-depth: never match financial-summary chrome as catalogue products.
  for (const line of filterProductLines(lines)) {
    lineResults.push(await matchOneLine(pool, line, supplierId));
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
