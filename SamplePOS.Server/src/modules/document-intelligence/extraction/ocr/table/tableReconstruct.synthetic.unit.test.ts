/**
 * reconstructTable on a blank page with scripted OCR: the full-page passes return the words below,
 * cell crops return nothing, so every value comes from the scripted page words.
 */
import { describe, expect, it } from '@jest/globals';
import { createCanvas } from '@napi-rs/canvas';
import { IDENTITY3 } from '../geometry/homography.js';
import type { PreparedPage } from '../geometry/imageGeometry.js';
import type { OcrWord } from '../geometry/ocrWords.js';
import { headerKind, type ColumnBand, type NumericColumn } from './tableLayout.js';
import { alignColumnsByArithmetic, reconstructTable, releaseSharedValues } from './tableReconstruct.js';
import { photoTableToExtraction } from './photoTableLines.js';
import { PHOTO_TABLE_VERSION } from './photoTable.js';
import type { ColumnMap } from './columnMapping.js';

const W = 1700;
const H = 1100;
const TH = 28;

function blankPage(): PreparedPage {
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  return {
    png: c.toBuffer('image/png'),
    width: W,
    height: H,
    originalWidth: W,
    originalHeight: H,
    rotationDegrees: 0,
    skewDegrees: 0,
    scale: 1,
    toOriginal: IDENTITY3,
    steps: [],
    quality: { sharpness: 1, contrast: 1, problems: [] },
  };
}

const word = (text: string, x0: number, x1: number, y0: number, confidence = 92): OcrWord => ({ text, confidence, box: { x0, x1, y0, y1: y0 + TH } });

/** This app's invoice headings, right-aligned money, three products. */
function invoiceWords(opts: { header?: OcrWord[]; footer: OcrWord[] }): OcrWord[] {
  const header = opts.header ?? [
    word('PRODUCT/SERVICE', 100, 400, 300),
    word('Qry', 700, 760, 300, 87),
    word('UNIT', 900, 970, 300),
    word('COST', 980, 1060, 300),
    word('TOTAL', 1300, 1390, 300),
  ];
  const rows = [
    ['Paracetamol', '500mg', '2', '500.00', '1,000.00'],
    ['Amoxicillin', 'caps', '4', '250.00', '1,000.00'],
    ['Cetirizine', 'tabs', '5', '200.00', '1,000.00'],
  ].flatMap(([a, b, q, r, t], i) => {
    const y = 400 + i * 80;
    return [word(a!, 100, 300, y), word(b!, 310, 400, y), word(q!, 720, 740, y), word(r!, 960, 1060, y), word(t!, 1250, 1390, y)];
  });
  return [...header, ...rows, ...opts.footer];
}

function scriptedOcr(page: PreparedPage, byPass: { '11': OcrWord[]; '6': OcrWord[] }) {
  return async (img: Buffer, opts: { psm: '6' | '7' | '11' }) => (img === page.png && opts.psm !== '7' ? byPass[opts.psm as '6' | '11'] : []);
}

describe('table headings', () => {
  it("recognises this app's invoice headings and a one-letter QTY misread, but not a bare unit column", () => {
    expect(headerKind('PRODUCT/SERVICE')).toBe('description');
    expect(headerKind('COST')).toBe('rate');
    expect(headerKind('Unit Cost')).toBe('rate');
    expect(headerKind('TOTAL')).toBe('amount');
    expect(headerKind('Qry')).toBe('qty');
    expect(headerKind('Qtv')).toBe('qty');
    expect(headerKind('UNIT')).toBeNull();
    expect(headerKind('Qr')).toBeNull();
    expect(headerKind('Query')).toBeNull();
    expect(headerKind('Subtotal')).toBeNull();
  });
});

