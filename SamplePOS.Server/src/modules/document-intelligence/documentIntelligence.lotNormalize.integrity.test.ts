/**
 * Proposed-lot normalizer integrity — no duplicate rows, no quantity inflation, idempotent.
 * Regression for the "Batch / expiry from document" rows multiplying on every open/merge.
 */
import { describe, expect, it } from '@jest/globals';
import {
  docIntLotReviewDraft,
  emptyProposedLot,
  normalizeLineProposedLots,
  normalizeProposedLots,
  normalizeStateProposedLots,
  proposedLotQuantityAllocation,
  splitLinesByProposedLots,
  uniqueSourceLineNumbers,
} from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import { attachTallyCodeExpiryLots } from './extraction/pdfEmbeddedTextParsers.js';
import { associateOcrLotsToProductLines } from './extraction/hybridPdfLotEnrichment.js';
import { PurchaseOrderBusinessRules } from '../../middleware/businessRules.js';

const expiryLot = (over: Partial<DocIntelligenceProposedLot> = {}) =>
  emptyProposedLot({
    expiryDate: '2027-07-02',
    expiryPrecision: 'DAY',
    originalExpiryText: '02/07/2027',
    reviewStatus: 'EXTRACTED',
    fieldConfidence: 0.8,
    ...over,
  });

const oracure = (lots: DocIntelligenceProposedLot[]): DocIntelligenceExtractedLine => ({
  sourceLineNumber: 1,
  supplierProductCode: '241786',
  description: 'Oracure Gel 15gm',
  quantity: 3,
  uom: 'PCS',
  proposedLots: lots,
});

