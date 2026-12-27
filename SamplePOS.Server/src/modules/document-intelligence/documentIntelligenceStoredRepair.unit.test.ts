import { describe, expect, it } from '@jest/globals';
import type { DocIntelligenceState } from '../../../../shared/domain/documentIntelligenceSsot.js';
import {
  docIntClearUnsupportedMoney,
  docIntStoredRepairPlan,
} from './documentIntelligenceStoredRepair.js';

function fixture(): DocIntelligenceState {
  return {
    status: 'NEEDS_REVIEW',
    corrections: [],
    extraction: {
      header: { supplierName: 'SALUD PHARMACY LIMITED 1-Jul-26' },
      lines: [
        {
          sourceLineNumber: 1,
          description: 'Ruby Flow A2',
          quantity: 1,
          unitPrice: 33000007,
          lineTotal: 33000007,
          raw: {
            photoTable: {
              status: 'review',
              reasons: ['amount unreadable; 33000007 computed from the other two'],
              unitPrice: {
                basis: 'read',
                value: 33000007,
                reads: [{ text: '33.000.007', value: 33000007, confidence: 0 }],
              },
              lineTotal: { basis: 'derived', value: 33000007, reads: [] },
            },
          },
        },
      ],
    },
    matching: {
      lines: [
        {
          sourceLineNumber: 1,
          status: 'MATCHED_MAPPING',
          localProductId: 'a3',
          matchedOn: 'MAPPING',
          candidates: [{ productId: 'a3', name: 'Ruby Flow A3' }],
        },
      ],
    },
  } as unknown as DocIntelligenceState;
}

describe('repair of previously stored review documents', () => {
  it('clears unsupported money, preserves OCR evidence, and is idempotent', () => {
    const state = fixture();
    expect(docIntStoredRepairPlan(state)).toEqual({
      money: [0],
      matches: [1],
      supplierName: 'SALUD PHARMACY LIMITED',
    });
    const original = state.extraction!.lines[0]!;
    const cleared = docIntClearUnsupportedMoney(original);
    expect(cleared.unitPrice).toBeNull();
    expect(cleared.lineTotal).toBeNull();
    expect(cleared.quantity).toBe(1);
    expect(original.lineTotal).toBe(33000007);
    const photo = cleared.raw!.photoTable as { status: string; unitPrice: { reads: unknown[] } };
    expect(photo.status).toBe('review');
    expect(photo.unitPrice.reads).toHaveLength(1);
    state.extraction!.lines[0] = cleared;
    expect(docIntStoredRepairPlan(state).money).toEqual([]);
  });

  it('preserves operator decisions', () => {
    const state = fixture();
    state.corrections = [
      { path: 'header.supplierName', previousValue: null, newValue: 'x', correctedBy: 'u', correctedAt: 'x' },
      { path: 'lineNo.1.unitPrice', previousValue: null, newValue: 1, correctedBy: 'u', correctedAt: 'x' },
    ];
    state.matching!.lines[0]!.status = 'MATCHED_MANUAL';
    expect(docIntStoredRepairPlan(state)).toEqual({ money: [], matches: [], supplierName: null });
  });

  it.each(['COMMITTED', 'CANCELLED', 'PROCESSING'] as const)('does not change %s documents', (status) => {
    const state = fixture();
    state.status = status;
    expect(docIntStoredRepairPlan(state)).toEqual({ money: [], matches: [], supplierName: null });
  });

  it('does not change documents linked to a purchase order', () => {
    const state = fixture();
    state.linkedBusiness = { purchaseOrderId: 'po' };
    expect(docIntStoredRepairPlan(state)).toEqual({ money: [], matches: [], supplierName: null });
  });
});
