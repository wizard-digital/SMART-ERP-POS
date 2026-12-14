/**
 * Document-region SSOT: financial summary / chrome vs genuine product rows.
 * Used by extraction parsers, durable heal, matching, and review UI — never invent values.
 *
 * Handles concatenated OCR/PDF text such as SubtotalUGX, Balance DueUGX, TotalUGX129000.
 * Bump DOCINT_PRODUCT_REGION_REVISION when the product-vs-summary rule changes so stale
 * staging extracts are sanitised once on get / draft GR (no drift).
 */

import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceExtractionResult,
  DocIntProductRegionMeta,
  DocIntelligenceState,
} from './documentIntelligenceSsot.js';
import type { DocIntelligenceMatchingState } from './documentIntelligenceMatchingSsot.js';

/** Bump when product-region sanitisation rules change — triggers one durable heal. */
export const DOCINT_PRODUCT_REGION_REVISION = 1;

export type { DocIntProductRegionMeta };

/** Currency / amount tokens often glued to summary labels by pdf-parse. */
const CURRENCY_GLUE =
  /(?<=[A-Za-z])(?=(?:UGX|USD|EUR|GBP|KES|TZS|RWF|ZAR|USD|Shs|SHS)\b)/gi;
const AMOUNT_GLUE = /(?<=[A-Za-z])(?=\d[\d,]*(?:\.\d{2})?\b)/g;

/**
 * Insert soft boundaries so "SubtotalUGX129,000.00" becomes inspectable tokens.
 * Does not invent content — only spacing for classification.
 */
