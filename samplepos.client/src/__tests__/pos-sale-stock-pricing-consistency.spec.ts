import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../utils/api', () => ({ default: { get: vi.fn() } }));

import apiClient from '../utils/api';
import {
  applySellingPriceToPosUoms,
  resolvePosCartSellingPrice,
} from '../utils/posCartLine';
import {
  applyCompletedSaleToLocalStock,
  getCachedCatalog,
  getCatalogSaleBaseQuantity,
  getLocalStock,
  setCachedCatalog,
  setLocalStock,
  syncProductCatalog,
  decrementLocalStock,
  POS_CATALOG_SYNCED_EVENT,
  type CachedProduct,
} from '../services/offlineCatalogService';
import { appendEvent, markSynced, type PosOfflineEvent } from '../lib/offlineEventJournal';
import { resolveSellingUomPrice } from '@shared/utils/uom-pricing';

const units = [
  { uomId: '11111111-1111-4111-8111-111111111111', name: 'PC', conversionFactor: 1, price: 3000, cost: 1000, isDefault: true, priceIsOverridden: false, computedPrice: 3000 },
  { uomId: '22222222-2222-4222-8222-222222222222', name: 'PACKET', conversionFactor: 10, price: 30000, cost: 10000, isDefault: false, priceIsOverridden: false, computedPrice: 30000 },
  { uomId: '33333333-3333-4333-8333-333333333333', name: 'BOX', conversionFactor: 20, price: 55000, cost: 20000, isDefault: false, priceIsOverridden: true, computedPrice: 60000 },
];

const engine = (scope: string, finalPrice = 3000, ruleType: string | null = null, ruleValue: number | null = null) => ({
  finalPrice,
  basePrice: 3000,
  appliedRule: { scope, ruleType, ruleValue },
});

function product(stock = 122): CachedProduct {
  return {
    id: 'trap',
    name: 'Trap tabs',
    sku: 'TRAP',
    barcode: '',
    sellingPrice: 3000,
    costPrice: 1000,
    isTaxable: false,
    taxRate: 0,
    stockOnHand: stock,
    productType: 'inventory',
    uoms: units.map((u) => ({ ...u })),
  };
}

function catalogResponse(stock: number) {
  return {
    data: {
      data: [{
        product_id: 'trap',
        product_name: 'Trap tabs',
        selling_price: '3000',
        average_cost: '1000',
        total_stock: String(stock),
        product_type: 'inventory',
        uoms: units,
      }],
    },
  };
}

const get = vi.mocked(apiClient.get);

function mockServer(stock: number) {
  get.mockImplementation(async (url: string) => {
    if (url === '/inventory/pos/catalog') return catalogResponse(stock) as never;
    return { data: {} } as never;
  });
}

describe('POS selling unit prices', () => {
  it('uses automatic conversion for blank and zero overrides', () => {
    for (const priceOverride of [null, 0, '0', '']) {
      expect(resolveSellingUomPrice({
        conversionFactor: 10,
        priceOverride,
        catalogBasePrice: 3000,
        engine: engine('base'),
      })).toMatchObject({ price: 30000, priceIsOverridden: false });
    }
  });

  it('preserves an explicit unit price through repeated repricing', () => {
    const server = resolveSellingUomPrice({
      uomId: units[2].uomId,
      conversionFactor: 20,
      priceOverride: 55000,
      catalogBasePrice: 3000,
      engine: engine('base'),
    });
    let current = units.map((u) => ({ ...u }));
    for (let i = 0; i < 3; i++) {
      const resolved = resolvePosCartSellingPrice(current, units[2].uomId, {
        ...engine('base'),
        sellingUom: server,
      });
      expect(resolved.price).toBe(55000);
      current = applySellingPriceToPosUoms(current, units[2].uomId, resolved)!;
    }
    expect(current[2].price).toBe(55000);
    expect(resolvePosCartSellingPrice(units, units[2].uomId, engine('base')).price).toBe(55000);
    expect(resolvePosCartSellingPrice(units, units[1].uomId, engine('base')).price).toBe(30000);
  });

  it('uses the server value when the cached cart is stale', () => {
    const server = resolveSellingUomPrice({
      uomId: units[2].uomId,
      conversionFactor: 20,
      priceOverride: null,
      catalogBasePrice: 3000,
      engine: engine('base'),
    });
    const resolved = resolvePosCartSellingPrice(units, units[2].uomId, {
      ...engine('base'),
      sellingUom: server,
    });
    const updated = applySellingPriceToPosUoms(units, units[2].uomId, resolved)!;
    expect(resolved.price).toBe(60000);
    expect(updated[2]).toMatchObject({ price: 60000, priceIsOverridden: false });
  });

  it('keeps at-cost and fixed pricing and applies percentage discounts to the unit price', () => {
    const input = { conversionFactor: 20, priceOverride: 55000, catalogBasePrice: 3000 };
    expect(resolveSellingUomPrice({ ...input, engine: engine('at_cost', 1000) }).price).toBe(20000);
    expect(resolveSellingUomPrice({ ...input, engine: engine('tier', 2500, 'tier') }).price).toBe(50000);
    expect(resolveSellingUomPrice({ ...input, engine: engine('product', 2400, 'fixed', 2400) }).price).toBe(48000);
    expect(resolveSellingUomPrice({ ...input, engine: engine('product', 2700, 'discount', 10) }).price).toBe(49500);
    expect(resolveSellingUomPrice({ ...input, engine: engine('group_discount', 2700, 'group_discount', 0.1) }).price).toBe(49500);
    expect(resolveSellingUomPrice({ ...input, engine: engine('formula', 3200, 'formula') }).price).toBe(55000);
  });

  it('rounds decimal unit prices to cents', () => {
    expect(resolveSellingUomPrice({
      conversionFactor: 3,
      catalogBasePrice: '10.335',
      engine: engine('base', 10.34),
    }).price).toBe(31.01);
  });
});