describe('normalizeProposedLots', () => {
  it('collapses the production Oracure repeat (N identical expiry rows, qty 3 each) to one lot of qty 3', () => {
    const repeated = Array.from({ length: 6 }, () => expiryLot({ quantity: 3 }));
    const out = normalizeLineProposedLots(oracure(repeated));
    expect(out.proposedLots).toHaveLength(1);
    expect(out.proposedLots![0].quantity).toBe(3);
    expect(out.proposedLots![0].expiryDate).toBe('2027-07-02');
    expect(out.proposedLots![0].flags).not.toContain('QUANTITY_UNCONFIRMED');
  });

  it('Tally batch row (no dates) + repeated expiry-only rows collapse into ONE lot: batch + expiry, qty 3', () => {
    const tallyBatch = emptyProposedLot({ batchNumber: '241786', reviewStatus: 'EXTRACTED' });
    const out = normalizeLineProposedLots(oracure([tallyBatch, expiryLot(), tallyBatch, expiryLot()]));
    expect(out.proposedLots).toHaveLength(1);
    expect(out.proposedLots![0]).toMatchObject({ batchNumber: '241786', expiryDate: '2027-07-02', quantity: 3 });
  });

  it('two batches without dates + one expiry-only row: expiry is not guessed onto either batch', () => {
    const out = normalizeProposedLots(
      [
        emptyProposedLot({ batchNumber: 'A', quantity: 1, reviewStatus: 'EXTRACTED' }),
        emptyProposedLot({ batchNumber: 'B', quantity: 2, reviewStatus: 'EXTRACTED' }),
        expiryLot(),
      ],
      { quantity: 3 },
    );
    expect(out.filter((l) => l.batchNumber).every((l) => !l.expiryDate)).toBe(true);
    expect(out).toHaveLength(3);
    expect(out.every((l) => l.flags.includes('QUANTITY_UNCONFIRMED'))).toBe(true);
  });

  it('absorbs a batch-less lot into the batched lot with the same expiry', () => {
    const out = normalizeProposedLots([expiryLot({ batchNumber: 'B1' }), expiryLot()], { quantity: 3 });
    expect(out).toHaveLength(1);
    expect(out[0].batchNumber).toBe('B1');
    expect(out[0].quantity).toBe(3);
  });

  it('merges same batch (case-insensitive) and fills missing expiry from the duplicate', () => {
    const out = normalizeProposedLots(
      [emptyProposedLot({ batchNumber: 'b1', reviewStatus: 'EXTRACTED' }), expiryLot({ batchNumber: 'B1' })],
      { quantity: 3 },
    );
    expect(out).toHaveLength(1);
    expect(out[0].expiryDate).toBe('2027-07-02');
  });

  it('same batch with different expiries stays separate and is flagged CONFLICTING', () => {
    const out = normalizeProposedLots(
      [
        expiryLot({ batchNumber: 'B1', quantity: 1 }),
        expiryLot({ batchNumber: 'B1', quantity: 2, expiryDate: '2028-01-01', originalExpiryText: '01/01/2028' }),
      ],
      { quantity: 3 },
    );
    expect(out).toHaveLength(2);
    for (const l of out) {
      expect(l.flags).toContain('CONFLICTING');
      expect(l.reviewStatus).toBe('NEEDS_CONFIRMATION');
    }
  });

  it('multi-lot with quantities summing to line qty is balanced and unflagged', () => {
    const out = normalizeProposedLots(
      [expiryLot({ batchNumber: 'A', quantity: 1 }), expiryLot({ batchNumber: 'B', quantity: 2 })],
      { quantity: 3 },
    );
    expect(out.map((l) => l.quantity)).toEqual([1, 2]);
    expect(out.every((l) => !l.flags.includes('QUANTITY_UNCONFIRMED'))).toBe(true);
    expect(proposedLotQuantityAllocation(3, out).balanced).toBe(true);
  });

  it('multi-lot with missing or over-summing quantities is flagged QUANTITY_UNCONFIRMED (never defaulted to line qty)', () => {
    const missing = normalizeProposedLots(
      [expiryLot({ batchNumber: 'A' }), expiryLot({ batchNumber: 'B' })],
      { quantity: 3 },
    );
    expect(missing.map((l) => l.quantity)).toEqual([null, null]);
    expect(missing.every((l) => l.flags.includes('QUANTITY_UNCONFIRMED'))).toBe(true);
    expect(missing.every((l) => l.reviewStatus === 'NEEDS_CONFIRMATION')).toBe(true);

    const over = normalizeProposedLots(
      [expiryLot({ batchNumber: 'A', quantity: 3 }), expiryLot({ batchNumber: 'B', quantity: 3 })],
      { quantity: 3 },
    );
    expect(proposedLotQuantityAllocation(3, over)).toMatchObject({ balanced: false, reason: 'SUM_MISMATCH', lotTotal: 6 });
    expect(over.every((l) => l.flags.includes('QUANTITY_UNCONFIRMED'))).toBe(true);
  });

  it('clears QUANTITY_UNCONFIRMED once quantities are fixed, without clearing other review reasons', () => {
    const flagged = normalizeProposedLots(
      [expiryLot({ batchNumber: 'A' }), expiryLot({ batchNumber: 'B', flags: ['EXPIRED'] })],
      { quantity: 3 },
    );
    const fixed = normalizeProposedLots(
      [{ ...flagged[0], quantity: 1 }, { ...flagged[1], quantity: 2 }],
      { quantity: 3 },
    );
    expect(fixed[0].flags).not.toContain('QUANTITY_UNCONFIRMED');
    expect(fixed[0].reviewStatus).toBe('EXTRACTED');
    expect(fixed[1].reviewStatus).toBe('NEEDS_CONFIRMATION');
  });

  it('drops lots with no signal and is idempotent', () => {
    const input = oracure([
      emptyProposedLot(),
      expiryLot({ batchNumber: 'A', quantity: 1 }),
      expiryLot({ batchNumber: 'B' }),
      expiryLot({ batchNumber: 'a' }),
      emptyProposedLot({ batchNumber: '241786' }),
    ]);
    const once = normalizeLineProposedLots(input);
    const twice = normalizeLineProposedLots(once);
    expect(twice).toEqual(once);
    expect(once.proposedLots!.map((l) => l.batchNumber)).toEqual(['A', 'B', '241786']);
  });

  it('leaves lines without proposedLots untouched', () => {
    const line: DocIntelligenceExtractedLine = { sourceLineNumber: 1, quantity: 2 };
    expect(normalizeLineProposedLots(line)).toBe(line);
  });
});

