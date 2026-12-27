import {
  docIntDocumentInUse,
  type DocIntelligenceExtractedLine,
  type DocIntelligenceState,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import {
  docIntCodeIsBatchNumber,
  productDescriptionConflicts,
  productSuggestionScore,
} from '../../../../shared/domain/documentIntelligenceProductSuggestions.js';
import { docIntSupplierNameWithoutDate } from './extraction/pdfEmbeddedTextParsers.js';

type MoneyCell = {
  basis?: string;
  value?: unknown;
  normalizedText?: string | null;
  confidence?: number | null;
  reads?: Array<{ value?: unknown; confidence?: number }>;
};

export function docIntCanRepairStored(state: DocIntelligenceState): boolean {
  return (
    ['EXTRACTED', 'NEEDS_REVIEW', 'READY_FOR_ADAPTER'].includes(state.status) &&
    !docIntDocumentInUse(state) &&
    !state.lifecycle?.purge &&
    Boolean(state.extraction)
  );
}

function touched(state: DocIntelligenceState, index: number, line: DocIntelligenceExtractedLine): boolean {
  if (line.reviewConfirmed || line.fieldVerifications || (line.editedReviewFields ?? []).length) return true;
  return (state.corrections ?? []).some(
    (c) =>
      c.path.startsWith(`lineNo.${line.sourceLineNumber}.`) ||
      c.path.startsWith(`lines.${index}.`),
  );
}

/** Money values saved by older OCR versions without a supporting reading. */
export function docIntUnsupportedStoredMoney(state: DocIntelligenceState): number[] {
  const out: number[] = [];
  (state.extraction?.lines ?? []).forEach((line, index) => {
    if (touched(state, index, line)) return;
    const photo = line.raw?.photoTable as
      | { status?: string; unitPrice?: MoneyCell; lineTotal?: MoneyCell }
      | undefined;
    if (!photo) return;
    for (const [target, source] of [
      ['lineTotal', 'unitPrice'],
      ['unitPrice', 'lineTotal'],
    ] as const) {
      const t = photo[target];
      const s = photo[source];
      if (!t || !s || t.basis !== 'derived' || !Array.isArray(t.reads) || t.reads.length > 0) continue;
      if (line[target] == null || line[source] == null) continue;
      if (line[target] !== t.value || line[source] !== s.value) continue;
      const supporting = (s.reads ?? []).filter((r) => r.value === s.value);
      if (supporting.length && supporting.every((r) => typeof r.confidence === 'number' && r.confidence <= 0)) {
        out.push(index);
        break;
      }
    }
  });
  return out;
}

export function docIntStoredRepairPlan(state: DocIntelligenceState) {
  const empty = { money: [] as number[], matches: [] as number[], supplierName: null as string | null };
  if (!docIntCanRepairStored(state)) return empty;
  const extraction = state.extraction!;
  const matches: number[] = [];
  for (const m of state.matching?.lines ?? []) {
    if (!m.localProductId || m.status === 'SKIPPED' || m.status === 'MATCHED_MANUAL') continue;
    const line = extraction.lines.find((l) => Number(l.sourceLineNumber) === Number(m.sourceLineNumber));
    const product = m.candidates?.find((c) => c.productId === m.localProductId);
    if (!line || !product) continue;
    const batchConflict =
      (m.matchedOn === 'MAPPING' || m.matchedOn === 'SUPPLIER_CODE') &&
      docIntCodeIsBatchNumber(line) &&
      productSuggestionScore(line.description, product.name) < 0.8;
    if (batchConflict || productDescriptionConflicts(line.description, product.name).length) {
      matches.push(m.sourceLineNumber);
    }
  }
  let supplierName: string | null = null;
  const current = extraction.header?.supplierName;
  if (
    typeof current === 'string' &&
    !(state.corrections ?? []).some((c) => c.path === 'header.supplierName')
  ) {
    const cleaned = docIntSupplierNameWithoutDate(current);
    if (cleaned !== current) supplierName = cleaned;
  }
  return { money: docIntUnsupportedStoredMoney(state), matches, supplierName };
}

export function docIntClearUnsupportedMoney(line: DocIntelligenceExtractedLine): DocIntelligenceExtractedLine {
  const next = structuredClone(line);
  const photo = next.raw!.photoTable as {
    status?: string;
    reasons?: string[];
    unitPrice: MoneyCell;
    lineTotal: MoneyCell;
  };
  next.unitPrice = null;
  next.lineTotal = null;
  for (const key of ['unitPrice', 'lineTotal'] as const) {
    photo[key] = { ...photo[key], value: null, normalizedText: null, confidence: null, basis: 'unreadable' };
  }
  photo.status = 'review';
  photo.reasons = [
    ...(photo.reasons ?? []).filter((r) => !/^(rate|amount) unreadable;.*computed from the other two$/.test(r)),
    'rate and amount unreadable; enter them from the original document',
  ];
  return next;
}
