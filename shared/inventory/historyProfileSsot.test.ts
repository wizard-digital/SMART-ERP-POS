import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HISTORY_PROFILE,
  filterMovementTypesByProfile,
  isProductHistoryTypeVisible,
  resolveHistoryProfile,
} from './historyProfileSsot.js';

describe('historyProfileSsot', () => {
  it('defaults to RETAIL with sales visible', () => {
    const r = resolveHistoryProfile(undefined);
    expect(r.profile).toBe(DEFAULT_HISTORY_PROFILE);
    expect(r.salesVisible).toBe(true);
    expect(isProductHistoryTypeVisible('SALE', r)).toBe(true);
  });

  it('DISTRIBUTION hides sale and keeps disbursement', () => {
    const r = resolveHistoryProfile('DISTRIBUTION');
    expect(r.salesVisible).toBe(false);
    expect(r.disbursementsVisible).toBe(true);
    expect(isProductHistoryTypeVisible('SALE', r)).toBe(false);
    expect(isProductHistoryTypeVisible('GOODS_ISSUE', r)).toBe(true);
    expect(filterMovementTypesByProfile(['SALE', 'GOODS_ISSUE', 'TRANSFER_IN'], r)).toEqual([
      'GOODS_ISSUE',
      'TRANSFER_IN',
    ]);
  });

  it('CUSTOM uses provided families', () => {
    const r = resolveHistoryProfile('CUSTOM', ['purchases', 'sales']);
    expect(r.families).toEqual(['purchases', 'sales']);
    expect(r.disbursementsVisible).toBe(false);
    expect(r.salesVisible).toBe(true);
  });
});
