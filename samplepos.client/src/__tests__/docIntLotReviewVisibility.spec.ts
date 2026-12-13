import { describe, expect, it } from 'vitest';
import { docIntLotReviewVisibility } from '@shared/domain/documentIntelligenceLotSsot';

describe('Document Intelligence — conditional batch/expiry UI', () => {
  it('does not show empty batch/expiry forms when nothing was detected', () => {
    const v = docIntLotReviewVisibility([]);
    expect(v.showDetectedLots).toBe(false);
    expect(v.showManualEntry).toBe(false);
    expect(v.visibleLots).toEqual([]);
  });

  it('shows detected batch without forcing expiry', () => {
    const v = docIntLotReviewVisibility([{ batchNumber: 'LOT-1', flags: [] }]);
    expect(v.showDetectedLots).toBe(true);
    expect(v.visibleLots[0].batchNumber).toBe('LOT-1');
  });
});