export function normalizeSummaryProbe(raw: string): string {
  return String(raw || '')
    .replace(CURRENCY_GLUE, ' ')
    .replace(AMOUNT_GLUE, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

const CURRENCY = '(?:ugx|usd|eur|gbp|kes|tzs|rwf|zar|shs)';
/** Currency and/or amount — required for ambiguous short labels like Total/Balance/Paid. */
const MONEY_REQUIRED = `(?:\\s+${CURRENCY}|\\s+[\\d,]+(?:\\.\\d{2})?)(?:\\s+${CURRENCY})?(?:\\s+[\\d,]+(?:\\.\\d{2})?)?`;
const MONEY_OPTIONAL = `(?:\\s+${CURRENCY})?(?:\\s+[\\d,]+(?:\\.\\d{2})?)?`;

/**
 * True when text is a financial summary / payment chrome row (section C).
 * Product names that merely contain "Total" / "Balance" mid-phrase are kept.
 * Bare "TOTAL" / "Balance" column headers (no currency/amount) are NOT summary rows.
 */
export function isFinancialSummaryLabel(text: string): boolean {
  const probe = normalizeSummaryProbe(text);
  if (!probe) return false;

  // Unambiguous summary labels — amount optional (Subtotal alone ends a goods table).
  const unambiguous = new RegExp(
    `^(?:` +
      `sub[-\\s]?total|grand\\s+total|invoice\\s+total|total\\s+amount|` +
      `amount\\s+due|balance\\s+due|amount\\s+paid|` +
      `tax(?:\\s+total)?|vat(?:\\s+total)?|discount(?:\\s+total)?|` +
      `net\\s+amount|gross\\s+amount|amount\\s+in\\s+words` +
      `)${MONEY_OPTIONAL}$`,
    'i',
  );
  if (unambiguous.test(probe)) return true;

  // Ambiguous short labels need currency or digits — avoid "# … TOTAL" column headers.
  const ambiguous = new RegExp(`^(?:total|paid|balance)${MONEY_REQUIRED}$`, 'i');
  if (ambiguous.test(probe)) return true;

  // "SubtotalUGX …" / "Balance DueUGX …" with trailing noise but no product words.
  // Do not match bare "Balance" / product names like "Balance Formula Capsules".
  if (
    /^(?:sub[-\s]?total|balance\s+due|amount\s+(?:due|paid)|grand\s+total|invoice\s+total)\b/i.test(
      probe,
    ) &&
    !/\b(?:tab|tabs|syrup|caps?|inj|cream|mg|ml|ea|pack|bottle|formula|complex|capsules?|tablets?)\b/i.test(
      probe,
    )
  ) {
    return true;
  }

  return false;
}

/** Table column header chrome (not a product, not a financial summary value row). */
export function isTableColumnHeaderLabel(text: string): boolean {
  const probe = normalizeSummaryProbe(text);
  return /^(?:#|qty|quantity|unit\s*cost|unit\s*price|total|product\/?service|description|uom|rate|amount|per|disc(?:ount)?%?)$/i.test(
    probe,
  );
}

/**
 * True when a candidate product line is actually financial summary chrome.
 * A monetary value alone is not enough to keep a summary label as a product.
 */
export function isFinancialSummaryProductCandidate(
  line: Pick<DocIntelligenceExtractedLine, 'description' | 'quantity' | 'uom' | 'unitPrice' | 'lineTotal'>,
): boolean {
  const desc = String(line.description || '').trim();
  if (!desc) return false;
  if (isFinancialSummaryLabel(desc)) return true;

  // Header/table chrome mistaken for products
  const chrome = normalizeSummaryProbe(desc);
  if (/^(?:#?\s*product\/?service|line\s*items|unit\s*cost|qty|quantity|description)\b/i.test(chrome)) {
    return true;
  }
  if (isTableColumnHeaderLabel(desc) && line.quantity == null) return true;
  if (/^page\s+\d+(\s+of\s+\d+)?$/i.test(chrome)) return true;
  if (/^(?:tin|vat|pin|tax\s*id)\b/i.test(chrome) && line.quantity == null) return true;

  return false;
}

/** Drop financial-summary and chrome rows from a product-line list. */
export function filterProductLines<T extends DocIntelligenceExtractedLine>(lines: T[]): T[] {
  return lines.filter((l) => !isFinancialSummaryProductCandidate(l));
}

/**
 * Score product lines for extractor / text-source selection.
 * Rewards real goods rows; heavily penalises summary false positives.
 */
export function scoreProductLineSet(lines: DocIntelligenceExtractedLine[]): number {
  const goods = filterProductLines(lines);
  if (!goods.length) return -1;
  let score = goods.length * 2;
  for (const l of goods) {
    if (l.unitPrice != null && l.unitPrice > 0) score += 3;
    if (l.lineTotal != null && l.lineTotal > 0) score += 3;
    if (l.quantity != null && l.quantity > 0) score += 2;
    if (l.uom) score += 1;
    const d = l.description || '';
    const letters = (d.match(/[A-Za-z]/g) || []).length;
    if (letters >= 6) score += 2;
  }
  // Penalise raw sets that still carried summary rows (signal of bad parse).
  const rejected = lines.length - goods.length;
  if (rejected > 0) score -= rejected * 8;
  return score;
}

export function buildProductRegionMeta(
  removedCount = 0,
  at = new Date().toISOString(),
): DocIntProductRegionMeta {
  return { revision: DOCINT_PRODUCT_REGION_REVISION, at, removedCount };
}

/** True when staging extraction still carries summary-as-product rows or an old revision. */
export function extractionNeedsProductRegionHeal(
  extraction: Pick<DocIntelligenceExtractionResult, 'lines'> & {
    productRegion?: DocIntProductRegionMeta | null;
  },
): boolean {
  if (!extraction?.lines?.length) return false;
  const meta = extraction.productRegion;
  const hasSummary = extraction.lines.some((l) => isFinancialSummaryProductCandidate(l));
  if (hasSummary) return true;
  if (!meta || meta.revision !== DOCINT_PRODUCT_REGION_REVISION) {
    // Revision bump: re-filter even if current lines look clean (rules may have tightened).
    return true;
  }
  return false;
}

/**
 * Strip financial-summary / chrome rows from extraction; return removed source line numbers
 * so matching can be pruned. Idempotent when already clean at current revision.
 */
export function sanitizeExtractionProductLines(
  extraction: DocIntelligenceExtractionResult & {
    productRegion?: DocIntProductRegionMeta | null;
  },
): {
  extraction: DocIntelligenceExtractionResult & { productRegion: DocIntProductRegionMeta };
  changed: boolean;
  removedSourceLineNumbers: number[];
} {
  const before = extraction.lines ?? [];
  const goods = filterProductLines(before);
  const kept = new Set(goods.map((l) => l.sourceLineNumber));
  const removedSourceLineNumbers = before
    .filter((l) => !kept.has(l.sourceLineNumber))
    .map((l) => l.sourceLineNumber);
  const revisionStale =
    !extraction.productRegion ||
    extraction.productRegion.revision !== DOCINT_PRODUCT_REGION_REVISION;
  const changed = removedSourceLineNumbers.length > 0 || revisionStale;
  if (!changed) {
    return {
      extraction: extraction as DocIntelligenceExtractionResult & {
        productRegion: DocIntProductRegionMeta;
      },
      changed: false,
      removedSourceLineNumbers: [],
    };
  }
  return {
    extraction: {
      ...extraction,
      lines: goods,
      productRegion: buildProductRegionMeta(removedSourceLineNumbers.length),
    },
    changed: true,
    removedSourceLineNumbers,
  };
}

/** Drop matching rows whose extraction lines were removed as non-products. */
export function pruneMatchingForRemovedProductLines(
  matching: DocIntelligenceMatchingState | null | undefined,
  removedSourceLineNumbers: number[],
): DocIntelligenceMatchingState | null | undefined {
  if (!matching?.lines?.length || !removedSourceLineNumbers.length) return matching;
  const drop = new Set(removedSourceLineNumbers);
  return {
    ...matching,
    lines: matching.lines.filter((l) => !drop.has(l.sourceLineNumber)),
  };
}

/**
 * Apply product-region SSOT to a full DocInt state (extraction + matching).
 * Pure — caller persists when changed.
 */
export function sanitizeDocIntelligenceProductRegion(state: DocIntelligenceState): {
  state: DocIntelligenceState;
  changed: boolean;
} {
  if (!state.extraction?.lines?.length) {
    return { state, changed: false };
  }
  if (!extractionNeedsProductRegionHeal(state.extraction as DocIntelligenceExtractionResult)) {
    return { state, changed: false };
  }
  const { extraction, changed, removedSourceLineNumbers } = sanitizeExtractionProductLines(
    state.extraction as DocIntelligenceExtractionResult,
  );
  if (!changed) return { state, changed: false };
  const matching = pruneMatchingForRemovedProductLines(state.matching, removedSourceLineNumbers);
  return {
    state: {
      ...state,
      extraction,
      matching: matching ?? state.matching,
      updatedAt: new Date().toISOString(),
    },
    changed: true,
  };
}
