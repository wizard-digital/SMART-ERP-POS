import { jest, describe, expect, it } from '@jest/globals';

const findProductById = jest.fn();
const getGoodsReceiptEvents = jest.fn();
const getSaleEvents = jest.fn();
const getStockMovementEvents = jest.fn();

await jest.unstable_mockModule('./productRepository.js', () => ({
  findProductById,
}));

await jest.unstable_mockModule('./productHistoryRepository.js', () => ({
  productHistoryRepository: {
    getGoodsReceiptEvents,
    getSaleEvents,
    getStockMovementEvents,
  },
}));

const { productHistoryService } = await import('./productHistoryService.js');

describe('productHistoryService — type filter preserves full-ledger balances & valuation', () => {
  it('computes Balance, Avg Cost, and Current Valuation over the full ledger when filtering by GOODS_RECEIPT (Bonjela)', async () => {
    findProductById.mockResolvedValue({
      id: 'prod-bonjela',
      name: 'Bonjela cool mint gel 15g',
      costPrice: 28000,
    } as never);

    getGoodsReceiptEvents.mockResolvedValue([
      {
        event_date: '2026-12-03T13:38:14.000Z',
        quantity_change: 2,
        received_quantity: 2,
        unit_cost: 28000,
        total_cost: null,
        batch_number: 'BATCH-20261203-008',
        expiry_date: '2027-09-30',
        gr_id: 'gr-2',
        gr_number: 'GR-2026-1894',
        batch_status: 'ACTIVE',
        batch_remaining_qty: 1,
      },
      {
        event_date: '2026-09-21T16:38:25.000Z',
        quantity_change: 1,
        received_quantity: 1,
        unit_cost: 30000,
        total_cost: null,
        batch_number: 'BATCH-20260922-008',
        expiry_date: '2027-12-30',
        gr_id: 'gr-1',
        gr_number: 'GR-2026-1264',
        batch_status: 'DEPLETED',
        batch_remaining_qty: 0,
      },
    ] as never);

    getSaleEvents.mockResolvedValue([
      {
        event_date: '2026-12-05T10:00:00.000Z',
        quantity_change: -1,
        quantity: 1,
        unit_price: 42000,
        line_total: 42000,
        cost_price: 28000,
        sale_id: 'sale-2',
        sale_number: 'SALE-2',
      },
      {
        event_date: '2026-10-01T10:00:00.000Z',
        quantity_change: -1,
        quantity: 1,
        unit_price: 42000,
        line_total: 42000,
        cost_price: 30000,
        sale_id: 'sale-1',
        sale_number: 'SALE-1',
      },
    ] as never);

    getStockMovementEvents.mockResolvedValue([] as never);

    const result = await productHistoryService.getProductHistory('prod-bonjela', {
      type: 'GOODS_RECEIPT',
    });

    // Only GOODS_RECEIPT rows are returned for the Purchases tab
    expect(result.items).toHaveLength(2);
    expect(result.items.every((i) => i.type === 'GOODS_RECEIPT')).toBe(true);

    // 2026-12-03 receipt: prior 1 pc @ 30,000 was already sold on 2026-10-01,
    // so balance at receipt is 2 pc @ 28,000 (NOT 3 pc @ 28,666.67)
    expect(result.items[0].runningQuantity).toBe(2);
    expect(result.items[0].averageCost).toBe(28000);
    expect(result.items[0].runningValuation).toBe(56000);

    // Summary reflects the true full ledger (1 pc remaining @ 28,000, NOT 86,000)
    expect(result.summary.totalInQuantity).toBe(3);
    expect(result.summary.totalInValue).toBe(86000);
    expect(result.summary.totalOutQuantity).toBe(2);
    expect(result.summary.totalOutValue).toBe(84000);
    expect(result.summary.netQuantityChange).toBe(1);
    expect(result.summary.currentValuation).toBe(28000);
  });

  it('parses PostgreSQL NUMERIC strings for totalInValue/totalOutValue and preserves opening balance under startDate filter', async () => {
    findProductById.mockResolvedValue({
      id: 'prod-pg-strings',
      name: 'Bonjela cool mint gel 15g',
      costPrice: '28000.00',
    } as never);

    getGoodsReceiptEvents.mockResolvedValue([
      {
        event_date: '2026-12-03T13:38:14.000Z',
        quantity_change: '2.0000',
        received_quantity: '2.0000',
        unit_cost: '28000.00',
        total_cost: '56000.00',
        gr_id: 'gr-2',
        gr_number: 'GR-2026-1894',
      },
      {
        event_date: '2026-09-21T16:38:25.000Z',
        quantity_change: '1.0000',
        received_quantity: '1.0000',
        unit_cost: '30000.00',
        total_cost: '30000.00',
        gr_id: 'gr-1',
        gr_number: 'GR-2026-1264',
      },
    ] as never);

    getSaleEvents.mockResolvedValue([
      {
        event_date: '2026-12-05T10:00:00.000Z',
        quantity_change: '-1.0000',
        quantity: '1.0000',
        unit_price: '42000.00',
        line_total: '42000.00',
        cost_price: '28000.00',
        sale_id: 'sale-2',
        sale_number: 'SALE-2',
      },
    ] as never);

    getStockMovementEvents.mockResolvedValue([
      {
        event_date: '2026-11-01T09:00:00.000Z',
        type: 'ADJUSTMENT_IN',
        quantity_change: '1.0000',
        unit_cost: '26000.00',
        movement_id: 'mv-1',
      },
    ] as never);

    const result = await productHistoryService.getProductHistory('prod-pg-strings', {
      startDate: '2026-12-01',
    });

    // Only December events displayed (sale + Dec GR), but opening balance carried forward (1 @ 30k + 1 @ 26k = 2 @ 28k)
    expect(result.items).toHaveLength(2);
    // Dec 3 receipt: 2 opening (56k) + 2 received (56k) = 4 pc @ 28,000 = 112,000
    expect(result.items[1].runningQuantity).toBe(4);
    expect(result.items[1].averageCost).toBe(28000);
    expect(result.items[1].runningValuation).toBe(112000);
    // Dec 5 sale: 3 pc left @ 28,000 = 84,000
    expect(result.items[0].runningQuantity).toBe(3);
    expect(result.items[0].runningValuation).toBe(84000);

    // PG NUMERIC strings never collapse to 0
    expect(result.summary.totalInValue).toBe(112000);
    expect(result.summary.totalOutValue).toBe(42000);
    expect(result.summary.currentValuation).toBe(84000);
  });

  it('hides other cashiers’ SALE cards and sale-value totals when ownSalesOnlyUserId is set', async () => {
    findProductById.mockResolvedValue({
      id: 'prod-own-sales',
      name: 'Abchlor',
      costPrice: 2000,
    } as never);

    getGoodsReceiptEvents.mockResolvedValue([
      {
        event_date: '2026-12-01T10:00:00.000Z',
        quantity_change: 4,
        received_quantity: 4,
        unit_cost: 2000,
        total_cost: 8000,
        gr_id: 'gr-1',
        gr_number: 'GR-1',
      },
    ] as never);

    getSaleEvents.mockResolvedValue([
      {
        event_date: '2026-12-02T10:00:00.000Z',
        quantity_change: -1,
        quantity: 1,
        unit_price: 4200,
        line_total: 4200,
        cost_price: 2000,
        sale_id: 'sale-own',
        sale_number: 'SALE-OWN',
        sold_by: 'user-steward',
        sold_by_name: 'Steward Proof',
      },
      {
        event_date: '2026-12-03T10:00:00.000Z',
        quantity_change: -1,
        quantity: 1,
        unit_price: 4200,
        line_total: 4200,
        cost_price: 2000,
        sale_id: 'sale-other',
        sale_number: 'SALE-OTHER',
        sold_by: 'user-admin',
        sold_by_name: 'System Administrator',
      },
    ] as never);

    getStockMovementEvents.mockResolvedValue([] as never);

    const result = await productHistoryService.getProductHistory('prod-own-sales', {
      ownSalesOnlyUserId: 'user-steward',
    });

    const saleNumbers = result.items
      .filter((item) => item.type === 'SALE')
      .map((item) => item.reference?.saleNumber);
    expect(saleNumbers).toEqual(['SALE-OWN']);
    expect(result.items.some((item) => item.reference?.soldByName === 'System Administrator')).toBe(
      false,
    );
    expect(result.summary.totalOutQuantity).toBe(2);
    expect(result.summary.totalOutValue).toBe(4200);
    expect(result.summary.netQuantityChange).toBe(2);
    expect(result.items[0].type).toBe('SALE');
    expect(result.items[0].runningQuantity).toBe(3);
  });
});
