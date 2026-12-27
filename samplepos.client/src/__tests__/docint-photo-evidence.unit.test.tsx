import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  docIntDisplayWarnings,
  docIntReviewBlocker,
  isReadyForAdapter,
  resolveDocIntCorrection,
  type DocIntelligenceState,
} from '@shared/domain/documentIntelligenceSsot';
import { docIntelligenceWorkbench } from '@shared/domain/documentIntelligenceWorkflowSsot';
import { basisLabel, highlightRegions, photoLineEvidence } from '../pages/inventory/docIntPhotoEvidence';
import { PdfPageHighlight, SourceHighlightImage } from '../pages/inventory/DocIntPhotoReview';
import { DocIntFieldReviewList } from '../pages/inventory/DocIntFieldReview';
import { docIntFieldReviews } from '@shared/domain/documentIntelligenceFieldReview';
import { DOCINT_LIST_POLL_MS, docIntListRowProcessing } from '../pages/inventory/docIntListPolling';

const poly = (x: number, y: number) => [
  { x, y },
  { x: x + 10, y },
  { x: x + 10, y: y + 5 },
  { x, y: y + 5 },
];
const cell = (basis: string, x: number, marks: string[] = [], originalText: string | null = '2.00') => ({
  basis,
  originalText: basis === 'derived' ? null : originalText,
  marks,
  polygon: poly(x, 40),
});

function photoLine(status: 'confirmed' | 'review', extra: Record<string, unknown> = {}) {
  return {
    sourceLineNumber: 10,
    description: 'Canditral 1x4',
    quantity: 2,
    unitPrice: 7000,
    lineTotal: 14000,
    raw: {
      photoTable: {
        status,
        page: 1,
        photo: { width: 574, height: 1020 },
        reasons: status === 'review' ? ['qty unreadable under a handwritten stroke; 2 computed from the other two'] : [],
        notes: ['handwritten stroke across the line; not treated as a deletion'],
        description: { text: 'Canditral 1x4', originalText: 'Canditral 1x4', marks: ['m27'], polygon: poly(5, 40) },
        quantity: cell(status === 'review' ? 'derived' : 'read', 20, ['m29']),
        unitPrice: cell('read', 40, ['m29'], '7,000.00'),
        lineTotal: cell('read', 60),
        marks: [
          { id: 'm29', kind: 'handwritten-stroke', why: 'crosses printed text (70% of its length)', polygon: poly(18, 38), path: [] },
          { id: 'm27', kind: 'handwritten-stroke', why: 'short line', polygon: poly(2, 38), path: [] },
        ],
      },
    },
    ...extra,
  };
}

function state(lines: unknown[], warnings: string[] = []): DocIntelligenceState {
  return {
    status: 'NEEDS_REVIEW',
    classification: 'SUPPLIER_INVOICE',
    extraction: { providerId: 'image-ocr', extractedAt: 'x', warnings, header: { total: 14000 }, lines },
    matching: {
      supplier: { supplierId: 's1' },
      lines: [{ sourceLineNumber: 10, status: 'MATCHED_MANUAL', localProductId: 'p1', candidates: [] }],
    },
    corrections: [],
  } as unknown as DocIntelligenceState;
}

function verifiedLine(line: ReturnType<typeof photoLine>) {
  const fieldVerifications = Object.fromEntries(
    docIntFieldReviews(line as never).filter((f) => f.required && f.canVerify).map((f) => [
      f.key,
      { value: f.snapshot, verifiedBy: 'u1', verifiedAt: '2026-12-27T00:00:00Z', basis: f.basis, decision: 'verified' },
    ]),
  );
  return { ...line, fieldVerifications, reviewConfirmed: true };
}

function renderFields(line: unknown, lineNo = 10) {
  return renderToStaticMarkup(
    <DocIntFieldReviewList
      fields={docIntFieldReviews(line as never)}
      lineNo={lineNo}
      isDisabled={() => false}
      onShow={vi.fn()}
      onVerify={vi.fn()}
      onCorrect={async () => true}
      onEditLots={vi.fn()}
    />,
  );
}

