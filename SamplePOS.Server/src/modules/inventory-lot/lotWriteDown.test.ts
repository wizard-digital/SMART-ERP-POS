/**
 * Near-expiry lot write-down — eligibility + coupling (no DB).
 */
import {
  assertWriteDownBandMatchesLotPolicy,
  canPerformLotWriteDown,
  evaluateLotWriteDownGate,
  isNearExpiryWriteDownBand,
  parseWriteDownCarryingInput,
  evaluateWriteDownPostClick,
  resolveWriteDownPostFigure,
  LOT_WRITE_DOWN_EXPENSE_ACCOUNT,
  LOT_WRITE_DOWN_MAX_DAYS,
  LOT_WRITE_DOWN_REFERENCE_TYPE,
} from '@shared/inventory-lot/lotWriteDown.js';
import { classifyExpiryUrgency } from '@shared/reports/expiringItemsSsot.js';

const biz = '2026-09-10' as const;

function base(over: Partial<Parameters<typeof evaluateLotWriteDownGate>[0]> = {}) {
  return evaluateLotWriteDownGate({
    status: 'ACTIVE',
    expiryDate: '2026-09-15',
    remainingQuantity: 10,
    carryingUnitCost: 10000,
    originalUnitCost: 10000,
    newUnitCost: 6000,
    minDaysBeforeExpirySale: 0,
    businessDate: biz,
    ...over,
  });
}

describe('lot write-down eligibility SSOT', () => {
  it('clearance markdown is absolute ADMIN only — no manager/cashier bypass', () => {
    expect(canPerformLotWriteDown(['admin.update'])).toBe(true);
    expect(canPerformLotWriteDown(new Set(['admin.update']))).toBe(true);
    expect(canPerformLotWriteDown('ADMIN')).toBe(false);
    expect(canPerformLotWriteDown(['inventory.adjust'])).toBe(false);
    expect(canPerformLotWriteDown(['admin.read', 'pos.create'])).toBe(false);
    expect(canPerformLotWriteDown([])).toBe(false);
    expect(canPerformLotWriteDown(null)).toBe(false);
  });

  it('clearance window is 1–60 days; Critical KPI band stays 7', () => {
    expect(assertWriteDownBandMatchesLotPolicy()).toBe(true);
    expect(LOT_WRITE_DOWN_MAX_DAYS).toBe(60);
    expect(isNearExpiryWriteDownBand(1)).toBe(true);
    expect(isNearExpiryWriteDownBand(7)).toBe(true);
    expect(isNearExpiryWriteDownBand(30)).toBe(true);
    expect(isNearExpiryWriteDownBand(60)).toBe(true);
    expect(isNearExpiryWriteDownBand(61)).toBe(false);
    expect(classifyExpiryUrgency(8)).toBe('warning');
  });

  it('accepts still-sellable critical lot and computes markdown amount', () => {
    const g = base();
    expect(g.ok).toBe(true);
    if (g.ok) {
      expect(g.daysUntilExpiry).toBe(5);
      expect(g.writeDownAmount).toBe(40000);
      expect(g.quantity).toBe(10);
    }
  });

  it('accepts warning and 60-day lots (below original via markdown, not till below cost)', () => {
    const warn = base({ expiryDate: '2026-09-30' });
    expect(warn.ok).toBe(true);
    if (warn.ok) expect(warn.daysUntilExpiry).toBe(20);
    const at60 = base({ expiryDate: '2026-11-09' });
    expect(at60.ok).toBe(true);
    if (at60.ok) expect(at60.daysUntilExpiry).toBe(60);
  });

  it('rejects damaged/quarantined, expired, no-expiry, beyond-60, min-days, and till-below-new-cost mistakes', () => {
    expect(base({ status: 'QUARANTINED' }).ok).toBe(false);
    expect(base({ status: 'EXPIRED' }).ok).toBe(false);
    expect(base({ expiryDate: null }).ok).toBe(false);
    expect(base({ expiryDate: '2026-09-10' }).ok).toBe(false);
    const beyond = base({ expiryDate: '2026-11-10' });
    expect(beyond.ok).toBe(false);
    if (!beyond.ok) expect(beyond.reason).toBe('NOT_CRITICAL');
    expect(base({ minDaysBeforeExpirySale: 10 }).ok).toBe(false);
    expect(base({ newUnitCost: 10000 }).ok).toBe(false);
    expect(base({ newUnitCost: 0 }).ok).toBe(false);
    expect(base({ newUnitCost: 0.001 }).ok).toBe(false);
    expect(base({ newUnitCost: 11000 }).ok).toBe(false);
    const floor = base({ newUnitCost: 0.001 });
    expect(floor.ok).toBe(false);
    if (!floor.ok) expect(floor.reason).toBe('BELOW_FLOOR');
  });

  it('uses dedicated 5140 / LOT_WRITE_DOWN — not disposal accounts', () => {
    expect(LOT_WRITE_DOWN_EXPENSE_ACCOUNT).toBe('5140');
    expect(LOT_WRITE_DOWN_REFERENCE_TYPE).toBe('LOT_WRITE_DOWN');
  });

  it('ADMIN clearance 180 is valid when lot carrying is 214 (Atenolol near-expiry)', () => {
    const g = base({
      expiryDate: '2026-09-30',
      businessDate: '2026-09-12',
      remainingQuantity: 9,
      carryingUnitCost: 214,
      originalUnitCost: 214,
      newUnitCost: 180,
    });
    expect(g.ok).toBe(true);
    if (g.ok) {
      expect(g.daysUntilExpiry).toBe(18);
      expect(g.writeDownAmount).toBe(306);
    }
    expect(parseWriteDownCarryingInput('180', 214).ok).toBe(true);
    expect(parseWriteDownCarryingInput('180', 214)).toEqual({ ok: true, value: 180 });
    expect(parseWriteDownCarryingInput(' 180 ', 214)).toEqual({ ok: true, value: 180 });
    expect(parseWriteDownCarryingInput('214', 214).ok).toBe(false);
    expect(parseWriteDownCarryingInput('', 214).ok).toBe(false);
    expect(parseWriteDownCarryingInput('20,000', 21400).ok).toBe(true);
  });

  it('Post click posts the typed box, not a stale draft or book cost', () => {
    expect(resolveWriteDownPostFigure('180', '214')).toBe('180');
    expect(resolveWriteDownPostFigure(undefined, '180')).toBe('180');
    expect(evaluateWriteDownPostClick('180', '214', 214)).toEqual({ ok: true, value: 180 });
    expect(evaluateWriteDownPostClick('180', '', 214)).toEqual({ ok: true, value: 180 });
    expect(evaluateWriteDownPostClick('', '', 214).ok).toBe(false);
    expect(evaluateWriteDownPostClick('214', '180', 214).ok).toBe(false);
    const empty = evaluateWriteDownPostClick('', '180', 214);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.message).toContain('You entered:');
  });
});
