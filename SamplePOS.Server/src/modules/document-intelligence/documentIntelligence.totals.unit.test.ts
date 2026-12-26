import { describe, expect, it } from '@jest/globals';
import {
  DOCINT_PRODUCT_REGION_REVISION,
  isAmountInWords,
  sanitizeDocIntelligenceProductRegion,
} from '../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { documentLineCommercialSnapshot } from '../../../../shared/domain/documentIntelligenceCommercialSsot.js';
import {
  docIntDisplayWarnings,
  docIntLineAmountReconciles,
  docIntTotalsMismatch,
  isReadyForAdapter,
  type DocIntelligenceState,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import { docIntelligenceWorkbench } from '../../../../shared/domain/documentIntelligenceWorkflowSsot.js';

type Line = { sourceLineNumber: number; description: string; quantity: number | null; unitPrice: number | null; lineTotal: number | null };

function state(lines: Line[], header: Record<string, number | null>): DocIntelligenceState {
  return {
    status: 'NEEDS_REVIEW',
    classification: 'SUPPLIER_TAX_INVOICE',
    statusHistory: [],
    corrections: [],
    extraction: {
      providerId: 't',
      extractedAt: '2026-12-23T00:00:00.000Z',
      warnings: [],
      header,
      lines,
      productRegion: { revision: DOCINT_PRODUCT_REGION_REVISION, at: '2026-12-23T00:00:00.000Z' },
    },
    matching: {
      matchedAt: '2026-12-23T00:00:00.000Z',
      supplier: { status: 'MATCHED_MANUAL', supplierId: 'sup-1', matchedOn: 'MANUAL', candidates: [], reason: null },
      lines: lines.map((l) => ({
        sourceLineNumber: l.sourceLineNumber,
        status: 'MATCHED_MANUAL',
        localProductId: `p-${l.sourceLineNumber}`,
        matchedOn: 'MANUAL',
        candidates: [],
        reason: null,
        uomCompatible: true,
      })),
    },
  } as unknown as DocIntelligenceState;
}

const a: Line = { sourceLineNumber: 1, description: 'Dynapar Tabs', quantity: 2, unitPrice: 10500, lineTotal: 21000 };
const b: Line = { sourceLineNumber: 2, description: 'Trinerve Caps', quantity: 5, unitPrice: 10949.15, lineTotal: 54745.75 };

describe('lines vs printed totals', () => {
  it.each([
    ['total equals the lines', { total: 75745.75 }],
    ['subtotal equals the lines', { subtotal: 75745.75, taxTotal: 13634.24, total: 89379.99 }],
    ['VAT-exclusive lines, total includes VAT', { taxTotal: 8351.05, total: 84096.8 }],
    ['discount and freight on the header', { discountTotal: 5000, freight: 2000, taxTotal: 1000, total: 73745.75 }],
    ['no printed total (cannot check)', {}],
  ])('%s → reconciles', (_label, header) => {
    const s = state([a, b], header);
    expect(docIntTotalsMismatch(s)).toBeNull();
    expect(isReadyForAdapter(s)).toBe(true);
  });

  it('a duplicated row does not add up: Ready and Draft PO are blocked with the reason', () => {
    const s = state([a, b, { ...b, sourceLineNumber: 3 }], { total: 75745.75 });
    const msg = docIntTotalsMismatch(s);
    expect(msg).toMatch(/add up to 130,491\.5 .* total 75,745\.75/);
    expect(isReadyForAdapter(s)).toBe(false);
    const wb = docIntelligenceWorkbench(s);
    expect(wb.actions.markReady).toEqual({ allowed: false, reason: msg });
    expect(wb.actions.draftPo).toEqual({ allowed: false, reason: msg });
  });

  it('a missing row does not add up either', () => {
    expect(docIntTotalsMismatch(state([a], { total: 75745.75 }))).toMatch(/add up to 21,000/);
  });

  it('a line whose quantity × price is not its amount (OCR read 5 as 3) blocks Ready with that line named', () => {
    const misread: Line = { sourceLineNumber: 8, description: 'Eco Check HIV Strips(2s)', quantity: 3, unitPrice: 6500, lineTotal: 32500 };
    const s = state([a, misread], { total: 53500 });
    const msg = docIntTotalsMismatch(s);
    expect(msg).toBe(
      'Line 8 (Eco Check HIV Strips(2s)): 3 × 6,500 = 19,500 but the line amount is 32,500 — quantity or price misread. Correct the line.',
    );
    expect(isReadyForAdapter(s)).toBe(false);
    expect(docIntelligenceWorkbench(s).actions.draftPo).toEqual({ allowed: false, reason: msg });
    expect(docIntTotalsMismatch(state([a, { ...misread, quantity: 5 }], { total: 53500 }))).toBeNull();
  });

  it('a line with its own discount or VAT still adds up', () => {
    const withVat = { ...b, taxAmount: 8351.05, lineTotal: 63096.8 } as Line;
    const withDisc = { ...a, discount: 1000, lineTotal: 20000 } as Line;
    const withRate = { ...a, taxRate: 18, lineTotal: 24780 } as Line;
    expect(docIntTotalsMismatch(state([withVat, withDisc, withRate], { total: 107876.8 }))).toBeNull();
  });

  it('the line card and the Ready check use one rule: they flag and clear the same lines', () => {
    const cases: Line[] = [
      a,
      { ...b, taxAmount: 8351.05, lineTotal: 63096.8 } as Line,
      { sourceLineNumber: 3, description: 'x', quantity: 20, unitPrice: 15000, lineTotal: 299000 },
      { sourceLineNumber: 4, description: 'Eco Check', quantity: 3, unitPrice: 6500, lineTotal: 32500 },
      { sourceLineNumber: 5, description: 'rounded rate', quantity: 3, unitPrice: 333, lineTotal: 1000 },
    ];
    const ready = cases.map((l) => docIntLineAmountReconciles(l));
    const card = cases.map((l) => documentLineCommercialSnapshot(l).amountDiscrepancy == null);
    expect(ready).toEqual([true, true, false, false, true]);
    expect(card).toEqual(ready);
  });

  it('a line without any amount skips the check rather than guessing', () => {
    expect(docIntTotalsMismatch(state([a, { ...b, lineTotal: null, unitPrice: null }], { total: 1 }))).toBeNull();
  });
});

describe('amount-in-words footer is not a product', () => {
  it.each([
    'shillings and seventy-five cents only VAT VAT',
    'Uganda Shillings One Million Two Hundred Forty Nine Thousand Only',
    'two hundred and fifty thousand',
  ])('%s', (text) => expect(isAmountInWords(text)).toBe(true));

  it.each(['Nana Herbal Mouth Wash', 'One Touch Select Strips', 'Three Crowns Milk 400g', 'Postinor 2'])(
    'keeps product %s',
    (text) => expect(isAmountInWords(text)).toBe(false),
  );

  it('the MEDSTATE invoice shape: the VAT footer row is removed and the lines then reconcile with the total', () => {
    const footer: Line = { sourceLineNumber: 3, description: 'shillings and seventy-five cents only VAT VAT', quantity: null, unitPrice: 8351.05, lineTotal: 8351.05 };
    const stale = state([a, b, footer], { taxTotal: 8351.05, total: 75745.75 });
    (stale.extraction as unknown as { productRegion: { revision: number } }).productRegion.revision = 1;
    expect(docIntTotalsMismatch(stale)).not.toBeNull();
    const healed = sanitizeDocIntelligenceProductRegion(stale).state;
    expect(healed.extraction?.lines?.map((l) => l.description)).toEqual(['Dynapar Tabs', 'Trinerve Caps']);
    expect(healed.matching?.lines?.map((m) => m.sourceLineNumber)).toEqual([1, 2]);
    expect(docIntTotalsMismatch(healed)).toBeNull();
    expect(sanitizeDocIntelligenceProductRegion(healed).changed).toBe(false);
  });
});

describe('the totals warning the operator sees is live, not the parse-time copy', () => {
  const parseTime = 'Line totals (84096.8) do not equal document total (75745.75) — flagged, not auto-corrected';
  const withStored = (lines: Line[], header: Record<string, number | null>) => {
    const s = state(lines, header);
    s.extraction!.warnings = ['Extraction summary: 2 pages processed.', parseTime];
    return s;
  };

  it('once the lines reconcile, the stale parse-time warning is gone and other warnings stay', () => {
    expect(docIntDisplayWarnings(withStored([a, b], { total: 75745.75 }))).toEqual([
      'Extraction summary: 2 pages processed.',
    ]);
  });

  it('the summary counts follow the current lines (footer row healed away, lot confirmed)', () => {
    const lot = (reviewStatus: string) => [{ batchNumber: 'B1', expiryDate: null, originalExpiryText: '01/12/2029', reviewStatus, flags: [] }];
    const s = state([{ ...a, proposedLots: lot('NEEDS_CONFIRMATION') } as Line, b], { total: 75745.75 });
    s.extraction!.warnings = [
      'Some fields need review. 2 pages processed; 3 product lines extracted; 2 with batch/expiry; 2 batch/expiry values need confirmation.',
    ];
    expect(docIntDisplayWarnings(s)).toEqual([
      'Some fields need review. 2 pages processed; 2 product lines extracted; 1 with batch/expiry; 1 batch/expiry value need confirmation.',
    ]);
    (s.extraction!.lines[0] as Line & { proposedLots: unknown }).proposedLots = lot('CONFIRMED');
    expect(docIntDisplayWarnings(s)).toEqual(['Extraction summary: 2 pages processed; 2 product lines extracted; 1 with batch/expiry.']);
  });

  it('while they still differ, the live amounts are shown once, matching the Ready reason', () => {
    const s = withStored([a, b, { ...b, sourceLineNumber: 3 }], { total: 75745.75 });
    const shown = docIntDisplayWarnings(s);
    expect(shown).toEqual(['Extraction summary: 2 pages processed.', docIntTotalsMismatch(s)]);
    expect(shown.filter((w) => /add up to|do not equal/.test(w))).toHaveLength(1);
    expect(docIntelligenceWorkbench(s).actions.markReady.reason).toBe(shown[1]);
  });
});