describe('reconstructTable — scripted page', () => {
  it('reads all three columns under Product/Service | Qty | Unit Cost | Total and takes the subtotal, flagging a later total that differs', async () => {
    const page = blankPage();
    const footer = [
      word('Subtotal', 900, 1030, 700),
      word('UGX', 1250, 1300, 700),
      word('3,000.00', 1330, 1520, 700),
      word('VAT', 900, 960, 780),
      word('540.00', 1400, 1520, 780),
      word('Total', 900, 980, 860),
      word('UGX', 1250, 1300, 860),
      word('3,540.00', 1330, 1520, 860),
      word('Paid', 900, 970, 940),
      word('3,000.00', 1330, 1520, 940),
    ];
    const words = invoiceWords({ footer });
    const t = (await reconstructTable(page, { ocr: scriptedOcr(page, { '11': words, '6': words }) as never }))!;
    expect(t).not.toBeNull();
    expect(t.columns.map((c) => c.kind)).toEqual(['description', 'qty', 'rate', 'amount']);
    expect(t.lines.map((l) => [l.description.text, l.qty.value, l.rate.value, l.amount.value])).toEqual([
      ['Paracetamol 500mg', 2, 500, 1000],
      ['Amoxicillin caps', 4, 250, 1000],
      ['Cetirizine tabs', 5, 200, 1000],
    ]);
    expect(t.lines.every((l) => l.status === 'confirmed')).toBe(true);
    expect(t.total).toMatchObject({ printed: 3000, sumOfLines: 3000, matches: true });
    // Read from the subtotal and total lines only; VAT and paid figures are not totals.
    expect([...new Set(t.total.reads.map((r) => r.value))].sort((a, b) => a - b)).toEqual([3000, 3540]);
    expect(t.warnings).toContain('The line amounts add up to 3000, but the total line reads 3540; check for tax or charges.');
  }, 60_000);

  it('takes the value both total lines agree on when one pass misreads the subtotal, without a warning', async () => {
    const page = blankPage();
    const footer = (subtotalText: string) => [
      word('Subtotal', 900, 1030, 700),
      word(subtotalText, 1330, 1520, 700),
      word('Total', 900, 980, 780),
      word('3,000.G0', 1330, 1520, 780, 86),
    ];
    const ocr = scriptedOcr(page, { '11': invoiceWords({ footer: footer('3,000.00') }), '6': invoiceWords({ footer: footer('8,000.00') }) });
    const t = (await reconstructTable(page, { ocr: ocr as never }))!;
    expect(t.total).toMatchObject({ printed: 3000, matches: true });
    expect(t.total.reads.map((r) => r.value)).toContain(8000);
    expect(t.warnings.filter((w) => /total/i.test(w))).toEqual([]);
  }, 60_000);

  it('does not fail when a numeric column has no heading; the missing column is reported and computed', async () => {
    const page = blankPage();
    const header = [word('Description', 100, 300, 300), word('Rate', 980, 1060, 300), word('Amount', 1260, 1390, 300)];
    const words = invoiceWords({ header, footer: [word('Total', 900, 980, 700), word('3,000.00', 1250, 1390, 700)] }).filter((w) => !/^\d$/.test(w.text));
    const t = (await reconstructTable(page, { ocr: scriptedOcr(page, { '11': words, '6': words }) as never }))!;
    expect(t.columns.map((c) => c.kind)).toEqual(['description', 'rate', 'amount']);
    expect(t.warnings).toContain('No "qty" column heading found.');
    expect(t.lines.map((l) => [l.qty.value, l.qty.basis, l.status])).toEqual([
      [2, 'derived', 'review'],
      [4, 'derived', 'review'],
      [5, 'derived', 'review'],
    ]);
    expect(t.lines.every((l) => Array.isArray(l.qty.marks) && l.qty.marks.length === 0)).toBe(true);
    expect(t.total).toMatchObject({ printed: 3000, matches: true });
  }, 60_000);
});

/**
 * Items with labelled Batch / Expiry lines printed under them and a "per" unit column. Two items lost
 * their first word to OCR, so they start at the label indent; one item has an unreadable fragment
 * in its attribute zone.
 */
