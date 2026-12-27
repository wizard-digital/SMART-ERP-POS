import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../utils/api', () => ({ default: { get: vi.fn() } }));

import {
  resolvePosCartSellingPrice,
  normalizePosCartLineUoms,
  normalizePosUomPricing,
} from '../utils/posCartLine';
import {
  getCachedCatalog,
  setCachedCatalog,
  type CachedProduct,
} from '../services/offlineCatalogService';

const base = {
  uomId: 'pc',
  name: 'PC',
  conversionFactor: 1,
  price: 300,
  cost: 150,
  isDefault: true,
  priceIsOverridden: false,
  computedPrice: 300,
};

const legacyPacket = {
  uomId: 'pkt',
  name: 'PACKET',
  conversionFactor: 100,
  price: 0,
  cost: 0,
  isDefault: false,
  priceIsOverridden: true,
  computedPrice: 30000,
};

function cart(packet = legacyPacket) {
  return {
    id: 'trap',
    quantity: 2,
    unitPrice: 0,
    costPrice: 0,
    baseCost: 150,
    selectedUomId: 'pkt',
    availableUoms: [base, packet],
  };
}

describe('POS blank unit price overrides', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, String(v)); },
      removeItem: (k: string) => { data.delete(k); },
      clear: () => data.clear(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([0, '0', '0.00', '', null, undefined])(
    'calculates the automatic unit price when the legacy override is %s',
    (price) => {
      const unit = { ...legacyPacket, price: price as unknown as number };
      expect(resolvePosCartSellingPrice([base, unit], 'pkt', {
        finalPrice: 300,
        basePrice: 300,
        appliedRule: { scope: 'base' },
      })).toMatchObject({ price: 30000, priceIsOverridden: false });
    },
  );

  it('normalizes previously cached catalog prices, costs, and override flags', () => {
    const product: CachedProduct = {
      id: 'trap',
      name: 'Trap tabs',
      sku: 'TRAP',
      barcode: '',
      sellingPrice: 300,
      costPrice: 150,
      isTaxable: false,
      taxRate: 0,
      stockOnHand: 500,
      uoms: [base, legacyPacket],
    };
    setCachedCatalog([product]);
    const cached = getCachedCatalog()[0];
    expect(cached.uoms[1]).toMatchObject({
      price: 30000,
      cost: 15000,
      priceIsOverridden: false,
    });
    expect(normalizePosUomPricing(cached.uoms[1], 300, 150)).toBe(cached.uoms[1]);
    expect(resolvePosCartSellingPrice(cached.uoms, 'pkt', {
      finalPrice: 300,
      basePrice: 300,
      appliedRule: { scope: 'base' },
    }).price).toBe(30000);
  });

  it('clears a stale override flag even when no base price is available', () => {
    const unit = { ...legacyPacket, computedPrice: 0 };
    expect(normalizePosUomPricing(unit, 0, 0).priceIsOverridden).toBe(false);
  });

  it('repairs a restored cart and remains stable when restored again', () => {
    const original = cart();
    const restored = normalizePosCartLineUoms(original);
    expect(restored).toMatchObject({
      quantity: 2,
      unitPrice: 30000,
      costPrice: 15000,
      subtotal: 60000,
    });
    expect(restored.availableUoms[1]).toMatchObject({
      price: 30000,
      cost: 15000,
      priceIsOverridden: false,
    });
    expect(normalizePosCartLineUoms(restored)).toBe(restored);
    expect(original.availableUoms[1].price).toBe(0);
  });

  it('preserves existing customer prices and manual cashier prices', () => {
    const customer = { ...cart(), unitPrice: 27000, costPrice: 15000 };
    expect(normalizePosCartLineUoms(customer).unitPrice).toBe(27000);

    const manual = { ...cart(), unitPriceManuallySet: true };
    expect(normalizePosCartLineUoms(manual).unitPrice).toBe(0);
  });

  it('preserves explicit custom prices as the selling price', () => {
    const custom = { ...legacyPacket, price: 28000, cost: 15000 };
    expect(normalizePosUomPricing(custom, 300, 150)).toBe(custom);
    const line = { ...cart(custom), unitPrice: 28000, costPrice: 15000 };
    expect(normalizePosCartLineUoms(line)).toBe(line);
    expect(resolvePosCartSellingPrice(line.availableUoms, 'pkt', {
      finalPrice: 300,
      basePrice: 300,
      appliedRule: { scope: 'base' },
    })).toMatchObject({
      price: 28000,
      computedPrice: 30000,
      priceIsOverridden: true,
    });
  });
});