describe('photo line evidence (review screen)', () => {
  it('reads basis, OCR text, crossing marks and the photo size from the stored evidence', () => {
    const ev = photoLineEvidence(photoLine('review') as never)!;
    expect(ev).toMatchObject({ status: 'review', needsConfirm: true, confirmed: false, photo: { width: 574, height: 1020 } });
    expect(ev.values.map((v) => [v.field, v.basis, v.originalText, v.crossed])).toEqual([
      ['description', 'read', 'Canditral 1x4', true],
      ['quantity', 'computed', null, true],
      ['unitPrice', 'read', '7,000.00', true],
      ['lineTotal', 'read', '2.00', false],
    ]);
    expect(basisLabel(ev.values[1]!)).toBe('computed — not printed clearly; crossed by a handwritten stroke');
    expect(basisLabel(ev.values[3]!)).toBe('read');
    expect(photoLineEvidence({ raw: {} } as never)).toBeNull();
    expect(photoLineEvidence({ raw: { photoTable: { status: 'weird' } } } as never)).toBeNull();
  });

  it('highlights the chosen value on top, the rest of the line lightly, and the crossing marks', () => {
    const ev = photoLineEvidence(photoLine('review') as never)!;
    const regions = highlightRegions(ev, 'quantity');
    expect(regions.at(-1)).toMatchObject({ key: 'quantity', tone: 'selected' });
    expect(regions.filter((r) => r.tone === 'selected')).toHaveLength(1);
    expect(regions.filter((r) => r.tone === 'line').map((r) => r.key)).toEqual(['description', 'unitPrice', 'lineTotal']);
    expect(regions.filter((r) => r.tone === 'mark').map((r) => r.key)).toEqual(['m29', 'm27']);
    expect(highlightRegions(ev, null).some((r) => r.tone === 'selected')).toBe(false);
  });

  it('expanded line shows calculated values and independent confirmation for each field', () => {
    const line = photoLine('review');
    const html = renderFields(line);
    expect(html).toContain('data-docint-basis="computed"');
    expect(html).toContain('Calculated: amount ÷ unit cost');
    expect(html).toContain('data-docint-verify="10.quantity"');
    expect(html).toContain('data-docint-verify="10.description"');
    expect(html).not.toContain('Values match the page');
    expect(html).not.toContain('qty unreadable under a handwritten stroke');

    const q = docIntFieldReviews(line as never).find((f) => f.key === 'quantity')!;
    const partial = renderFields({
      ...line,
      fieldVerifications: { quantity: { value: q.snapshot, verifiedBy: 'u1', verifiedAt: 'x', basis: q.basis, decision: 'verified' } },
    });
    expect(partial).toContain('data-docint-field="quantity" data-docint-field-state="verified"');
    expect(partial).toContain('data-docint-field="description" data-docint-field-state="unresolved"');
    expect(partial).not.toContain('data-docint-verify="10.quantity"');
    expect(partial).toContain('data-docint-verify="10.description"');
  });

  it('scanned PDF line: unit, batch and expiry carry their own basis and region, on the page they were read from', () => {
    const line = photoLine('review');
    Object.assign(line.raw.photoTable, {
      page: 2,
      unit: { basis: 'read', originalText: 'Pcs', marks: [], polygon: poly(30, 40) },
      batch: { basis: 'conflict', originalText: 'B12', marks: [], polygon: poly(5, 50) },
      expiry: { basis: 'unreadable', originalText: null, marks: [], polygon: poly(5, 55) },
    });
    const ev = photoLineEvidence(line as never)!;
    expect(ev.page).toBe(2);
    expect(ev.values.map((v) => [v.field, v.basis])).toEqual([
      ['description', 'read'],
      ['quantity', 'computed'],
      ['unit', 'read'],
      ['unitPrice', 'read'],
      ['lineTotal', 'read'],
      ['batch', 'conflict'],
      ['expiry', 'unreadable'],
    ]);
    expect(highlightRegions(ev, 'batch').at(-1)).toMatchObject({ key: 'batch', tone: 'selected' });
    const html = renderFields({ ...line, uom: 'Pcs', proposedLots: [{ batchNumber: 'B12', expiryDate: null, flags: ['UNREADABLE'] }] }, 30);
    expect(html).not.toContain('Values match the page');
    expect(html).toContain('data-docint-verify="30.batch"');
    expect(html).toContain('data-docint-field="expiry"');
    expect(photoLineEvidence(photoLine('review') as never)!.page).toBe(1);

    Object.assign(line.raw.photoTable, { expiry: { basis: 'ambiguous', originalText: '01/12/2029', marks: [], polygon: poly(5, 55) } });
    const open = photoLineEvidence(line as never)!.values.find((v) => v.field === 'expiry')!;
    expect(open.basis).toBe('ambiguous');
    expect(basisLabel(open)).toBe('read as 01/12/2029; day and month could be either way round');
  });

  it('PDF page view waits for the rendered page before drawing anything', () => {
    const ev = photoLineEvidence(photoLine('review') as never)!;
    const html = renderToStaticMarkup(
      <PdfPageHighlight
        loadPage={() => new Promise(() => {})}
        page={2}
        alt="bill page 2"
        evidence={ev}
        field="quantity"
        caption="Line 10"
        onShowWholeDocument={vi.fn()}
      />,
    );
    expect(html).toContain('data-docint-pdf-page="2"');
    expect(html).toContain('Loading page 2');
    expect(html).toContain('Show whole document');
    expect(html).not.toContain('<img');
  });

  it('photo shows no overlay until its pixel size is known to match the reading', () => {
    const ev = photoLineEvidence(photoLine('review') as never)!;
    const html = renderToStaticMarkup(<SourceHighlightImage src="blob:x" alt="bill" evidence={ev} field="quantity" caption="Line 10" />);
    expect(html).toContain('<img');
    expect(html).toContain('image-orientation:none');
    expect(html).not.toContain('<svg');
  });
});