/**
 * Simulates the production loop: server get() repair → client review → auto-save → get() …
 * Before the fix each round added one more qty-3 expiry row (1, 2, 3, 4, 5, 6 rows).
 */
function simulateOpenSaveRounds(rounds: number, start: DocIntelligenceExtractedLine) {
  let stored = start;
  const rowsPerRound: number[] = [];
  let autoSaves = 0;
  for (let r = 0; r < rounds; r++) {
    // Server: get() → ensureLotFieldsCurrent → tally repair (normalized).
    stored = attachTallyCodeExpiryLots([stored], '2026-12-17')[0];
    // Client: review block derives draft + auto-save proposal from server lots.
    const review = docIntLotReviewDraft({
      lots: stored.proposedLots ?? [],
      lineQuantity: stored.quantity,
      lineUom: stored.uom,
      supplierProductCode: stored.supplierProductCode,
      productTracksExpiry: true,
      documentExpiryAuto: '2027-07-02',
    });
    if (review.autoSaveLots) {
      autoSaves += 1;
      // Server: correct() → normalized persist.
      stored = normalizeLineProposedLots({ ...stored, proposedLots: review.autoSaveLots });
    }
    rowsPerRound.push(stored.proposedLots?.length ?? 0);
  }
  return { stored, rowsPerRound, autoSaves };
}

describe('open → auto-save loop (production Oracure Gel repeat)', () => {
  it('Tally batch + document expiry: ONE row with batch 241786 + expiry, qty 3, stable over 6 opens', () => {
    const { stored, rowsPerRound, autoSaves } = simulateOpenSaveRounds(
      6,
      oracure([expiryLot({ quantity: 3 })]),
    );
    expect(rowsPerRound).toEqual([1, 1, 1, 1, 1, 1]);
    expect(stored.proposedLots![0]).toMatchObject({
      quantity: 3,
      expiryDate: '2027-07-02',
      batchNumber: '241786',
    });
    expect(autoSaves).toBe(0);
  });

  it('already-corrupted stored doc (6 repeated rows + echo rows) heals to 1 with batch and stays stable', () => {
    const corrupted = oracure([
      emptyProposedLot({ batchNumber: '241786', reviewStatus: 'EXTRACTED' }),
      ...Array.from({ length: 6 }, () => expiryLot({ quantity: 3 })),
    ]);
    const { stored, rowsPerRound, autoSaves } = simulateOpenSaveRounds(4, corrupted);
    expect(rowsPerRound).toEqual([1, 1, 1, 1]);
    expect(stored.proposedLots![0]).toMatchObject({ batchNumber: '241786', expiryDate: '2027-07-02', quantity: 3 });
    expect(autoSaves).toBe(0);
  });

  it('no lots on document: batch from Tally code, expiry auto-filled once, then nothing', () => {
    const { stored, rowsPerRound, autoSaves } = simulateOpenSaveRounds(5, oracure([]));
    expect(stored.proposedLots![0]).toMatchObject({ batchNumber: '241786', expiryDate: '2027-07-02', quantity: 3 });
    expect(rowsPerRound).toEqual([1, 1, 1, 1, 1]);
    expect(autoSaves).toBe(1);
  });

  it('auto-fill keeps a MONTH-precision lot expiry as-is (no invented day)', () => {
    const review = docIntLotReviewDraft({
      lots: [
        emptyProposedLot({
          batchNumber: 'B1',
          expiryDate: '2027-08-31',
          expiryPrecision: 'MONTH',
          originalExpiryText: 'AUG 2027',
          reviewStatus: 'NEEDS_CONFIRMATION',
        }),
      ],
      lineQuantity: 3,
      productTracksExpiry: true,
      documentExpiryAuto: null,
    });
    expect(review.draft[0].expiryPrecision).toBe('MONTH');
    expect(review.autoSaveLots).toBeNull();
  });
});

