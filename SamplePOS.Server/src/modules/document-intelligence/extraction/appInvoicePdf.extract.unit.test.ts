process.env.DOCINT_PAGE_OCR = '1';

import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { PassThrough } from 'stream';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { salvagePdfText } from './salvagePdfText.js';
import { extractionNeedsLotHeal } from './hybridPdfLotEnrichment.js';
import { createDocument, finalizeDocument } from '../../documents/baseDocumentLayout.js';
import type { DocumentTheme } from '../../documents/documentTheme.js';
import { renderInvoiceBody, type InvoiceBodyData } from '../../documents/bodies/invoiceBody.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '__fixtures__', 'app-invoice-INV-2026-0002.pdf');
const wrappedBatchFixture = join(here, '__fixtures__', 'app-invoice-INV-2027-0001.pdf');
const extract = (buffer: Buffer) =>
  pdfEmbeddedTextProvider.extract({
    buffer, detectedMimeType: 'application/pdf', originalFilename: 'invoice.pdf', kind: 'pdf',
  });

function theme(): DocumentTheme {
  return {
    company: { name: 'HENBER PHARMACY', address: 'Kampala', phone: '0700', email: 'x@example.com', tin: '1000000000', logoUrl: null },
    colors: {
      primary: '#0f6b4d', secondary: '#10b981', text: '#1f2937', muted: '#6b7280', border: '#e5e7eb',
      bgSubtle: '#f9fafb', success: '#10b981', danger: '#ef4444', warning: '#f59e0b',
    },
    fonts: {
      family: 'Helvetica', familyBold: 'Helvetica-Bold', familyItalic: 'Helvetica-Oblique',
      size: { xs: 7, sm: 8, base: 9, md: 10, lg: 12, xl: 14, '2xl': 18, '3xl': 24 },
    },
    spacing: { xs: 2, sm: 4, md: 8, lg: 12, xl: 16, '2xl': 24 },
    flags: { showLogo: false, showTaxBreakdown: true, showPaymentInstructions: false, showPricesOnDeliveryNote: false },
    copy: { paymentInstructions: null, termsAndConditions: null, footerText: 'Thank you for your business!', customReceiptNote: null },
    paymentAccounts: [],
  };
}



type Item = InvoiceBodyData['items'][number];

async function render(items: Item[], watermark?: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
  const meta = { title: 'INVOICE', number: 'INV-2026-0099', subtitle: 'Customer', watermark };
  const ctx = createDocument(meta, theme(), stream);
  const sum = items.reduce((s, i) => s + i.lineTotal, 0);
  renderInvoiceBody(ctx, {
    invoice: {
      invoiceNumber: meta.number, issueDate: '2026-12-04', dueDate: '2027-01-03',
      status: 'UNPAID', subtotal: sum, taxAmount: 0, discountAmount: 0, totalAmount: sum,
      amountPaid: 0, amountDue: sum, notes: null,
    },
    customer: { name: 'Customer', email: null, phone: null, address: null },
    items,
    payments: [{ paymentDate: '2026-12-05', paymentMethod: 'CASH', amount: 100, reference: 'X' }],
    invoiceAuthorisedByName: 'Admin',
  });
  finalizeDocument(ctx, meta);
  return done;
}

