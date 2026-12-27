import { describe, expect, it } from '@jest/globals';
import { fitColumnMap, interpolateMap, project } from './columnMapping.js';
import { moneyValues, oneDigitEditApart, quantityValues, toReads } from './numberReads.js';
import { finalizeRow, reconcileWithTotal, resolveRow, rowChoices, type RowReads } from './rowResolution.js';

const read = (value: number, confidence = 90, source = 'enh') => ({ value, text: String(value), confidence, source });

describe('numberReads', () => {
  it('reads thousands separators of either kind and keeps both meanings of a lost decimal point', () => {
    expect(moneyValues('16.000.00')).toEqual([{ value: 16000, alternate: false }]);
    expect(moneyValues('1,900.00')).toEqual([{ value: 1900, alternate: false }]);
    expect(moneyValues('.24,000.00')).toEqual([{ value: 24000, alternate: false }]);
    expect(moneyValues('200000')).toEqual([
      { value: 2000, alternate: false },
      { value: 200000, alternate: true },
    ]);
    expect(moneyValues('—')).toEqual([]);
    expect(moneyValues('6')).toEqual([]);
    expect(moneyValues('6.00')).toEqual([{ value: 6, alternate: false }]);
    expect(quantityValues('5')).toEqual([{ value: 5, alternate: false }]);
    expect(quantityValues('2.00')).toEqual([{ value: 2, alternate: false }]);
    expect(quantityValues('.')).toEqual([]);
  });

  it('one-digit edit distance on money', () => {
    expect(oneDigitEditApart(28000, 26000)).toBe(true);
    expect(oneDigitEditApart(4000, 24000)).toBe(true);
    expect(oneDigitEditApart(16000, 64000)).toBe(false);
    expect(oneDigitEditApart(5, 5)).toBe(false);
  });
});

describe('columnMapping', () => {
  const rows = Array.from({ length: 17 }, (_, i) => 494 + i * 47.25);

  it('recovers a sheared column (offset drifting down the page) and assigns every value to its own row', () => {
    const truth = { a: 70, b: 0.94 };
    const tokens = rows.map((y) => project(truth, y) + ((y * 7) % 5) - 2);
    const fit = fitColumnMap(rows, tokens, 47)!;
    expect(fit.inliers).toBe(17);
    for (const [t, r] of fit.assignment) expect(r).toBe(t);
    expect(Math.abs(fit.map.b - truth.b)).toBeLessThan(0.01);
  });

  it('missing values and stray marks do not shift the other assignments', () => {
    const truth = { a: 30, b: 0.97 };
    const kept = [0, 1, 2, 4, 5, 8, 9, 12, 15, 16];
    const tokens = kept.map((i) => project(truth, rows[i]!));
    const withNoise = [...tokens, rows[16]! + 160];
    const fit = fitColumnMap(rows, withNoise, 47)!;
    expect(fit.inliers).toBe(kept.length);
    kept.forEach((rowIdx, t) => expect(fit.assignment.get(t)).toBe(rowIdx));
    expect(fit.assignment.has(withNoise.length - 1)).toBe(false);
  });

  it('interpolates a column without its own fit between its neighbours', () => {
    const m = interpolateMap(1300, [
      { x: 400, map: { a: 0, b: 1 } },
      { x: 2200, map: { a: 60, b: 0.94 } },
    ]);
    expect(m.a).toBeCloseTo(30);
    expect(m.b).toBeCloseTo(0.97);
  });
});