describe('repeated OCR association (hybrid heal on every open)', () => {
  it('associating the same OCR batch-less lots N times never adds rows', () => {
    const ocr: DocIntelligenceExtractedLine[] = [
      { sourceLineNumber: 1, description: 'Oracure Gel 15gm', quantity: 3, proposedLots: [expiryLot({ quantity: 3 })] },
    ];
    let lines: DocIntelligenceExtractedLine[] = [oracure([])];
    const counts: number[] = [];
    for (let i = 0; i < 5; i++) {
      lines = associateOcrLotsToProductLines(lines, ocr, '2026-12-17');
      counts.push(lines[0].proposedLots?.length ?? 0);
    }
    expect(counts).toEqual([1, 1, 1, 1, 1]);
    expect(lines[0].proposedLots![0].quantity).toBe(3);
  });
});

describe('PurchaseOrderBusinessRules.allocateGRReceiptSplits', () => {
  const row = (receivedQuantity: number, over: Partial<{ poItemId: string | null; isFullLineBonus: boolean }> = {}) => ({
    poItemId: 'poi-1',
    orderedQuantity: 3,
    alreadyReceivedOnPo: 0,
    receivedQuantity,
    isFullLineBonus: false,
    ...over,
  });

  it('several rows for one PO line never bill more than the open quantity', () => {
    const splits = PurchaseOrderBusinessRules.allocateGRReceiptSplits([row(3), row(3), row(3)]);
    expect(splits.map((s) => s.billableQty)).toEqual([3, 0, 0]);
    expect(splits.map((s) => s.bonusQty)).toEqual([0, 3, 3]);
    expect(splits.reduce((s, x) => s + x.billableQty, 0)).toBe(3);
  });

  it('partial rows share the open quantity exactly (decimal-safe)', () => {
    const splits = PurchaseOrderBusinessRules.allocateGRReceiptSplits([
      { ...row(0.1), orderedQuantity: 0.3 },
      { ...row(0.2), orderedQuantity: 0.3 },
      { ...row(0.1), orderedQuantity: 0.3 },
    ]);
    expect(splits.map((s) => s.billableQty)).toEqual([0.1, 0.2, 0]);
    expect(splits.map((s) => s.bonusQty)).toEqual([0, 0, 0.1]);
  });

  it('respects quantity already received on earlier GRs and independent PO lines', () => {
    const splits = PurchaseOrderBusinessRules.allocateGRReceiptSplits([
      { ...row(2), alreadyReceivedOnPo: 2 },
      row(2, { poItemId: 'poi-2' }),
      row(1, { poItemId: null }),
      row(5, { isFullLineBonus: true }),
    ]);
    expect(splits[0]).toMatchObject({ billableQty: 1, bonusQty: 1, openQty: 1 });
    expect(splits[1]).toMatchObject({ billableQty: 2, bonusQty: 0 });
    expect(splits[2]).toMatchObject({ billableQty: 1, bonusQty: 0 });
    expect(splits[3]).toMatchObject({ billableQty: 0, bonusQty: 5 });
  });

  it('single row matches the legacy per-item split', () => {
    const legacy = PurchaseOrderBusinessRules.splitGRReceiptQuantities(10, 4, 8, false);
    const [next] = PurchaseOrderBusinessRules.allocateGRReceiptSplits([
      { poItemId: 'x', orderedQuantity: 10, alreadyReceivedOnPo: 4, receivedQuantity: 8, isFullLineBonus: false },
    ]);
    expect(next).toEqual(legacy);
  });
});

