import { describe, expect, it } from 'vitest';
import { sellingPriceListCreatePayload } from '../utils/sellingPriceListCreate';

describe('selling price list create form', () => {
  it('rejects empty or whitespace code and name', () => {
    expect(sellingPriceListCreatePayload('', '')).toBeNull();
    expect(sellingPriceListCreatePayload('   ', 'Trade')).toBeNull();
    expect(sellingPriceListCreatePayload('TRADE', '  ')).toBeNull();
  });

  it('trims a valid code and name before submit', () => {
    expect(sellingPriceListCreatePayload('  TRADE  ', '  Trade  ')).toEqual({
      code: 'TRADE',
      name: 'Trade',
    });
  });
});
