import { describe, expect, it } from 'vitest';
import {
  catalogBaseSellingPriceForUomChange,
  isAlternativePriceListSelected,
  nextPosSelectedPriceListId,
  posCartPricingBlocksCheckout,
  posCartPricingRequestKey,
  resolvePosUomChangeUnitPrice,
} from '../utils/posMultiPriceCart';

const lists = [
  { id: 'retail', isRetail: true },
  { id: 'wholesale', isRetail: false },
];

describe('POS multi-price cart integrity', () => {
  it('keeps a cashier list when price lists refetch and the customer did not change', () => {
    const first = nextPosSelectedPriceListId({
      multiPriceEnabled: true,
      customerId: null,
      lists,
      currentId: '',
      lastCustomerKey: '',
    });
    expect(first.nextId).toBe('retail');

    const cashier = nextPosSelectedPriceListId({
      multiPriceEnabled: true,
      customerId: null,
      lists: [...lists],
      currentId: 'wholesale',
      lastCustomerKey: first.customerKey,
    });
    expect(cashier.nextId).toBe('wholesale');
  });

  it('applies the customer default when the selected customer changes', () => {
    const next = nextPosSelectedPriceListId({
      multiPriceEnabled: true,
      customerId: 'gold',
      customerDefaultPriceListId: 'wholesale',
      lists,
      currentId: 'retail',
      lastCustomerKey: '|',
    });
    expect(next.nextId).toBe('wholesale');
  });

  it('converts the current list price on UoM change and ignores the retail Box override', () => {
    expect(
      resolvePosUomChangeUnitPrice({
        currentUnitPrice: 3000,
        currentFactor: 1,
        newFactor: 1000,
        newUomCatalogPrice: 400000,
        catalogBaseSellingPrice: 4000,
        useAlternativeList: true,
      }),
    ).toBe(3000000);

    expect(
      resolvePosUomChangeUnitPrice({
        currentUnitPrice: 4000,
        currentFactor: 1,
        newFactor: 1000,
        newUomCatalogPrice: 400000,
        catalogBaseSellingPrice: 4000,
        useAlternativeList: false,
      }),
    ).toBe(400000);
  });

  it('blocks checkout until the current cart pricing request is confirmed', () => {
    const requestKey = posCartPricingRequestKey({
      customerId: null,
      itemsPricingKey: 'p:box:1',
      selectedPriceListId: 'wholesale',
      multiPriceEnabled: true,
    });
    expect(
      posCartPricingBlocksCheckout({
        hasEngineLines: true,
        requestKey,
        pricedKey: '',
        failedKey: null,
        alternativeListSelected: true,
        waitingForPriceLists: false,
      }).blocked,
    ).toBe(true);

    expect(
      posCartPricingBlocksCheckout({
        hasEngineLines: true,
        requestKey,
        pricedKey: requestKey,
        failedKey: null,
        alternativeListSelected: true,
        waitingForPriceLists: false,
      }).blocked,
    ).toBe(false);

    expect(
      posCartPricingBlocksCheckout({
        hasEngineLines: true,
        requestKey,
        pricedKey: '',
        failedKey: requestKey,
        alternativeListSelected: true,
        waitingForPriceLists: false,
      }).blocked,
    ).toBe(true);
  });

  it('treats only a non-retail selected list as alternative', () => {
    expect(isAlternativePriceListSelected(true, 'wholesale', lists)).toBe(true);
    expect(isAlternativePriceListSelected(true, 'retail', lists)).toBe(false);
    expect(isAlternativePriceListSelected(false, 'wholesale', lists)).toBe(false);
  });

  it('derives catalog base from the reference UoM when present', () => {
    expect(
      catalogBaseSellingPriceForUomChange({
        availableUoms: [
          { uomId: 'tab', isDefault: true, conversionFactor: 1, computedPrice: 4000, price: 4000 },
          { uomId: 'box', conversionFactor: 1000, computedPrice: 4000, price: 400000 },
        ],
        selectedUomId: 'tab',
        currentUnitPrice: 4000,
      }),
    ).toBe(4000);
  });
});
