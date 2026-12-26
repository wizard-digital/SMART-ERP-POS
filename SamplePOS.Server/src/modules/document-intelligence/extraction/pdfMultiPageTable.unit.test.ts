import { describe, expect, it } from '@jest/globals';
import { extractTallyStyleLines } from './pdfEmbeddedTextParsers.js';

const rows = (text: string) =>
  extractTallyStyleLines(text).map((l) => [l.sourceLineNumber, l.description, l.quantity, l.lineTotal]);

const page1 = `INVOICE
SL Description Qty Rate Amount
1 Panadol Extra Tabs 10 Pkt 2,000.00 20,000.00
2 Amoxicillin 500mg Caps 5 Pkt 3,000.00 15,000.00`;

const page2Rows = `3 Ecorin 75mg 100s 2 Pkt 11,000.00 22,000.00`;

const terms = `Grand Total 57,000.00
Terms and conditions
1. Goods once sold are not returnable 30 days`;

const all3 = [
  [1, 'Panadol Extra Tabs', 10, 20000],
  [2, 'Amoxicillin 500mg Caps', 5, 15000],
  [3, 'Ecorin 75mg 100s', 2, 22000],
];

describe('multi-page goods table', () => {
  it('a page-1 Sub Total does not drop page 2 when the header repeats', () => {
    const text = `${page1}\nSub Total 35,000.00\nPage 1 of 2\nSL Description Qty Rate Amount\n${page2Rows}\n${terms}`;
    expect(rows(text)).toEqual(all3);
  });

  it('a Total c/f / B/F pair keeps the table open without a repeated header', () => {
    const text = `${page1}\nTotal c/f 35,000.00\nB/F 35,000.00\n${page2Rows}\n${terms}`;
    expect(rows(text)).toEqual(all3);
  });

  it('numbered terms after the grand total are never products, and the line total adds up', () => {
    const text = `${page1}\n${page2Rows}\n${terms}`;
    const out = extractTallyStyleLines(text);
    expect(out.map((l) => l.description)).not.toContain('Goods once sold are not returnable');
    expect(out.reduce((s, l) => s + Number(l.lineTotal), 0)).toBe(57000);
  });
});