function lotInvoiceWords(): OcrWord[] {
  const header = [
    word('Description', 100, 300, 300),
    word('Quantity', 760, 880, 300),
    word('Rate', 960, 1040, 300),
    word('per', 1100, 1150, 300),
    word('Amount', 1290, 1420, 300),
  ];
  const rows: Array<{ desc: string[]; x: number; q: string; u: string; r: string; a: string; batch: string; expiry: string | null; fragment?: string }> = [
    { desc: ['Flagyl', '400mg', 'Tab'], x: 100, q: '1', u: 'PA', r: '40,000.00', a: '40,000.00', batch: 'A835', expiry: '31-Jul-28' },
    { desc: ['Condom', '(Chocolate)'], x: 140, q: '24', u: 'PCE', r: '750.00', a: '18,000.00', batch: 'L262505202', expiry: '30-Apr-30' },
    { desc: ['Durex', 'Pleasure', 'Condoms'], x: 100, q: '5', u: 'PA', r: '7,200.00', a: '36,000.00', batch: '1002540617', expiry: '31-May-29' },
    { desc: ['Benylin', 'Flu', 'Syrup'], x: 100, q: '3', u: 'BC', r: '32,000.00', a: '96,000.00', batch: '348853', expiry: null, fragment: 'ADe28' },
    { desc: ['Condom', '1x3'], x: 140, q: '4', u: 'PA', r: '1,500.00', a: '6,000.00', batch: '24N2858', expiry: '30-Nov-29' },
  ];
  const body = rows.flatMap((row, i) => {
    const y = 400 + i * 130;
    let x = row.x;
    const desc = row.desc.map((t) => {
      const w = word(t, x, x + t.length * 16, y);
      x += t.length * 16 + 12;
      return w;
    });
    const out = [
      ...desc,
      word(row.q, 800, 830, y),
      word(row.r, 940, 1060, y),
      word(row.u, 1100, 1150, y),
      word(row.a, 1290, 1420, y),
      word('Batch:', 140, 230, y + 40),
      word(row.batch, 240, 420, y + 40),
    ];
    if (row.expiry) out.push(word('Expiry:', 140, 240, y + 75), word(row.expiry, 250, 400, y + 75));
    if (row.fragment) out.push(word(row.fragment, 460, 540, y + 75, 40));
    return out;
  });
  return [...header, ...body, word('Total', 900, 980, 1070), word('196,000.00', 1290, 1420, 1070)];
}

/**
 * Batch and expiry in their own column (code on the item's line, "exp dd/mm/yyyy" under it) and a
 * printed unit word column. `headed: false` is a continuation page with no heading row.
 */
function batchColumnWords(headed: boolean): OcrWord[] {
  const header = [
    word('#', 40, 60, 300),
    word('Item', 100, 170, 300),
    word('Batch', 700, 790, 300),
    word('/', 800, 810, 300),
    word('expiry', 820, 920, 300),
    word('Unit', 960, 1030, 300),
    word('Qty', 1120, 1170, 300),
    word('Rate', 1270, 1340, 300),
    word('Amount', 1530, 1650, 300),
  ];
  const rows = [
    { n: '1', desc: ['Dynapar', 'Tabs'], code: '2AY26001', exp: '01/12/2029', unit: 'Packet', q: '2', r: '10,500.00', a: '21,000.00' },
    { n: '2', desc: ['Safetelmi-H', '80/12.5mg', 'Tabs'], code: 'BRG08074A', exp: '31/07/2029', unit: 'Box', q: '1', r: '22,800.00', a: '22,800.00' },
    { n: '3', desc: ['Ampiclox', 'Syp', '100ml'], code: '261425', exp: '30/06/2028', unit: 'Bottle', q: '10', r: '3,400.00', a: '34,000.00' },
    { n: '4', desc: ['Syringes', '10ml'], code: '1026122', exp: '30/04/2031', unit: 'Bottle', q: '100', r: '350.00', a: '35,000.00' },
    { n: '5', desc: ['Eco', 'Check', 'HIV', 'Strips(2s)'], code: '26050601', exp: '06/05/2028', unit: 'Piece', q: '5', r: '6,500.00', a: '32,500.00' },
  ];
  const body = rows.flatMap((row, i) => {
    const y = 400 + i * 110;
    let x = 100;
    const desc = row.desc.map((t) => {
      const w = word(t, x, x + t.length * 16, y);
      x += t.length * 16 + 12;
      return w;
    });
    return [
      word(row.n, 40, 60, y),
      ...desc,
      word(row.code, 700, 700 + row.code.length * 17, y),
      word('exp', 700, 740, y + 45),
      word(row.exp, 750, 900, y + 45),
      word(row.unit, 960, 960 + row.unit.length * 16, y),
      word(row.q, 1170 - row.q.length * 16, 1170, y),
      word(row.r, 1340 - row.r.length * 15, 1340, y),
      word(row.a, 1650 - row.a.length * 15, 1650, y),
    ];
  });
  return [...(headed ? header : []), ...body, word('Total', 1300, 1380, 1000), word('145,300.00', 1500, 1650, 1000)];
}

