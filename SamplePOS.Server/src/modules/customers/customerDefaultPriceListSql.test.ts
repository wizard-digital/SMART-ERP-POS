import { describe, it, expect } from '@jest/globals';
import {
  applyCustomerDefaultPriceListSelect,
  customerDefaultPriceListSelectExpr,
} from './customerDefaultPriceListSql.js';

describe('customer default price list SQL', () => {
  it('selects the live column when schema 676 is present', () => {
    expect(customerDefaultPriceListSelectExpr(true)).toContain('c.default_price_list_id');
  });

  it('falls back to null when the column is missing', () => {
    expect(customerDefaultPriceListSelectExpr(false)).toBe('NULL::uuid as "defaultPriceListId"');
    const sql = applyCustomerDefaultPriceListSelect(
      'c.price_group_id as "priceGroupId",\n      c.default_price_list_id as "defaultPriceListId",\n      pg.pricing_mode',
      false,
    );
    expect(sql).toContain('NULL::uuid as "defaultPriceListId"');
    expect(sql).not.toContain('c.default_price_list_id');
  });
});
