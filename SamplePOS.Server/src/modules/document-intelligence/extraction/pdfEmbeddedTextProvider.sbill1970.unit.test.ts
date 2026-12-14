/**
 * SBILL-2026-1970 — Aim Pharmaceuticals — false summary-as-product regression.
 * Fixture: exact uploaded supplier invoice PDF.
 */
process.env.DOCINT_PAGE_OCR = '0';

import { describe, expect, it } from '@jest/globals';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { isFinancialSummaryLabel } from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '__fixtures__', 'supplier-invoice-SBILL-2026-1970.pdf');
const uploadFallback = resolve(
  here,
  '../../../uploads/documents/2026/12/supplier_invoice_SBILL_2026_1970_1797275318283_b46430e4-547b-4ae8-8a89-18c92f671bd1.pdf',
);
const outJson = resolve(here, '../../../../../PROOF_GATES_ARTIFACTS/docint-sbill1970-after.json');

const GLUED_SUMMARY = `
HENBER PHARMACY SUPPLIER INVOICE
SBILL-2026-1970
Aim Pharmaceuticals LTD
SUPPLIER
Status Pending
Supplier Ref INV-GR-2026-1987
Invoice Date 12/14/2026
Due Date 1/13/2027
TotalUGX 129,000.00
PaidUGX 0.00
BalanceUGX 129,000.00
LINE ITEMS
#PRODUCT/SERVICEQTYUNIT COSTTOTAL
1Panadol Cold and Flue tabs48 EAUGX 625.00UGX 30,000.00
2KY Jelly 50g3 EAUGX 5,000.00UGX 15,000.00
3Epicephin 2g4 EAUGX 21,000.00UGX 84,000.00
SubtotalUGX 129,000.00
TotalUGX 129,000.00
Amount PaidUGX 0.00
Balance DueUGX 129,000.00
NOTES
Bill for Goods Receipt GR-2026-1987
`;

describe('SBILL-2026-1970 — summary rows must never become products', () => {
  it('rejects glued SubtotalUGX / Balance DueUGX as product descriptions', () => {
    expect(isFinancialSummaryLabel('SubtotalUGX')).toBe(true);
    expect(isFinancialSummaryLabel('Balance DueUGX')).toBe(true);
    const fields = parseEmbeddedPdfFields(GLUED_SUMMARY, 'supplier-invoice-SBILL-2026-1970.pdf');
    expect(fields.lines.map((l) => l.description)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/subtotal/i), expect.stringMatching(/balance\s*due/i)]),
    );
    expect(fields.lines.every((l) => !isFinancialSummaryLabel(l.description || ''))).toBe(true);
    expect(fields.subtotal).toBe(129000);
    expect(fields.total).toBe(129000);
    expect(fields.outstandingBalance).toBe(129000);
    expect(fields.amountPaid).toBe(0);
  });

  it('parses spaced native ERP layout as exactly three goods lines', () => {
    const spaced = `
HENBER PHARMACY SUPPLIER INVOICE
SBILL-2026-1970
Aim Pharmaceuticals LTD
SUPPLIER
Aim Pharmaceuticals LTD
Supplier Ref INV-GR-2026-1987
Invoice Date 12/14/2026
Due Date 1/13/2027
Total UGX 129,000.00
Paid UGX 0.00
Balance UGX 129,000.00
LINE ITEMS
#
PRODUCT/SERVICE
QTY
UNIT COST
TOTAL
1
Panadol Cold and Flue tabs
48 EA
UGX 625.00
UGX 30,000.00
2
KY Jelly 50g
3 EA
UGX 5,000.00
UGX 15,000.00
3
Epicephin 2g
4 EA
UGX 21,000.00
UGX 84,000.00
Subtotal
UGX 129,000.00
Total
UGX 129,000.00
Amount Paid
UGX 0.00
Balance Due
UGX 129,000.00
NOTES
Bill for Goods Receipt GR-2026-1987
`;
    const fields = parseEmbeddedPdfFields(spaced, 'supplier-invoice-SBILL-2026-1970.pdf');
    expect(fields.lines).toHaveLength(3);
    expect(fields.lines[0]).toMatchObject({
      description: 'Panadol Cold and Flue tabs',
      quantity: 48,
      uom: 'EA',
      unitPrice: 625,
      lineTotal: 30000,
    });
    expect(fields.lines[1]).toMatchObject({
      description: 'KY Jelly 50g',
      quantity: 3,
      uom: 'EA',
      unitPrice: 5000,
      lineTotal: 15000,
    });
    expect(fields.lines[2]).toMatchObject({
      description: 'Epicephin 2g',
      quantity: 4,
      uom: 'EA',
      unitPrice: 21000,
      lineTotal: 84000,
    });
    const sum = fields.lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0);
    expect(sum).toBe(129000);
    expect(fields.total).toBe(129000);
  });

  it(
    'live PDF extract: exactly 3 products + financial summary — no SubtotalUGX product',
    async () => {
      const path = existsSync(fixture) ? fixture : uploadFallback;
      if (!existsSync(path)) {
        console.warn('SBILL-2026-1970 fixture missing — skip live PDF');
        return;
      }
      const buffer = readFileSync(path);
      const result = await pdfEmbeddedTextProvider.extract({
        buffer,
        detectedMimeType: 'application/pdf',
        originalFilename: 'supplier-invoice-SBILL-2026-1970.pdf',
        kind: 'pdf',
      });

      const evidence = {
        lineCount: result.lines.length,
        type: result.header.documentTypeHint,
        docNo: result.header.externalDocumentNumber,
        supplier: result.header.supplierName,
        supplierRef: result.header.supplierReference,
        total: result.header.total,
        subtotal: result.header.subtotal,
        amountPaid: result.header.amountPaid,
        balance: result.header.outstandingBalance,
        lineSum: result.lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0),
        lines: result.lines.map((l) => ({
          d: l.description,
          q: l.quantity,
          u: l.uom,
          p: l.unitPrice,
          t: l.lineTotal,
        })),
      };
      writeFileSync(outJson, JSON.stringify(evidence, null, 2));

      expect(result.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
      expect(result.header.externalDocumentNumber).toBe('SBILL-2026-1970');
      expect(result.lines).toHaveLength(3);
      expect(result.lines.every((l) => !/subtotal|balance\s*due/i.test(l.description || ''))).toBe(
        true,
      );
      expect(result.lines.every((l) => !isFinancialSummaryLabel(l.description || ''))).toBe(true);

      expect(result.lines[0]).toMatchObject({
        description: expect.stringMatching(/Panadol Cold and Flue/i),
        quantity: 48,
        unitPrice: 625,
        lineTotal: 30000,
      });
      expect(result.lines[0].uom == null || /^EA$/i.test(String(result.lines[0].uom))).toBe(true);
      expect(result.lines[1]).toMatchObject({
        description: expect.stringMatching(/KY Jelly/i),
        quantity: 3,
        unitPrice: 5000,
        lineTotal: 15000,
      });
      expect(result.lines[2]).toMatchObject({
        description: expect.stringMatching(/Epicephin/i),
        quantity: 4,
        unitPrice: 21000,
        lineTotal: 84000,
      });

      expect(result.header.total).toBe(129000);
      expect(result.header.subtotal).toBe(129000);
      expect(result.header.outstandingBalance).toBe(129000);
      expect(result.header.amountPaid === 0 || result.header.amountPaid == null).toBe(true);
      expect(evidence.lineSum).toBe(129000);
    },
    120_000,
  );
});