describe('reconstructTable — batch and unit columns', () => {
  for (const headed of [true, false]) {
    it(`${headed ? 'headed page' : 'continuation page without headings'}: codes and dates stay out of the name; each row gets its own batch, expiry and unit`, async () => {
      const page = blankPage();
      const words = batchColumnWords(headed);
      const t = (await reconstructTable(page, { ocr: scriptedOcr(page, { '11': words, '6': words }) as never }))!;
      expect(t.columns.map((c) => c.kind).filter((k) => k !== 'serial')).toEqual(['description', 'batch', 'unit', 'qty', 'rate', 'amount']);
      expect(t.lines.map((l) => [l.description.text, l.qty.value, l.unit?.value, l.rate.value, l.amount.value, l.status])).toEqual([
        ['Dynapar Tabs', 2, 'PACKET', 10500, 21000, 'confirmed'],
        ['Safetelmi-H 80/12.5mg Tabs', 1, 'BOX', 22800, 22800, 'confirmed'],
        ['Ampiclox Syp 100ml', 10, 'BOTTLE', 3400, 34000, 'confirmed'],
        ['Syringes 10ml', 100, 'BOTTLE', 350, 35000, 'confirmed'],
        ['Eco Check HIV Strips(2s)', 5, 'PIECE', 6500, 32500, 'confirmed'],
      ]);
      expect(t.lines.map((l) => [l.lot?.batch?.value, l.lot?.batch?.agreed, l.lot?.expiry?.iso ?? null, l.lot?.expiry?.original, l.lot?.expiry?.ambiguous])).toEqual([
        ['2AY26001', true, null, '01/12/2029', true],
        ['BRG08074A', true, '2029-07-31', '31/07/2029', false],
        ['261425', true, '2028-06-30', '30/06/2028', false],
        ['1026122', true, '2031-04-30', '30/04/2031', false],
        ['26050601', true, null, '06/05/2028', true],
      ]);
      expect(t.total).toMatchObject({ printed: 145300, sumOfLines: 145300, matches: true });
    }, 60_000);
  }

  it('an open d/m expiry is proposed as AMBIGUOUS_DATE, never as a guessed date; disagreeing batch reads are CONFLICTING', async () => {
    const page = blankPage();
    const words = batchColumnWords(true);
    const block = words.map((w) => (w.text === 'BRG08074A' ? { ...w, text: 'BRGO8074A' } : w));
    const table = (await reconstructTable(page, { ocr: scriptedOcr(page, { '11': words, '6': block }) as never }))!;
    const outcome = {
      ok: true as const,
      version: PHOTO_TABLE_VERSION,
      geometry: { rotationDegrees: 0, skewDegrees: 0, scale: 1, steps: [], width: W, height: H, quality: page.quality },
      original: { width: W, height: H },
      table,
      ms: 0,
    };
    const ex = photoTableToExtraction(outcome, { providerId: 'p', providerVersion: '1', extractedAt: '2026-12-24T00:00:00.000Z', page: 1 });
    const [first, second, third] = ex.lines.map((l) => l.proposedLots![0]!);
    expect(first).toMatchObject({ batchNumber: '2AY26001', expiryDate: null, originalExpiryText: '01/12/2029', reviewStatus: 'NEEDS_CONFIRMATION' });
    expect(first!.flags).toContain('AMBIGUOUS_DATE');
    expect(first!.flags).not.toContain('INVALID_DATE');
    expect(second!.flags).toContain('CONFLICTING');
    expect(second!.reviewStatus).toBe('NEEDS_CONFIRMATION');
    expect(third).toMatchObject({ batchNumber: '261425', expiryDate: '2028-06-30', reviewStatus: 'EXTRACTED' });
    expect((ex.lines[0]!.raw as { photoTable: Record<string, { basis: string }> }).photoTable.expiry!.basis).toBe('ambiguous');
  }, 60_000);
});

