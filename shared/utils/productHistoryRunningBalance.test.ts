import { describe, expect, it } from 'vitest';
import { applyProductHistoryRunningBalances } from './productHistoryRunningBalance.js';

describe('applyProductHistoryRunningBalances', () => {
  it('gives distinct running balances for two identical SALE lines (AMSTEL double-line)', () => {
    const ts = '2026-11-13T21:33:51.000Z';
    const { items, summary } = applyProductHistoryRunningBalances(
      [
        {
          eventDate: ts,
          quantityChange: -2,
          lineTotal: 6000,
          unitCost: 4166.6,
        },
        {
          eventDate: ts,
          quantityChange: -2,
          lineTotal: 6000,
          unitCost: 4166.6,
        },
        {
          eventDate: '2026-11-13T18:45:10.000Z',
          quantityChange: 22,
          totalCost: 0,
          unitCost: 0,
        },
      ],
      { fallbackUnitCost: 4166.6 },
    );

    // Newest-first UI: distinct balances (never both 18 from key collision)
    expect(items.map((i) => i.runningQuantity)).toEqual([20, 18, 22]);

    expect(summary.totalInQuantity).toBe(22);
    expect(summary.totalOutQuantity).toBe(4);
    expect(summary.netQuantityChange).toBe(18);
    expect(summary.currentValuation).toBeDefined();
  });

  it('does not collide when date|type|qty match but events are distinct', () => {
    const ts = '2026-11-13T21:33:51.000Z';
    const { items } = applyProductHistoryRunningBalances([
      { eventDate: ts, quantityChange: -2 },
      { eventDate: ts, quantityChange: -2 },
      { eventDate: '2026-11-13T10:00:00.000Z', quantityChange: 10, totalCost: 100 },
    ]);
    const qtys = items.map((i) => i.runningQuantity);
    expect(new Set(qtys).size).toBe(3);
    expect(qtys).toEqual([8, 6, 10]);
  });

  it('computes totalInValue from unitCost when totalCost is omitted (Bonjela Purchases tab)', () => {
    const { items, summary } = applyProductHistoryRunningBalances([
      { eventDate: '2026-12-05T10:00:00.000Z', quantityChange: -1, lineTotal: 42000, unitCost: 28000 },
      { eventDate: '2026-12-03T13:38:14.000Z', quantityChange: 2, unitCost: 28000 },
      { eventDate: '2026-10-01T10:00:00.000Z', quantityChange: -1, lineTotal: 42000, unitCost: 30000 },
      { eventDate: '2026-09-21T16:38:25.000Z', quantityChange: 1, unitCost: 30000 },
    ]);

    expect(summary.totalInQuantity).toBe(3);
    expect(summary.totalInValue).toBe(86000);
    expect(summary.totalOutQuantity).toBe(2);
    expect(summary.netQuantityChange).toBe(1);
    expect(summary.currentValuation).toBe(28000);
    // Newest event (2026-12-05 sale): 1 pc left @ 28,000
    expect(items[0].runningQuantity).toBe(1);
    expect(items[0].averageCost).toBe(28000);
    expect(items[0].runningValuation).toBe(28000);
  });
});