describe('POS stock after sales', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, String(v)); },
      removeItem: (k: string) => { data.delete(k); },
      clear: () => data.clear(),
    });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('navigator', { onLine: true });
    localStorage.setItem('rbac_permissions', JSON.stringify(['pos.read']));
    setCachedCatalog([product()]);
    setLocalStock({ trap: 122 });
    get.mockReset();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('converts mixed selling units into base stock units', () => {
    const lines = [
      { productId: 'trap', quantity: 2, uomId: units[1].uomId },
      { productId: 'trap', quantity: 1, uomId: units[2].uomId },
      { productId: 'trap', quantity: 3, uom: 'PC' },
      { productId: 'trap', quantity: 0.5, uom: 'pkt' },
    ];
    expect(lines.map((l) => getCatalogSaleBaseQuantity(l))).toEqual([20, 20, 3, 5]);
  });

  it('updates both stock caches immediately and applies each sale only once', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const listener = vi.fn();
    window.addEventListener(POS_CATALOG_SYNCED_EVENT, listener);
    const result = {
      sale: { id: 'sale-1' },
      stockDeductions: [
        { productId: 'trap', quantity: 10 },
        { productId: 'trap', quantity: 20 },
      ],
    };
    await applyCompletedSaleToLocalStock(result, []);
    await applyCompletedSaleToLocalStock(result, []);
    expect(getLocalStock().trap).toBe(92);
    expect(getCachedCatalog()[0].stockOnHand).toBe(92);
    expect(listener).toHaveBeenCalledTimes(1);

    await applyCompletedSaleToLocalStock({ sale: { id: 'sale-2' }, stockDeductions: [] }, [
      { productId: 'trap', quantity: 1, productType: 'service' },
    ]);
    expect(getLocalStock().trap).toBe(92);
  });

  it('reconciles with authoritative server stock after the sale', async () => {
    mockServer(100);
    await applyCompletedSaleToLocalStock(
      { sale: { id: 'sale-3' } },
      [{ productId: 'trap', quantity: 2, uomId: units[1].uomId }],
    );
    expect(getLocalStock().trap).toBe(100);
    expect(getCachedCatalog()[0].stockOnHand).toBe(100);
  });

  it('keeps the local deduction when the server refresh fails', async () => {
    get.mockRejectedValue(new Error('network'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await applyCompletedSaleToLocalStock(
      { sale: { id: 'sale-4' }, stockDeductions: [{ productId: 'trap', quantity: 10 }] },
      [],
    );
    expect(getLocalStock().trap).toBe(112);
    expect(getCachedCatalog()[0].stockOnHand).toBe(112);
    spy.mockRestore();
  });

  it('does not let a catalog request started before the sale restore old stock', async () => {
    let release!: (value: unknown) => void;
    let calls = 0;
    get.mockImplementation(async (url: string) => {
      if (url !== '/inventory/pos/catalog') return { data: {} } as never;
      calls++;
      if (calls === 1) {
        return await new Promise<unknown>((resolve) => { release = resolve; }) as never;
      }
      return catalogResponse(112) as never;
    });

    const oldSync = syncProductCatalog();
    const afterSale = applyCompletedSaleToLocalStock(
      { sale: { id: 'sale-5' }, stockDeductions: [{ productId: 'trap', quantity: 10 }] },
      [],
    );
    expect(getLocalStock().trap).toBe(112);
    release(catalogResponse(122));
    await oldSync;
    await afterSale;
    expect(getLocalStock().trap).toBe(112);
    expect(getCachedCatalog()[0].stockOnHand).toBe(112);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('preserves unsynced offline deductions during a catalog refresh', async () => {
    const event = {
      eventType: 'SALE_COMPLETED',
      key: 'offline-consistency-1',
      orderId: 'offline-order-1',
      offlineId: 'OFFLINE-1',
      lines: [],
      payments: [],
      subtotal: 0,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: 0,
      stockDeductions: [{ productId: 'trap', quantity: 20 }],
      ts: Date.now(),
    } as PosOfflineEvent;
    decrementLocalStock('trap', 20);
    appendEvent(event);

    mockServer(122);
    await syncProductCatalog();
    expect(getLocalStock().trap).toBe(102);

    markSynced(event.key);
    mockServer(102);
    await syncProductCatalog();
    expect(getLocalStock().trap).toBe(102);
    expect(getCachedCatalog()[0].stockOnHand).toBe(102);
  });
});