describe('reconstructTable — item attributes and row ownership', () => {
  it('keeps Batch / Expiry lines as attributes of their own item, never as items or in the name', async () => {
    const page = blankPage();
    const words = lotInvoiceWords();
    const t = (await reconstructTable(page, { ocr: scriptedOcr(page, { '11': words, '6': words }) as never }))!;
    expect(t.lines.map((l) => [l.description.text, l.qty.value, l.unit?.value, l.rate.value, l.amount.value, l.status])).toEqual([
      ['Flagyl 400mg Tab', 1, 'PA', 40000, 40000, 'confirmed'],
      ['Condom (Chocolate)', 24, 'PCE', 750, 18000, 'confirmed'],
      ['Durex Pleasure Condoms', 5, 'PA', 7200, 36000, 'confirmed'],
      ['Benylin Flu Syrup', 3, 'BC', 32000, 96000, 'confirmed'],
      ['Condom 1x3', 4, 'PA', 1500, 6000, 'confirmed'],
    ]);
    expect(t.lines.map((l) => [l.lot?.batch?.value, l.lot?.batch?.agreed, l.lot?.expiry?.iso ?? null])).toEqual([
      ['A835', true, '2028-07-31'],
      ['L262505202', true, '2030-04-30'],
      ['1002540617', true, '2029-05-31'],
      ['348853', true, null],
      ['24N2858', true, '2029-11-30'],
    ]);
    expect(t.lines.some((l) => /batch|expiry|ADe28/i.test(l.description.text))).toBe(false);
    expect(t.total).toMatchObject({ printed: 196000, sumOfLines: 196000, matches: true });
  }, 60_000);

  it('continues page numbering, keeps the page, and proposes lots settled only where both readings agree', async () => {
    const page = blankPage();
    const words = lotInvoiceWords();
    const table = (await reconstructTable(page, { ocr: scriptedOcr(page, { '11': words, '6': words }) as never }))!;
    const outcome = {
      ok: true as const,
      version: PHOTO_TABLE_VERSION,
      geometry: { rotationDegrees: 0, skewDegrees: 0, scale: 1, steps: [], width: W, height: H, quality: page.quality },
      original: { width: W, height: H },
      table,
      ms: 0,
    };
    const ex = photoTableToExtraction(outcome, { providerId: 'p', providerVersion: '1', extractedAt: '2026-12-24T00:00:00.000Z', page: 2, lineOffset: 23 });
    expect(ex.lines.map((l) => l.sourceLineNumber)).toEqual([24, 25, 26, 27, 28]);
    expect(ex.lines.every((l) => (l.raw as { photoTable: { page: number } }).photoTable.page === 2)).toBe(true);
    expect(ex.lines.every((l) => (l.provenance ?? []).every((p) => p.pageNumber === 2 && p.fieldPath!.startsWith(`lines.${l.sourceLineNumber - 1}.`)))).toBe(true);
    expect(ex.lines[0]!.uom).toBe('PA');
    expect(ex.lines[0]!.proposedLots).toEqual([
      expect.objectContaining({ batchNumber: 'A835', expiryDate: '2028-07-31', quantity: 1, uom: 'PA', sourcePage: 2, reviewStatus: 'EXTRACTED' }),
    ]);
    // Expiry line unreadable: the lot is proposed for confirmation, its date not filled in.
    expect(ex.lines[3]!.proposedLots).toEqual([expect.objectContaining({ batchNumber: '348853', expiryDate: null, reviewStatus: 'NEEDS_CONFIRMATION' })]);
    const evidence = (ex.lines[0]!.raw as { photoTable: Record<string, { region: unknown; basis: string }> }).photoTable;
    expect(evidence.batch).toMatchObject({ value: 'A835', basis: 'read' });
    expect(evidence.expiry).toMatchObject({ value: '2028-07-31', basis: 'read' });
    expect(evidence.unit).toMatchObject({ value: 'PA', basis: 'read' });
  }, 60_000);
});

