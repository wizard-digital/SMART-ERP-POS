import { describe, expect, it } from '@jest/globals';
import { ProductHistoryTypeEnum } from '../../../../shared/zod/product-history.js';
import { ProductHistoryHttpQuerySchema } from './productHistoryController.js';

describe('product history HTTP query SSOT', () => {
  it('accepts GOODS_ISSUE and GOODS_ISSUE_REVERSAL (Disbursed filters)', () => {
    expect(ProductHistoryHttpQuerySchema.parse({ type: 'GOODS_ISSUE' }).type).toBe('GOODS_ISSUE');
    expect(ProductHistoryHttpQuerySchema.parse({ type: 'GOODS_ISSUE_REVERSAL' }).type).toBe(
      'GOODS_ISSUE_REVERSAL',
    );
  });

  it('accepts every ProductHistoryTypeEnum value as type=', () => {
    for (const t of ProductHistoryTypeEnum.options) {
      expect(ProductHistoryHttpQuerySchema.parse({ type: t }).type).toBe(t);
    }
  });

  it('rejects unknown movement types', () => {
    expect(() => ProductHistoryHttpQuerySchema.parse({ type: 'NOT_A_TYPE' })).toThrow(/Invalid enum/);
  });
});
