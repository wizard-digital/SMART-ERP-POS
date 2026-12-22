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

describe('DocInt lot extraction — real er.pdf OCR row shapes', () => {
  const lotsOf = (text: string, descs: string[]) =>
    applyProposedLotsToLines(
      text,
      descs.map((d, i) => ({ ...goods(d, 1, 'Pkt'), sourceLineNumber: i + 1 })),
      { asOfDate: asOf, preferDmy: true },
    ).lines.map((l) => ({
      desc: l.description,
      lots: (l.proposedLots ?? []).map((p) => [p.batchNumber, p.manufacturingDate, p.expiryDate]),
    }));

  it('finds the product row despite stray punctuation and column spacing in the OCR description', () => {
    const ocr = `1 |Artefan 24s                                                          20 Pkt, 2,000.00 Pkt      40,000.00
Batch : Ar25115                                         20 Pkt
Mfg Dt. : 25-Nov-2026 Expiry  : 30-Sep-2028
2 |Ecorin 75mg 100s                                 10 Pkt| 11,000.00 Pkt   110,000.00`;
    expect(lotsOf(ocr, ['Artefan 24s ,'])).toEqual([
      { desc: 'Artefan 24s ,', lots: [['Ar25115', '2026-11-25', '2028-09-30']] },
    ]);
  });

  it('finds the product row when the parsed description dropped a dosage-form word', () => {
    const ocr = `9 Livolin Caps 30s                     5 Pkt| 4,000.00 Pkt   20,000.00
Batch : 26f29g1                        5 Pkt
Mfg Dt. : 25-Nov-2026 Expiry : 31-Jan-2028
10 Sacoplus 24/26 Tabs 30s             2 Pkt| 9,000.00 Pkt   18,000.00
Batch : D0357                          2 Pkt
Mfg Dt. : 25-Nov-2026 Expiry : 30-Jun-2029
11 Ascoril 100ml                       35 Btl| 5,000.00 Btl  175,000.00
Batch : 05260118a                      35 Btl
Mfg Dt. : 25-Nov-2026 Expiry : 31-May-2028`;
    expect(lotsOf(ocr, ['Livolin 30s', 'Sacoplus 24/ 30s', 'Ascoril 100ml 35Btl'])).toEqual([
      { desc: 'Livolin 30s', lots: [['26f29g1', '2026-11-25', '2028-01-31']] },
      { desc: 'Sacoplus 24/ 30s', lots: [['D0357', '2026-11-25', '2029-06-30']] },
      { desc: 'Ascoril 100ml 35Btl', lots: [['05260118a', '2026-11-25', '2028-05-31']] },
    ]);
  });

  it('never guesses between two rows that fit a loose description equally well', () => {
    const ocr = `1 Livolin Forte 30s                 5 Pkt| 4,000.00 Pkt   20,000.00
Batch : LF111                        5 Pkt
Mfg Dt. : 25-Nov-2026 Expiry : 31-Jan-2028
2 Livolin Caps 30s                   5 Pkt| 4,000.00 Pkt   20,000.00
Batch : LC222                        5 Pkt
Mfg Dt. : 25-Nov-2026 Expiry : 28-Feb-2029`;
    expect(lotsOf(ocr, ['Livolin 30s', 'Livolin Forte 30s', 'Livolin Caps 30s'])).toEqual([
      { desc: 'Livolin 30s', lots: [] },
      { desc: 'Livolin Forte 30s', lots: [['LF111', '2026-11-25', '2028-01-31']] },
      { desc: 'Livolin Caps 30s', lots: [['LC222', '2026-11-25', '2029-02-28']] },
    ]);
  });

  it('reads the expiry through a one- or two-character OCR artefact after the label', () => {
    const rows: Array<[string, string]> = [
      ['Expiry   © 31-Mar-2028', '2028-03-31'],
      ['Expiry   2 30-Jun-2028', '2028-06-30'],
      ['Expiry — : 30-Apr-2029', '2029-04-30'],
      ['Expiry ® 31-Aug-2028', '2028-08-31'],
      ['Expiry | 31-Dec-2027', '2027-12-31'],
    ];
    for (const [expiryText, iso] of rows) {
      const ocr = `1 Ecorin 75mg 100s   10 Pkt| 11,000.00 Pkt 110,000.00
Batch : 04012019   10 Pkt
Mfg Dt. : 25-Nov-2026 ${expiryText}`;
      const [line] = lotsOf(ocr, ['Ecorin 75mg 100s']);
      expect({ expiryText, lots: line.lots }).toEqual({ expiryText, lots: [['04012019', '2026-11-25', iso]] });
    }
  });

  it('does not strip a real leading day or alter clean dates', () => {
    const cases: Array<[string, string | null]> = [
      ['Expiry : 1 Sep 2028', '2028-09-01'],
      ['Expiry : 30-Sep-2028', '2028-09-30'],
      ['Expiry 25/05/2028', '2028-05-25'],
      ['Expiry 12/05/2028', null],
      ['Expiry : 2028-07-31', '2028-07-31'],
      ['Expiry © unreadable', null],
    ];
    for (const [expiryText, iso] of cases) {
      const ocr = `1 Widget 10s   1 Pkt| 100.00 Pkt 100.00
Batch : W1
${expiryText}`;
      const [line] = lotsOf(ocr, ['Widget 10s']);
      expect({ expiryText, expiry: line.lots[0]?.[2] ?? null }).toEqual({ expiryText, expiry: iso });
    }
  });

  it('anchors on the first real word when the description starts with a one-letter token', () => {
    const ocr = `44 P-Alaxin Tabs 8s                                         30 Pkt, 8,200.00 Pkt 246,000.00
Batch : Uiafno26                                                   30 Pkt
Mfg Dt. : 25-Nov-2026 Expiry   © 31-Mar-2029`;
    expect(lotsOf(ocr, ['P-Alaxin Tabs 8s ,'])).toEqual([
      { desc: 'P-Alaxin Tabs 8s ,', lots: [['Uiafno26', '2026-11-25', '2029-03-31']] },
    ]);
  });

  it('reads "Mig Dt." as the OCR misread of "Mfg Dt." without treating the word "mig" as a label', () => {
    const ocr = `76 Maxcal Tabs 30s     5 Pkt| 35,000.00 Pkt 175,000.00
Batch : Pg0109     5 Pkt
Mig Dt. : 25Nov-2026 Expiry: 31-May-2028
77 Mig Welding Rods 10s     1 Pkt| 9,000.00 Pkt 9,000.00
Batch : MW1
Expiry : 30-Jun-2029`;
    expect(lotsOf(ocr, ['Maxcal Tabs 30s', 'Mig Welding Rods 10s'])).toEqual([
      { desc: 'Maxcal Tabs 30s', lots: [['Pg0109', '2026-11-25', '2028-05-31']] },
      { desc: 'Mig Welding Rods 10s', lots: [['MW1', null, '2029-06-30']] },
    ]);
  });

  it('is idempotent: re-applying the parsed lines yields the same lots', () => {
    const ocr = `1 |Artefan 24s      20 Pkt, 2,000.00 Pkt 40,000.00
Batch : Ar25115   20 Pkt
Mfg Dt. : 25-Nov-2026 Expiry   © 30-Sep-2028`;
    const first = applyProposedLotsToLines(ocr, [goods('Artefan 24s ,', 20, 'Pkt')], { asOfDate: asOf, preferDmy: true });
    const second = applyProposedLotsToLines(ocr, first.lines, { asOfDate: asOf, preferDmy: true });
    expect(second.lines).toEqual(first.lines);
    expect(first.lines[0].proposedLots?.[0]?.originalExpiryText).toBe('30-Sep-2028');
  });
});