describe('alignColumnsByArithmetic', () => {
  const band = (kind: NumericColumn, x0: number): ColumnBand & { kind: NumericColumn } => ({ kind, x0, x1: x0 + 100, header: null });
  const bands = [band('qty', 800), band('rate', 950), band('amount', 1250)];
  const lines = [100, 200, 300, 400, 500, 600].map((y) => ({ y }));
  const q = [2, 3, 4, 5, 6, 7];
  const r = [10, 20, 30, 40, 50, 60];
  const tok = (v: number, y: number, money = true) => word(money ? v.toFixed(2) : String(v), 0, 40, y - TH / 2);

  it('moves value columns one row when that makes qty × rate = amount hold on clearly more rows', () => {
    // Rate and amount of each row are printed a row higher than its qty (a tilted page).
    const passTokens = new Map<NumericColumn, Array<{ pass: string; tokens: OcrWord[] }>>([
      ['qty', [{ pass: 'page-psm11', tokens: lines.map((l, i) => tok(q[i]!, l.y, false)) }]],
      ['rate', [{ pass: 'page-psm11', tokens: lines.map((l, i) => tok(r[i]!, l.y - 100)) }]],
      ['amount', [{ pass: 'page-psm11', tokens: lines.map((l, i) => tok(q[i]! * r[i]!, l.y - 100)) }]],
    ]);
    const maps = new Map<NumericColumn, ColumnMap>(bands.map((b) => [b.kind, { a: 0, b: 1 }]));
    const warning = alignColumnsByArithmetic(lines, bands, maps, passTokens, 100);
    expect(warning).toBe('Value columns realigned so qty × rate = amount holds on 6 rows instead of 0: rate up one row, amount up one row.');
    expect([maps.get('qty')!.a, maps.get('rate')!.a, maps.get('amount')!.a]).toEqual([0, -100, -100]);
  });

  it('keeps the geometric fit when the numbers do not clearly favour another alignment', () => {
    const passTokens = new Map<NumericColumn, Array<{ pass: string; tokens: OcrWord[] }>>([
      ['qty', [{ pass: 'page-psm11', tokens: lines.map((l, i) => tok(q[i]!, l.y, false)) }]],
      ['rate', [{ pass: 'page-psm11', tokens: lines.map((l, i) => tok(r[i]!, l.y)) }]],
      ['amount', [{ pass: 'page-psm11', tokens: lines.map((l, i) => tok(q[i]! * r[i]!, l.y)) }]],
    ]);
    const maps = new Map<NumericColumn, ColumnMap>(bands.map((b) => [b.kind, { a: 0, b: 1 }]));
    expect(alignColumnsByArithmetic(lines, bands, maps, passTokens, 100)).toBeNull();
    expect([...maps.values()].every((m) => m.a === 0)).toBe(true);
  });
});

describe('releaseSharedValues', () => {
  const box = (y: number) => ({ x0: 1290, y0: y - 14, x1: 1420, y1: y + 14 });
  const cell = (value: number, cellY: number, readY: number) => ({
    value,
    basis: 'read',
    box: box(cellY),
    reads: [{ value, text: String(value), confidence: 90, source: 'page-psm11', box: box(readY) }],
  });
  const line = (index: number, amount: ReturnType<typeof cell>) =>
    ({ index, qty: { value: null, reads: [] }, rate: { value: null, reads: [] }, amount, status: 'confirmed', reasons: [] as string[] }) as never;

  it('lets one printed value belong to one line: the nearer line keeps it, the other goes to review', () => {
    const near = line(13, cell(40000, 2400, 2405)) as { status: string; reasons: string[] };
    const far = line(12, cell(40000, 2340, 2405)) as { status: string; reasons: string[] };
    releaseSharedValues([far, near] as never);
    expect(near.status).toBe('confirmed');
    expect(far.status).toBe('review');
    expect(far.reasons).toEqual(['amount 40000 is the same printed value as line 13']);
  });

  it('leaves equal amounts printed on different rows alone', () => {
    const a = line(1, cell(7500, 400, 400)) as { status: string };
    const b = line(2, cell(7500, 530, 530)) as { status: string };
    releaseSharedValues([a, b] as never);
    expect([a.status, b.status]).toEqual(['confirmed', 'confirmed']);
  });
});
