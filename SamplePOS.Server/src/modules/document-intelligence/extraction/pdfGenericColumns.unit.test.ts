import { describe, expect, it } from '@jest/globals';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

const medstate = [
  'SALES INVOICE',
  'Number CCAS2026121702234',
  'MEDSTATE PHARMACY LTD',
  '#       Item                       Batch / expiry      Unit              Qty              Rate Discount             VAT           Amount',
  '1      Dynapar Tabs                2AY26001          Packet           2 10,500.00                                      21,000.00',
  'exp 01/12/2029',
  '9      Trinerve Caps               26510055          Box              5 10,949.15                     8,351.05         54,745.75',
  'exp 31/12/2027',
  '11     Nana Herbal Mouth Wash      123               Bottle          10  4,800.00                                      48,000.00',
  'exp 01/01/2028',
  'Total 123,745.75',
].join('\n');

const rows = (text: string) =>
  parseEmbeddedPdfFields(text, 'medstate.pdf').lines.map((l) => ({
    n: l.sourceLineNumber,
    description: l.description,
    qty: l.quantity,
    uom: l.uom,
    rate: l.unitPrice,
    vat: l.taxAmount ?? null,
    amount: l.lineTotal,
    lots: (l.proposedLots ?? []).map((p) => [p.batchNumber, p.originalExpiryText]),
  }));

describe('generic table with Batch / Unit / VAT columns', () => {
  it('reads batch and unit out of the description, and qty × rate = amount even with a VAT column', () => {
    expect(rows(medstate)).toEqual([
      { n: 1, description: 'Dynapar Tabs', qty: 2, uom: 'Packet', rate: 10500, vat: null, amount: 21000, lots: [['2AY26001', '01/12/2029']] },
      { n: 2, description: 'Trinerve Caps', qty: 5, uom: 'Box', rate: 10949.15, vat: 8351.05, amount: 54745.75, lots: [['26510055', '31/12/2027']] },
      { n: 3, description: 'Nana Herbal Mouth Wash', qty: 10, uom: 'Bottle', rate: 4800, vat: null, amount: 48000, lots: [['123', '01/01/2028']] },
    ]);
  });

  it('every line keeps one lot and parsing again gives the same result', () => {
    const first = rows(medstate);
    expect(first.every((r) => r.lots.length === 1)).toBe(true);
    expect(rows(medstate)).toEqual(first);
  });

  it('without Batch / Unit columns a code-like word stays in the item name', () => {
    const plain = [
      '#  Description                 Qty   Rate      Amount',
      '1  Postinor 2 Tablets 1x1      5     8,500.00  42,500.00',
      'Total 42,500.00',
    ].join('\n');
    expect(rows(plain)).toEqual([
      { n: 1, description: 'Postinor 2 Tablets 1x1', qty: 5, uom: null, rate: 8500, vat: null, amount: 42500, lots: [] },
    ]);
  });
});
