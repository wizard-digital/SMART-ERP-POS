import { describe, it, expect } from 'vitest';
import {
  changePoLineUom,
  poCostVariance,
  poLineBaseCostFromDisplay,
  poLineBaseQuantity,
  poLineTotal,
  type PoLineUomState,
} from '../../../shared/utils/po-line-uom';
import { normalizeUomOverride, resolveUomValue } from '../../../shared/utils/uom-pricing';
import { computeUnitCost, computeUnitPrice } from '../utils/uom';

const pc = { uomId: 'pc', factor: '1', uomName: 'PC' };
const pkt = { uomId: 'pkt', factor: '100', uomName: 'PKT' };
const pack = { uomId: 'pack', factor: '28', uomName: 'pack' };

function line(overrides: Partial<PoLineUomState> = {}): PoLineUomState {
  return {
    quantity: '1',
    unitCost: '150.00',
    lineTotal: '150.00',
    baseCost: '150.00',
    selectedUomId: null,
    conversionFactor: '1',
    ...overrides,
  };
}

describe('blank unit overrides', () => {
  it.each([null, undefined, '', ' ', 0, '0', '0.000000'])(
    'derives cost and price when override is %s',
    (override) => {
      expect(normalizeUomOverride(override)).toBeNull();
      expect(resolveUomValue(300, 100, override)).toBe(30000);
      expect(computeUnitPrice(300, 100, override)).toBe('30000.00');
      expect(computeUnitCost(150, 100, override)).toBe('15000.00');
    },
  );

  it('keeps an explicit custom override', () => {
    expect(normalizeUomOverride('28000.50')).toBe(28000.5);
    expect(resolveUomValue(300, 100, '28000.50')).toBe(28000.5);
    expect(computeUnitPrice(300, 100, '28000.50')).toBe('28000.50');
  });
});

describe('purchase order unit switching', () => {
  it('keeps the ordered quantity and converts cost between PC, PKT and pack', () => {
    const initial = changePoLineUom(line(), { ...pc, initial: true });
    const packet = changePoLineUom(initial, pkt);
    expect(packet).toMatchObject({
      quantity: '1',
      unitCost: '15000.00',
      lineTotal: '15000.00',
      conversionFactor: '100',
    });
    expect(poLineBaseQuantity(packet.quantity, packet.conversionFactor)).toBe(100);

    const packed = changePoLineUom(packet, pack);
    expect(packed).toMatchObject({ quantity: '1', unitCost: '4200.00', lineTotal: '4200.00' });

    const back = changePoLineUom(packed, pc);
    expect(back).toMatchObject({ quantity: '1', unitCost: '150.00', lineTotal: '150.00' });
  });

  it('preserves a cost edited by the user', () => {
    const initial = changePoLineUom(line({ quantity: '3' }), { ...pc, initial: true });
    const edited = {
      ...initial,
      unitCost: '160.00',
      baseCost: poLineBaseCostFromDisplay('160', 1),
      lineTotal: '480.00',
      quantityEdited: true,
    };
    expect(changePoLineUom(edited, pkt)).toMatchObject({
      quantity: '3',
      unitCost: '16000.00',
      lineTotal: '48000.00',
    });
  });

  it('converts base reorder demand only when the default purchase unit first loads', () => {
    const initial = changePoLineUom(
      line({ quantity: '250', reorderBaseQty: '250' }),
      { ...pkt, initial: true },
    );
    expect(initial.quantity).toBe('3');
    expect(initial.unitCost).toBe('15000.00');

    const switched = changePoLineUom(initial, pack);
    expect(switched.quantity).toBe('3');
    expect(switched.unitCost).toBe('4200.00');
  });

  it('keeps a low-stock quantity when the user switches from the base unit', () => {
    const initial = changePoLineUom(
      line({ quantity: '2', reorderBaseQty: '2' }),
      { ...pc, initial: true },
    );
    expect(changePoLineUom(initial, pkt)).toMatchObject({
      quantity: '2',
      unitCost: '15000.00',
      lineTotal: '30000.00',
    });
  });

  it('does not rewrite a saved line when the selector synchronizes', () => {
    const saved = line({
      quantity: '3',
      unitCost: '2333.333333',
      lineTotal: '7000.00',
      baseCost: poLineBaseCostFromDisplay('2333.333333', 100),
      selectedUomId: 'pkt',
      conversionFactor: '100.000000',
      uomInitialized: true,
    });
    const synced = changePoLineUom(saved, { ...pkt, initial: true });
    expect(synced.quantity).toBe(saved.quantity);
    expect(synced.unitCost).toBe(saved.unitCost);
    expect(synced.lineTotal).toBe(saved.lineTotal);
    expect(changePoLineUom(synced, { ...pkt, initial: true })).toEqual(synced);
  });

  it('keeps edits made before the unit list loaded', () => {
    const edited = line({
      quantity: '4',
      unitCost: '14000',
      quantityEdited: true,
      costEdited: true,
      reorderBaseQty: undefined,
    });
    expect(changePoLineUom(edited, { ...pkt, initial: true })).toMatchObject({
      quantity: '4',
      unitCost: '14000',
      baseCost: '140.00',
      lineTotal: '56000.00',
    });
  });

  it('matches the multi-unit manual receipt totals', () => {
    const amlodipine = changePoLineUom(
      line({ quantity: '12', unitCost: '300', baseCost: '300', lineTotal: '3600' }),
      pack,
    );
    const traps = changePoLineUom(line({ quantity: '30' }), pkt);
    expect(amlodipine.unitCost).toBe('8400.00');
    expect(traps.unitCost).toBe('15000.00');
    expect(Number(amlodipine.lineTotal) + Number(traps.lineTotal)).toBe(550800);
    expect(poLineBaseQuantity(amlodipine.quantity, 28)).toBe(336);
    expect(poLineBaseQuantity(traps.quantity, 100)).toBe(3000);
    expect(poLineTotal(336, 300)).toBe(amlodipine.lineTotal);
    expect(poLineTotal(3000, 150)).toBe(traps.lineTotal);
    expect(poCostVariance(8400, 300, 28)?.percent).toBe(0);
    expect(poCostVariance(16500, 150, 100)?.percent).toBe(10);
    expect(poCostVariance('', 150, 100)?.percent).toBe(-100);
  });
});