describe('ERP invoice PDF import', () => {
  it('reads the original INV-2026-0002 from its embedded text, repeatedly', async () => {
    for (let i = 0; i < 2; i++) {
      const r = await extract(readFileSync(fixture));
      expect(r.header).toMatchObject({
        documentTypeHint: 'SUPPLIER_TAX_INVOICE',
        externalDocumentNumber: 'INV-2026-0002',
        supplierName: 'BLIZ INTERNATIONAL LTD',
        customerName: 'becca done',
        documentDate: '2026-12-04',
        dueDate: '2027-01-03',
        documentDateAmbiguous: false,
        dueDateAmbiguous: false,
        currency: 'UGX',
        subtotal: 4200,
        total: 4200,
        amountPaid: 0,
        outstandingBalance: 4200,
        paymentStatus: 'UNPAID',
      });
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0]).toMatchObject({
        sourceLineNumber: 1,
        description: 'Abchlor eye droped',
        quantity: 1,
        uom: 'PIECE',
        unitPrice: 4200,
        lineTotal: 4200,
      });
      expect(r.lines[0]!.sku ?? null).toBeNull();
      expect(r.lines[0]!.supplierProductCode ?? null).toBeNull();
      expect(r.lines[0]!.proposedLots ?? []).toEqual([]);
      expect(r.lotEnrichment?.ocrPageCount).toBe(0);
      expect(extractionNeedsLotHeal(r)).toBe(false);
      expect(r.warnings.join(' ')).not.toMatch(/ambiguous|OCR/i);
    }
  });

  it.each([undefined, 'DRAFT'])('reads every wrapped, repeated and multi-page item (watermark %s)', async (watermark) => {
    const items: Item[] = Array.from({ length: 45 }, (_, i) => {
      const quantity = i === 4 ? 1.5 : i + 1;
      const unitPrice = i === 7 ? 0 : 100;
      return {
        lineNumber: i + 1,
        productName: i === 1
          ? 'Amoxicillin 250mg/5ml suspension 100ml bottle for paediatric use and additional description'
          : i === 8 ? 'Product 1' : `Product ${i + 1}`,
        productCode: i === 0 ? null : i === 2 ? '13' : i === 3 ? 'ABC' : 'PRD-MR77J6HE-7L9A',
        quantity,
        uomName: i === 5 ? null : i === 6 ? '10 PACK' : 'PIECE',
        unitPrice,
        lineTotal: quantity * unitPrice,
      };
    });
    const buffer = await render(items, watermark);
    const r = await extract(buffer);
    expect(r.pageCount).toBeGreaterThan(1);
    expect(r.lines.map((l) => ({
      description: l.description, quantity: l.quantity, uom: l.uom,
      unitPrice: l.unitPrice, lineTotal: l.lineTotal,
    }))).toEqual(items.map((i) => ({
      description: i.productName, quantity: i.quantity, uom: i.uomName,
      unitPrice: i.unitPrice, lineTotal: i.lineTotal,
    })));
    expect(r.lines.map((l) => l.sourceLineNumber)).toEqual(items.map((i) => i.lineNumber));
    expect(r.lines[0]!.sku ?? null).toBeNull();
    expect(r.lines[2]!.sku).toBe('13');
    expect(r.lines[3]!.sku).toBe('ABC');
    expect(r.lines.every((l) => !(l.proposedLots ?? []).length)).toBe(true);
    expect(r.lotEnrichment?.ocrPageCount).toBe(0);
    expect(extractionNeedsLotHeal(r)).toBe(false);
    expect(r.lines.reduce((s, l) => s + Number(l.quantity), 0)).toBe(items.reduce((s, i) => s + i.quantity, 0));
    expect(r.lines.reduce((s, l) => s + Number(l.lineTotal), 0)).toBe(r.header.total);
    expect(parseEmbeddedPdfFields(salvagePdfText(buffer).text).lines).toHaveLength(45);
  });

  it('reads printed batch and expiry from the ERP invoice item row', async () => {
    const items: Item[] = [{
      lineNumber: 1,
      productName: 'Abchlor eye droped',
      productCode: 'ABC-1',
      quantity: 2,
      uomName: 'PIECE',
      unitPrice: 4200,
      lineTotal: 8400,
      batchNumber: 'LOT-77; LOT-88',
      expiryDate: '2028-07-31; 2028-09-30',
    }];
    const buffer = await render(items);
    const r = await extract(buffer);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({
      description: 'Abchlor eye droped',
      quantity: 2,
      unitPrice: 4200,
      lineTotal: 8400,
    });
    expect(r.lines[0]!.proposedLots).toEqual(expect.arrayContaining([
      expect.objectContaining({ batchNumber: 'LOT-77', expiryDate: '2028-07-31' }),
      expect.objectContaining({ batchNumber: 'LOT-88', expiryDate: '2028-09-30' }),
    ]));
    expect(r.lotEnrichment?.ocrPageCount).toBe(0);
    expect(extractionNeedsLotHeal(r)).toBe(false);
  });

  it('reads INV-2027-0001 quantities, units, batches and totals from the ERP invoice', async () => {
    const expected = [
      { description: 'metronidazole 200mg tabs', quantity: 25, uom: 'PACK', unitPrice: 1900, lineTotal: 47500, batch: 'BATCH-20270101-011', expiry: '2028-10-31' },
      { description: 'MCG cream 15gm', quantity: 20, uom: 'PIECE', unitPrice: 2350, lineTotal: 47000, batch: 'BATCH-20270101-014', expiry: '2028-10-31' },
      { description: 'Flucap caps', quantity: 10, uom: 'PACK', unitPrice: 10900, lineTotal: 109000, batch: 'BATCH-20270101-009', expiry: '2029-11-30' },
      { description: 'Actizine 10mg tabs', quantity: 10, uom: 'PACK', unitPrice: 1100, lineTotal: 11000, batch: 'BATCH-20270101-008', expiry: '2029-04-30' },
      { description: 'kamadol 500mg tabs', quantity: 25, uom: 'PACK', unitPrice: 2000, lineTotal: 50000, batch: 'BATCH-20270101-010', expiry: '2029-10-31' },
    ];
    for (let i = 0; i < 2; i++) {
      const r = await extract(readFileSync(wrappedBatchFixture));
      expect(r.header).toMatchObject({
        documentTypeHint: 'SUPPLIER_TAX_INVOICE',
        externalDocumentNumber: 'INV-2027-0001',
        supplierName: 'MEDSELECT PHARMACY LTD',
        customerName: 'KAZANA PHARMACY',
        documentDate: '2027-01-01',
        dueDate: '2027-01-31',
        currency: 'UGX',
        subtotal: 264500,
        total: 264500,
      });
      expect(r.lines).toHaveLength(5);
      expect(r.lines.map((line) => ({
        description: line.description,
        quantity: line.quantity,
        uom: line.uom,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
        batch: line.proposedLots?.[0]?.batchNumber ?? null,
        expiry: line.proposedLots?.[0]?.expiryDate ?? null,
      }))).toEqual(expected);
      expect(r.lines.every((line) => Number(line.quantity) > 0)).toBe(true);
      expect(r.lines.every((line) => Number(line.quantity) * Number(line.unitPrice) === Number(line.lineTotal))).toBe(true);
      expect(r.lines.reduce((sum, line) => sum + Number(line.lineTotal), 0)).toBe(r.header.total);
    }
  });

  it('does not treat a wrapped batch tail as a negative quantity', async () => {
    const items: Item[] = [{
      lineNumber: 1,
      productName: 'metronidazole 200mg tabs',
      productCode: 'SKU-MET-25',
      quantity: 25,
      uomName: 'PACK',
      unitPrice: 1900,
      lineTotal: 47500,
      batchNumber: 'BATCH-20270101-011',
      expiryDate: '2028-10-31',
    }];
    const r = await extract(await render(items));
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatchObject({
      description: 'metronidazole 200mg tabs',
      quantity: 25,
      uom: 'PACK',
      unitPrice: 1900,
      lineTotal: 47500,
    });
    expect(r.lines[0]!.proposedLots).toEqual([
      expect.objectContaining({ batchNumber: 'BATCH-20270101-011', expiryDate: '2028-10-31', quantity: 25, uom: 'PACK' }),
    ]);
  });

  it('reads a wrapped batch when the printed expiry is blank', async () => {
    const items: Item[] = [{
      lineNumber: 1,
      productName: 'Abchlor eye droped',
      productCode: 'ABC-1',
      quantity: 1,
      uomName: 'PIECE',
      unitPrice: 4200,
      lineTotal: 4200,
      batchNumber: 'ADJ-40dd702b-d20',
      expiryDate: null,
    }];
    const buffer = await render(items);
    const r = await extract(buffer);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]!.proposedLots).toEqual([
      expect.objectContaining({ batchNumber: 'ADJ-40dd702b-d20', expiryDate: null }),
    ]);
  });

  it('keeps a blank second expiry aligned with the second printed batch', async () => {
    const items: Item[] = [{
      lineNumber: 1,
      productName: 'Abchlor eye droped',
      productCode: 'ABC-1',
      quantity: 2,
      uomName: 'PIECE',
      unitPrice: 4200,
      lineTotal: 8400,
      batchNumber: 'LOT-77; LOT-88',
      expiryDate: '2028-07-31; —',
    }];
    const buffer = await render(items);
    const r = await extract(buffer);
    expect(r.lines[0]!.proposedLots).toEqual([
      expect.objectContaining({ batchNumber: 'LOT-77', expiryDate: '2028-07-31' }),
      expect.objectContaining({ batchNumber: 'LOT-88', expiryDate: null }),
    ]);
  });
});