describe('photo review gate (shared rules the screen and the server both use)', () => {
  it('blocks ready until the review line is confirmed; then the banner drops its reader note', () => {
    const note = 'Line 10 (Canditral 1x4): qty unreadable under a handwritten stroke; 2 computed from the other two';
    const open = state([photoLine('review')], [note]);
    expect(docIntReviewBlocker(open)).toMatch(/^Line 10: values read from the photo/);
    expect(isReadyForAdapter(open)).toBe(false);
    expect(docIntelligenceWorkbench(open).actions.markReady).toMatchObject({ allowed: false, reason: expect.stringMatching(/^Line 10: values read/) });
    expect(docIntDisplayWarnings(open)).toEqual([note, expect.stringMatching(/^Line 10: values read from the photo/)]);

    const legacy = state([photoLine('review', { reviewConfirmed: true })], [note]);
    expect(docIntReviewBlocker(legacy)).toMatch(/^Line 10:/);
    expect(isReadyForAdapter(legacy)).toBe(false);

    const done = state([verifiedLine(photoLine('review'))], [note]);
    expect(docIntReviewBlocker(done)).toBeNull();
    expect(isReadyForAdapter(done)).toBe(true);
    expect(docIntDisplayWarnings(done)).toEqual([]);
  });

  it('requires description review independently of correct quantities and amounts', () => {
    for (const [description, confidence] of [
      ['Dexamethasone 10410', 41],
      ['Heligo Kit 1x/', 85],
      ['Clindamycin 30m!', 80],
    ] as const) {
      const line = photoLine('confirmed', { description });
      Object.assign(line.raw.photoTable.description, {
        text: description,
        candidates: [{ text: description, confidence }],
      });
      const fields = docIntFieldReviews(line as never);
      expect(fields.filter((f) => f.unresolved).map((f) => f.key)).toEqual(['description']);
      expect(docIntReviewBlocker(state([line]))).toMatch(/^Line 10:/);
      const done = verifiedLine(line);
      expect(docIntReviewBlocker(state([done]))).toBeNull();
      expect(isReadyForAdapter(state([done]))).toBe(true);
    }

    const clear = photoLine('confirmed');
    Object.assign(clear.raw.photoTable.description, {
      candidates: [{ text: 'Canditral 1x4', confidence: 92 }],
    });
    expect(docIntFieldReviews(clear as never).some((f) => f.unresolved)).toBe(false);
    expect(isReadyForAdapter(state([clear]))).toBe(true);
  });

  it('requires review when OCR readings disagree about the product description', () => {
    const cases = [
      [
        { text: 'Drez-Oint 10w', confidence: 60, source: 'suppressed' },
        { text: 'Drez-Oi', confidence: 80, source: 'page' },
      ],
      [
        { text: 'Mentho Plus Balm sam', confidence: 61, source: 'enhanced' },
        { text: 'Mentho Plus Balm sam', confidence: 61, source: 'suppressed' },
      ],
    ];
    for (const candidates of cases) {
      const line = photoLine('confirmed', { description: candidates[0]!.text });
      Object.assign(line.raw.photoTable.description, { text: candidates[0]!.text, candidates });
      expect(docIntFieldReviews(line as never).filter((f) => f.unresolved).map((f) => f.key)).toEqual(['description']);
      expect(isReadyForAdapter(state([line]))).toBe(false);
      expect(isReadyForAdapter(state([verifiedLine(line)]))).toBe(true);
    }
  });

  it('blocks conflicting batch and expiry values until each is verified', () => {
    const line = photoLine('confirmed', {
      proposedLots: [{
        batchNumber: 'ET',
        expiryDate: '2029-07-10',
        expiryPrecision: 'DAY',
        quantity: 2,
        reviewStatus: 'NEEDS_CONFIRMATION',
        flags: ['CONFLICTING'],
      }],
    });
    Object.assign(line.raw.photoTable, {
      batch: cell('conflict', 5),
      expiry: cell('conflict', 6),
    });
    const fields = docIntFieldReviews(line as never).filter((f) => f.unresolved);
    expect(fields.map((f) => f.key)).toEqual(['batch', 'expiry']);
    expect(isReadyForAdapter(state([line]))).toBe(false);

    const batch = fields[0]!;
    const partial = {
      ...line,
      fieldVerifications: {
        batch: { value: batch.snapshot, verifiedBy: 'u1', verifiedAt: 'x', basis: batch.basis, decision: 'verified' },
      },
    };
    expect(isReadyForAdapter(state([partial]))).toBe(false);
    expect(docIntFieldReviews(partial as never).filter((f) => f.unresolved).map((f) => f.key)).toEqual(['expiry']);

    const done = verifiedLine(line);
    expect(isReadyForAdapter(state([done]))).toBe(true);
    const changed = structuredClone(done) as typeof done & { proposedLots: Array<{ batchNumber: string }> };
    changed.proposedLots[0]!.batchNumber = 'B58115';
    expect(isReadyForAdapter(state([changed]))).toBe(false);

    const other = { ...photoLine('confirmed'), sourceLineNumber: 11 };
    const skipped = state([line, other]);
    (skipped.extraction!.header as { total: number }).total = 28000;
    skipped.matching!.lines[0] = { ...skipped.matching!.lines[0]!, status: 'SKIPPED', localProductId: null };
    skipped.matching!.lines.push({
      ...state([other]).matching!.lines[0]!,
      sourceLineNumber: 11,
    });
    expect(docIntReviewBlocker(skipped)).toBeNull();
    expect(isReadyForAdapter(skipped)).toBe(true);
  });

  it('photo summary counts are live: confirming moves a line from "need review" to "checked by you"', () => {
    const summary = 'Photo table: 2 line(s) read, 1 confirmed by qty × rate = amount, 1 need review. Line amounts match the printed total 28000.';
    const two = (confirmed: boolean) => {
      const s = state([confirmed ? verifiedLine(photoLine('review')) : photoLine('review'), { ...photoLine('confirmed'), sourceLineNumber: 11 }], [summary]);
      (s.extraction as { header: { total: number } }).header.total = 28000;
      return s;
    };
    expect(docIntDisplayWarnings(two(false))[0]).toBe(summary);
    expect(docIntDisplayWarnings(two(true))).toEqual([
      'Photo table: 2 line(s) read, 1 confirmed by qty × rate = amount, 0 need review, 1 checked by you. Line amounts match the printed total 28000.',
    ]);

    const broken = two(true);
    (broken.extraction!.lines[1] as { lineTotal: number }).lineTotal = 15000;
    const shown = docIntDisplayWarnings(broken);
    expect(shown[0]).not.toMatch(/match the printed total/);
    expect(shown).toEqual([
      'Photo table: 2 line(s) read, 1 confirmed by qty × rate = amount, 0 need review, 1 checked by you.',
      expect.stringMatching(/^Line 11 \(Canditral 1x4\): 2 × 7,000 = 14,000 but the line amount is 15,000/),
    ]);
    expect(docIntReviewBlocker(broken)).toMatch(/^Line 11 /);
  });

  it('confirm is a boolean correction on a line addressed by its printed number', () => {
    const lines = [{ sourceLineNumber: 10 }];
    expect(resolveDocIntCorrection('lineNo.10.reviewConfirmed', true, lines)).toMatchObject({ kind: 'line', index: 0, field: 'reviewConfirmed', value: true });
    expect(() => resolveDocIntCorrection('lineNo.10.reviewConfirmed', 'true', lines)).toThrow(/true or false/);
    expect(() => resolveDocIntCorrection('lineNo.11.reviewConfirmed', true, lines)).toThrow(/No extraction line/);
  });
});

describe('document list refresh while uploads are read', () => {
  it('polls only for statuses still being read', () => {
    expect(['UPLOADED', 'QUEUED', 'PROCESSING'].map(docIntListRowProcessing)).toEqual([true, true, true]);
    expect(['NEEDS_REVIEW', 'EXTRACTED', 'FAILED', 'READY_FOR_ADAPTER', 'CANCELLED', undefined, null].map(docIntListRowProcessing).every((v) => !v)).toBe(true);
    expect(DOCINT_LIST_POLL_MS).toBeGreaterThanOrEqual(2000);
  });
});
