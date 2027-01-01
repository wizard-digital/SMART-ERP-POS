import { describe, expect, it } from 'vitest';
import { sellingPriceListItemPayload } from '../utils/sellingPriceListItem';

describe('selling price list item form', () => {
  it('rejects a missing product or a blank unit price', () => {
    expect(sellingPriceListItemPayload({
      productId: 'prod-1',
      uomId: '',
      unitPrice: '',
    })).toBeNull();
    expect(sellingPriceListItemPayload({
      productId: 'prod-1',
      uomId: '',
      unitPrice: '   ',
    })).toBeNull();
    expect(sellingPriceListItemPayload({
      productId: null,
      uomId: '',
      unitPrice: '3000',
    })).toBeNull();
  });

  it('rejects a non-numeric or negative unit price', () => {
    expect(sellingPriceListItemPayload({
      productId: 'prod-1',
      uomId: '',
      unitPrice: 'abc',
    })).toBeNull();
    expect(sellingPriceListItemPayload({
      productId: 'prod-1',
      uomId: '',
      unitPrice: '-1',
    })).toBeNull();
  });

  it('accepts an explicit zero or a trimmed positive price', () => {
    expect(sellingPriceListItemPayload({
      productId: 'prod-1',
      uomId: '',
      unitPrice: '0',
    })).toEqual({ productId: 'prod-1', uomId: null, unitPrice: 0 });
    expect(sellingPriceListItemPayload({
      productId: 'prod-1',
      uomId: '  uom-1  ',
      unitPrice: '  3000  ',
    })).toEqual({ productId: 'prod-1', uomId: 'uom-1', unitPrice: 3000 });
  });
});
