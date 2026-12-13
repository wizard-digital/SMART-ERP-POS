import { describe, expect, it } from '@jest/globals';
import { interpretLotDate } from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import {
  applyProposedLotsToLines,
  extractLabelBlocks,
} from '../../../../shared/domain/documentIntelligenceLotExtract.js';
import { proposedLotUsableOnDraftGr } from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import type { DocIntelligenceExtractedLine } from '../../../../shared/domain/documentIntelligenceSsot.js';

const asOf = '2026-12-13';

function goods(description: string, qty: number, uom = 'EA'): DocIntelligenceExtractedLine {
  return { sourceLineNumber: 1, description, quantity: qty, uom };
}

describe('DocInt lot/expiry forensic cases', () => {
  it('1 invoice with batch and expiry', () => {
    const text = `INVOICE
1 Tigecycline 50mg Injection IV 20 EA
Batch TIG-2026-A Qty 20 EA Exp 2027-08-31`;
    const { lines } = applyProposedLotsToLines(text, [goods('Tigecycline 50mg Injection IV', 20)], { asOfDate: asOf });
    const lot = lines[0].proposedLots?.[0];
    expect(lot?.batchNumber).toBe('TIG-2026-A');
    expect(lot?.expiryDate).toBe('2027-08-31');
    expect(lot?.quantity).toBe(20);
  });

  it('2 delivery note with batch but no expiry', () => {
    const text = `DELIVERY NOTE
1 Amoxicillin 500mg 10 EA
Lot No. AMX-44 Qty 10 EA`;
    const { lines } = applyProposedLotsToLines(text, [goods('Amoxicillin 500mg', 10)], { asOfDate: asOf });
    expect(lines[0].proposedLots?.[0]?.batchNumber).toBe('AMX-44');
    expect(lines[0].proposedLots?.[0]?.expiryDate).toBeNull();
    expect(lines[0].proposedLots?.[0]?.flags).toEqual(expect.not.arrayContaining(['UNREADABLE']));
  });

  it('3 product label photograph OCR — batch and expiry', () => {
    const ocr = `Tigecycline 50mg Injection IV
Batch No. TIG-LBL-1
EXP 31/08/2027
MFG 15/09/2026`;
    const lines = extractLabelBlocks(ocr, { asOfDate: asOf, preferDmy: true });
    expect(lines[0].description).toMatch(/Tigecycline/i);
    expect(lines[0].proposedLots?.[0]?.batchNumber).toBe('TIG-LBL-1');
    expect(lines[0].proposedLots?.[0]?.expiryDate).toBe('2027-08-31');
    expect(lines[0].proposedLots?.[0]?.manufacturingDate).toBe('2026-09-15');
  });

  it('4 photograph with several product labels', () => {
    const ocr = `Mounjaro 5mg
Batch BN-A
EXP 2028-01-31

Lidocaine spray
Lot No. LID-9
Use By 2027-12-01`;
    const lines = extractLabelBlocks(ocr, { asOfDate: asOf });
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.every((l) => l.proposedLots?.[0]?.labelAssociationNeedsConfirm)).toBe(true);
    expect(lines.map((l) => l.proposedLots?.[0]?.batchNumber)).toEqual(
      expect.arrayContaining(['BN-A', 'LID-9']),
    );
  });

  it('5 one product two distinct batches — never merged', () => {
    const text = `INVOICE
Tigecycline 50mg Injection IV
Batch TIG-2026-A Qty 12 EA Exp 2027-08-31
Batch TIG-2026-B Qty 8 EA Exp 2028-02-28`;
    const { lines } = applyProposedLotsToLines(text, [goods('Tigecycline 50mg Injection IV', 20)], {
      asOfDate: asOf,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0].proposedLots?.[0]?.batchNumber).toBe('TIG-2026-A');
    expect(lines[0].quantity).toBe(12);
    expect(lines[1].proposedLots?.[0]?.batchNumber).toBe('TIG-2026-B');
    expect(lines[1].quantity).toBe(8);
    expect(lines[0].proposedLots?.[0]?.expiryDate).not.toBe(lines[1].proposedLots?.[0]?.expiryDate);
  });

  it('6 multi-page document with batch on a later page', () => {
    const text = `INVOICE
Tigecycline 50mg Injection IV 20 EA
-- 1 of 2 --
-- 2 of 2 --
Tigecycline 50mg Injection IV
Batch TIG-PG2 Qty 20 EA Exp 2027-11-30`;
    const { lines } = applyProposedLotsToLines(text, [goods('Tigecycline 50mg Injection IV', 20)], {
      asOfDate: asOf,
    });
    expect(lines[0].proposedLots?.[0]?.batchNumber).toBe('TIG-PG2');
    expect(lines[0].proposedLots?.[0]?.sourcePage).toBe(2);
  });

  it('7 different expiry-date formats', () => {
    expect(interpretLotDate('31/08/2027')?.iso).toBe('2027-08-31');
    expect(interpretLotDate('08/31/2027')?.iso).toBe('2027-08-31');
    expect(interpretLotDate('2027-08-31')?.iso).toBe('2027-08-31');
    expect(interpretLotDate('AUG 2027')?.precision).toBe('MONTH');
    expect(interpretLotDate('AUG 2027')?.iso).toBeNull();
    expect(interpretLotDate('08/2027')?.precision).toBe('MONTH');
  });

  it('8 ambiguous date is not silently interpreted', () => {
    const r = interpretLotDate('05/06/2027', { preferDmy: true });
    expect(r?.ambiguous).toBe(true);
    expect(r?.iso).toBeNull();
    expect(r?.original).toBe('05/06/2027');
  });

  it('9 unreadable batch is not invented', () => {
    const text = `Tigecycline 50mg Injection IV
Batch No. ???
EXP #####`;
    const { lines } = applyProposedLotsToLines(text, [goods('Tigecycline 50mg Injection IV', 1)], {
      asOfDate: asOf,
    });
    const lot = lines[0].proposedLots?.[0];
    expect(lot?.batchNumber).toBeNull();
    expect(lot?.reviewStatus).toBe('UNREADABLE');
  });

  it('10 already expired product is flagged, not auto-rejected', () => {
    const text = `Tigecycline 50mg Injection IV
Batch EXP-OLD Qty 2 EA Exp 2020-01-01`;
    const { lines } = applyProposedLotsToLines(text, [goods('Tigecycline 50mg Injection IV', 2)], {
      asOfDate: asOf,
    });
    expect(lines[0].proposedLots?.[0]?.flags).toContain('EXPIRED');
    expect(lines[0].proposedLots?.[0]?.batchNumber).toBe('EXP-OLD');
  });

  it('11 product with no batch or expiry stays missing — not invented', () => {
    const text = `INVOICE
1 Normal Saline 500ml 6 EA`;
    const { lines } = applyProposedLotsToLines(text, [goods('Normal Saline 500ml', 6)], { asOfDate: asOf });
    expect(lines[0].proposedLots ?? []).toHaveLength(0);
  });

  it('12 conflicting batch information across pages is flagged', () => {
    const text = `Tigecycline 50mg Injection IV
Batch SAME-1 Qty 10 EA Exp 2027-01-01
-- 1 of 2 --
-- 2 of 2 --
Tigecycline 50mg Injection IV
Batch SAME-1 Qty 10 EA Exp 2028-06-01`;
    const { lines, warnings } = applyProposedLotsToLines(
      text,
      [goods('Tigecycline 50mg Injection IV', 10)],
      { asOfDate: asOf },
    );
    expect(warnings.join(' ')).toMatch(/conflict/i);
    expect(lines.some((l) => (l.proposedLots ?? []).some((p) => p.flags.includes('CONFLICTING')))).toBe(
      true,
    );
  });

  it('draft GR copies only non-ambiguous day-precision expiry and never invents', () => {
    const usable = proposedLotUsableOnDraftGr({
      batchNumber: 'B1',
      manufacturingDate: null,
      expiryDate: null,
      expiryPrecision: 'MONTH',
      originalExpiryText: 'AUG 2027',
      originalMfgText: null,
      quantity: 1,
      uom: 'EA',
      sourcePage: 1,
      fieldConfidence: 0.5,
      reviewStatus: 'NEEDS_CONFIRMATION',
      flags: ['MONTH_PRECISION'],
    });
    expect(usable.batchNumber).toBe('B1');
    expect(usable.expiryDate).toBeNull();
  });

  it('does not confuse MFG with expiry', () => {
    const text = `Widget
Manufacturing Date 15/09/2026
Expiry Date 31/08/2028
Batch W-1`;
    const { lines } = applyProposedLotsToLines(text, [goods('Widget', 1)], { asOfDate: asOf });
    const lot = lines[0].proposedLots?.[0];
    expect(lot?.manufacturingDate).toBe('2026-09-15');
    expect(lot?.expiryDate).toBe('2028-08-31');
  });
});