describe('rowResolution', () => {
  it('does not confirm an amount that is off by cents: 3 × 8,000 is 24,000, not 24,000.09', () => {
    const off = resolveRow({ qty: [read(3)], rate: [read(8000)], amount: [read(24000.09)] });
    expect(off.status).toBe('review');
    expect(off.amount.value === 24000.09 && off.amount.basis === 'read').toBe(false);
    // Cent rounding still fits: 1.5 × 2.25 = 3.375, printed 3.38.
    expect(resolveRow({ qty: [read(1.5)], rate: [read(2.25)], amount: [read(3.38)] }).status).toBe('confirmed');
    expect(resolveRow({ qty: [read(3)], rate: [read(8000)], amount: [read(24000)] }).status).toBe('confirmed');
  });

  it('confirms a row only when qty, rate and amount were all read and agree', () => {
    const row = resolveRow({ qty: [read(5)], rate: [read(1900)], amount: [read(9500)] });
    expect(row.status).toBe('confirmed');
    expect([row.qty.value, row.rate.value, row.amount.value]).toEqual([5, 1900, 9500]);
  });

  it('picks the reading that satisfies qty × rate = amount over a conflicting one, still confirmed', () => {
    const row = resolveRow({ qty: [read(3, 52)], rate: [read(2000, 30)], amount: [read(6000, 88, 'page'), read(8000, 83, 'cell')] });
    expect(row.amount.value).toBe(6000);
    expect(row.status).toBe('confirmed');
  });

  it('does not calculate an amount from a zero-confidence price with no supporting amount', () => {
    const rate = { value: 33000007, text: '33.000.007', confidence: 0, source: 'cell-enhanced' };
    const row = resolveRow({ qty: [read(1, 14)], rate: [rate], amount: [] });
    expect(row.status).toBe('review');
    expect(row.qty.value).toBe(1);
    expect(row.rate.value).toBeNull();
    expect(row.amount.value).toBeNull();
    expect(row.rate.reads).toEqual([rate]);

    const supported = resolveRow({ qty: [read(2, 90)], rate: [read(3500, 41)], amount: [] });
    expect(supported.amount).toMatchObject({ value: 7000, basis: 'derived' });
    expect(supported.status).toBe('review');
  });

  it('derives an unreadable qty but sends the row to review', () => {
    const row = resolveRow({ qty: [], rate: [read(4600)], amount: [read(46000)] });
    expect(row.qty).toMatchObject({ value: 10, basis: 'derived' });
    expect(row.status).toBe('review');
  });

  it('a derived qty is whole; a fractional qty needs a reading', () => {
    for (const [rate, amount] of [[6000, 2000], [7900, 14000], [3000, 1000], [4600, 46000], [333, 1000]]) {
      const row = resolveRow({ qty: [], rate: [read(rate!)], amount: [read(amount!)] });
      if (row.qty.value != null) expect(Number.isInteger(row.qty.value)).toBe(true);
      expect(row.status).toBe('review');
    }
    const read25 = resolveRow({ qty: [read(2.5)], rate: [read(1000)], amount: [read(2500)] });
    expect(read25).toMatchObject({ status: 'confirmed', qty: { value: 2.5 } });
  });

  it('never derives a qty that only approximately fits (14000 / 7900)', () => {
    const row = resolveRow({ qty: [], rate: [read(7900, 47), read(7000, 30, 'sup')], amount: [read(14000)] });
    expect(row.qty.value).toBe(2);
    expect(row.rate.value).toBe(7000);
    expect(row.status).toBe('review');
  });

  it('repairs the weaker reading of a one-digit slip, only in review, keeping the original as evidence', () => {
    const row = resolveRow({ qty: [read(5, 80)], rate: [read(5200, 90)], amount: [read(28000, 40)] });
    expect(row.amount).toMatchObject({ value: 26000, basis: 'corrected' });
    expect(row.amount.reads.map((r) => r.value)).toContain(28000);
    expect(row.status).toBe('review');
    const other = resolveRow({ qty: [read(5, 80)], rate: [read(5200, 40)], amount: [read(28000, 90)] });
    expect(other.rate).toMatchObject({ value: 5600, basis: 'corrected' });
    expect(other.status).toBe('review');
  });

  it('never invents numbers: nothing read means nothing filled in', () => {
    const row = resolveRow({ qty: [], rate: [], amount: [read(14000)] });
    expect(row.qty.value).toBeNull();
    expect(row.rate.value).toBeNull();
    expect(row.amount.value).toBe(14000);
    expect(row.status).toBe('review');
  });

  it('a confident qty misread against agreeing rate and amount is shown as read, in review — no value invented', () => {
    const row = resolveRow({ qty: [read(4, 94)], rate: [read(16000, 92)], amount: [read(16000, 88)] });
    expect(row.status).toBe('review');
    expect([row.qty.value, row.rate.value, row.amount.value]).toEqual([4, 16000, 16000]);
    expect(row.qty.basis).toBe('conflict');
  });

  it('the printed total chooses a one-digit repair across rows, and the changed row stays in review', () => {
    const rows: RowReads[] = [
      { qty: [read(5, 80)], rate: [read(5200, 30), read(5200, 30, 'sup')], amount: [read(28000, 30)] },
      { qty: [read(2)], rate: [read(1000)], amount: [read(2000)] },
    ];
    const withChoices = rows.map((r) => ({ reads: r, choices: rowChoices(r) }));
    const picks = reconcileWithTotal(withChoices, 28000)!;
    expect(picks).not.toBeNull();
    const first = finalizeRow(rows[0]!, withChoices[0]!.choices, picks[0]!, ['chosen to match the printed total']);
    expect([first.qty.value, first.rate.value, first.amount.value]).toEqual([5, 5200, 26000]);
    expect(first.status).toBe('review');
    expect(picks[1]!.values).toEqual({ qty: 2, rate: 1000, amount: 2000 });
  });

  it('a row with no interpretation contributes its read amount to the total check', () => {
    const rows: RowReads[] = [
      { qty: [read(4, 94)], rate: [read(16000, 92)], amount: [read(16000, 88)] },
      { qty: [read(2)], rate: [read(1000)], amount: [read(2000)] },
    ];
    const picks = reconcileWithTotal(rows.map((r) => ({ reads: r, choices: rowChoices(r) })), 18000)!;
    expect(picks[0]).toBeNull();
    expect(picks[1]!.values.amount).toBe(2000);
  });

  it('no combination reaching the total returns null instead of forcing one', () => {
    const rows: RowReads[] = [{ qty: [read(2)], rate: [read(1000)], amount: [read(2000)] }];
    expect(reconcileWithTotal(rows.map((r) => ({ reads: r, choices: rowChoices(r) })), 999999)).toBeNull();
  });

  it('toReads keeps the source text and marks secondary meanings', () => {
    expect(toReads('200000', 18, 'cell', 'money')).toEqual([
      { value: 2000, text: '200000', confidence: 18, source: 'cell', alternate: undefined },
      { value: 200000, text: '200000', confidence: 18, source: 'cell', alternate: true },
    ]);
  });
});