describe('splitLinesByProposedLots', () => {
  it('splits only balanced multi-lot lines; total quantity is preserved', () => {
    const lines = splitLinesByProposedLots([
      oracure([expiryLot({ batchNumber: 'A', quantity: 1 }), expiryLot({ batchNumber: 'B', quantity: 2 })]),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines.reduce((s, l) => s + Number(l.quantity), 0)).toBe(3);
  });

  it('does not split (or inflate) when lot quantities are unconfirmed', () => {
    const lines = splitLinesByProposedLots([
      oracure([expiryLot({ batchNumber: 'A' }), expiryLot({ batchNumber: 'B' })]),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(3);
  });

  it('repeated identical lots collapse before split — no 3×3 inflation', () => {
    const lines = splitLinesByProposedLots([oracure([expiryLot({ quantity: 3 }), expiryLot({ quantity: 3 }), expiryLot({ quantity: 3 })])]);
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(3);
  });
});

describe('normalizeProposedLots — OCR batch misread (er.pdf Ablept / Manix)', () => {
  const line = (code: string, lots: DocIntelligenceProposedLot[]) => ({
    sourceLineNumber: 6,
    supplierProductCode: code,
    description: 'Ablept 300mg 30s',
    quantity: 2,
    uom: 'Pkt',
    proposedLots: lots,
  });
  const batchOnly = (batchNumber: string) => emptyProposedLot({ batchNumber, reviewStatus: 'EXTRACTED' });
  const dated = (batchNumber: string, expiryDate = '2029-05-31') =>
    emptyProposedLot({
      batchNumber,
      expiryDate,
      originalExpiryText: expiryDate,
      expiryPrecision: 'DAY',
      manufacturingDate: '2026-11-25',
      originalMfgText: '25-Nov-2026',
      reviewStatus: 'EXTRACTED',
    });
  const view = (lots: DocIntelligenceProposedLot[]) =>
    lots.map((l) => [l.batchNumber, l.manufacturingDate, l.expiryDate, l.quantity, l.flags.includes('CONFLICTING')]);

  it('merges the batch-only selectable-text lot with its OCR-misread dated copy and keeps the code text', () => {
    for (const [code, misread] of [['Gcdh0061', 'Gedh0061'], ['Wtl5013', 'Wt15013'], ['B2508030', '82508O30']]) {
      const forward = normalizeLineProposedLots(line(code, [batchOnly(code), dated(misread)]));
      const reverse = normalizeLineProposedLots(line(code, [dated(misread), batchOnly(code)]));
      expect(view(forward.proposedLots!)).toEqual([[code, '2026-11-25', '2029-05-31', 2, false]]);
      expect(view(reverse.proposedLots!)).toEqual([[code, '2026-11-25', '2029-05-31', 2, false]]);
      expect(normalizeLineProposedLots(forward)).toEqual(forward);
    }
  });

  it('never merges two dated lots that differ only by look-alike characters', () => {
    const out = normalizeProposedLots([dated('Gcdh0061', '2029-05-31'), dated('Gedh0061', '2029-05-31')], line('X', []));
    expect(out.map((l) => l.batchNumber)).toEqual(['Gcdh0061', 'Gedh0061']);
  });

  it('never merges look-alike batches whose dates disagree, nor genuinely different batches', () => {
    const conflicting = normalizeProposedLots(
      [{ ...batchOnly('Gcdh0061'), expiryDate: '2028-01-31', originalExpiryText: '2028-01-31', expiryPrecision: 'DAY' }, dated('Gedh0061')],
      line('Gcdh0061', []),
    );
    expect(conflicting.map((l) => l.batchNumber)).toEqual(['Gcdh0061', 'Gedh0061']);
    const different = normalizeProposedLots([batchOnly('Gcdh0061'), dated('Gcdh0062')], line('Gcdh0061', []));
    expect(different.map((l) => l.batchNumber)).toEqual(['Gcdh0061', 'Gcdh0062']);
  });
});

describe('line identity — unique sourceLineNumber', () => {
  const ln = (n: number, description: string): DocIntelligenceExtractedLine => ({
    sourceLineNumber: n,
    description,
    quantity: 1,
    uom: 'PCS',
  });
  // er.pdf shape: text layer numbers 1..80 sequentially; OCR recovers 3 rows with printed SL 49/62/65.
  const erShape = (): DocIntelligenceExtractedLine[] => [
    ...Array.from({ length: 80 }, (_, i) => ln(i + 1, `Text line ${i + 1}`)),
    ln(49, 'Myo-Chiro'),
    ln(62, 'Artesunate 60mg'),
    ln(65, 'Artesunate 30mg'),
  ];
  const numbers = (lines: DocIntelligenceExtractedLine[]) => lines.map((l) => l.sourceLineNumber);

  it('gives the er.pdf recovered rows the next free numbers and leaves every existing number alone', () => {
    const input = erShape();
    const { lines, changed } = uniqueSourceLineNumbers(input);
    expect(changed).toBe(true);
    expect(lines).toHaveLength(83);
    expect(new Set(numbers(lines)).size).toBe(83);
    expect(numbers(lines).slice(0, 80)).toEqual(numbers(input).slice(0, 80));
    expect(lines.slice(80).map((l) => [l.sourceLineNumber, l.description])).toEqual([
      [81, 'Myo-Chiro'],
      [82, 'Artesunate 60mg'],
      [83, 'Artesunate 30mg'],
    ]);
    expect(lines.slice(0, 80)).toEqual(input.slice(0, 80));
    expect(numbers(input).filter((n) => n === 49)).toHaveLength(2);
  });

  it('is idempotent and returns unique input untouched', () => {
    const once = uniqueSourceLineNumbers(erShape()).lines;
    const twice = uniqueSourceLineNumbers(once);
    expect(twice.changed).toBe(false);
    expect(twice.lines).toEqual(once);
  });

  it('replaces invalid numbers (0, negative, fractional, NaN) with unique positive integers', () => {
    const { lines } = uniqueSourceLineNumbers([ln(3, 'a'), ln(0, 'b'), ln(-2, 'c'), ln(1.5, 'd'), ln(Number.NaN, 'e'), ln(3, 'f')]);
    expect(numbers(lines)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(numbers(lines).every((n) => Number.isInteger(n) && n > 0)).toBe(true);
  });

  it('heals a stored state: unique lines keep saved matches, collided lines are never guessed by position', () => {
    const input = erShape();
    const collided = new Set(
      input.filter((l) => input.filter((x) => x.sourceLineNumber === l.sourceLineNumber).length > 1).map((l) => l.description),
    );
    expect(collided.size).toBeGreaterThan(0);
    const extraction = { lines: input };
    const matching = {
      lines: extraction.lines.map((l) => ({
        sourceLineNumber: l.sourceLineNumber,
        status: 'MATCHED',
        localProductId: `p-${l.description}`,
      })),
    };
    const { state } = normalizeStateProposedLots({ extraction, matching } as never);
    const ext = state.extraction!.lines!;
    const match = state.matching!.lines!;
    expect(new Set(numbers(ext)).size).toBe(83);
    expect(new Set(match.map((m) => m.sourceLineNumber)).size).toBe(83);
    for (const line of ext) {
      const m = match.filter((x) => x.sourceLineNumber === line.sourceLineNumber);
      expect(m).toHaveLength(1);
      if (collided.has(line.description)) {
        expect(m[0].localProductId).toBeNull();
        expect(m[0].status).toBe('UNRESOLVED');
      } else {
        expect(m[0].localProductId).toBe(`p-${line.description}`);
      }
    }
    const again = normalizeStateProposedLots(state).state;
    expect(again.extraction).toEqual(state.extraction);
    expect(again.matching).toBe(state.matching);
  });

  it('leaves matching untouched when the numbers are already unique', () => {
    const matching = { lines: [{ sourceLineNumber: 1 }, { sourceLineNumber: 2 }] };
    const { state } = normalizeStateProposedLots({ extraction: { lines: [ln(1, 'a'), ln(2, 'b')] }, matching });
    expect(state.matching).toBe(matching);
  });
});
