/**
 * Customer goods PDFs print issued batch and expiry for each product.
 */
import { describe, expect, it } from '@jest/globals';
import { PassThrough } from 'stream';
import { createDocument, finalizeDocument, type DocumentMeta } from './baseDocumentLayout.js';
import type { DocumentTheme } from './documentTheme.js';
import { renderDeliveryNoteBody, type DeliveryNoteBodyData } from './bodies/deliveryNoteBody.js';
import { renderReceiptBody, type ReceiptBodyData } from './bodies/receiptBody.js';
import { salvagePdfText } from '../document-intelligence/extraction/salvagePdfText.js';

function theme(): DocumentTheme {
  return {
    company: {
      name: 'Proof Pharma Ltd',
      address: 'Kampala',
      phone: '+256-700-000000',
      email: 'proof@example.com',
      tin: 'TIN-PROOF',
      logoUrl: null,
    },
    colors: {
      primary: '#2563eb',
      secondary: '#10b981',
      text: '#1f2937',
      muted: '#6b7280',
      border: '#e5e7eb',
      bgSubtle: '#f9fafb',
      success: '#10b981',
      danger: '#ef4444',
      warning: '#f59e0b',
    },
    fonts: {
      family: 'Helvetica',
      familyBold: 'Helvetica-Bold',
      familyItalic: 'Helvetica-Oblique',
      size: { xs: 7, sm: 8, base: 9, md: 10, lg: 12, xl: 14, '2xl': 18, '3xl': 24 },
    },
    spacing: { xs: 2, sm: 4, md: 8, lg: 12, xl: 16, '2xl': 24 },
    flags: {
      showLogo: false,
      showTaxBreakdown: true,
      showPaymentInstructions: false,
      showPricesOnDeliveryNote: false,
    },
    copy: {
      paymentInstructions: null,
      termsAndConditions: null,
      footerText: 'Thank you for your business!',
      customReceiptNote: null,
    },
    paymentAccounts: [],
  };
}

async function render(
  meta: DocumentMeta,
  paperSize: 'A4' | 'RECEIPT_80MM',
  draw: (ctx: ReturnType<typeof createDocument>) => void,
): Promise<string> {
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
  const ctx = createDocument(meta, theme(), stream, { paperSize });
  draw(ctx);
  finalizeDocument(ctx, meta);
  return salvagePdfText(await done).text;
}

describe('Customer goods PDF lots', () => {
  it('prints batch and expiry on a delivery note line', async () => {
    const data: DeliveryNoteBodyData = {
      dn: {
        deliveryNoteNumber: 'DN-LOT-1',
        status: 'POSTED',
        deliveryDate: '2026-12-04',
        quotationNumber: null,
        invoiceNumber: 'INV-2026-0002',
        customerName: 'becca done',
        deliveryAddress: null,
        driverName: null,
        vehicleNumber: null,
        warehouseNotes: null,
        totalAmount: 4200,
      },
      lines: [{
        productName: 'Betaderm N Cream 15g',
        description: null,
        quantityDelivered: 1,
        uomName: 'PIECE',
        unitPrice: 4200,
        lineTotal: 4200,
        batchNumber: 'BATCH-20261204-001-B',
        expiryDate: '2026-12-17',
      }],
    };
    const text = await render(
      { title: 'DELIVERY NOTE', number: data.dn.deliveryNoteNumber },
      'A4',
      (ctx) => renderDeliveryNoteBody(ctx, data),
    );
    expect(text.includes('BATCH')).toBe(true);
    expect(text.includes('EXPIRY')).toBe(true);
    expect(text.replace(/\s+/g, '').includes('BATCH-20261204-001-B')).toBe(true);
    expect(text.includes('12/17/2026')).toBe(true);
  });

  it('prints batch and expiry on A4 and thermal receipts', async () => {
    const data: ReceiptBodyData = {
      sale: {
        saleNumber: 'SALE-LOT-1',
        saleDate: '2026-12-04',
        customerName: 'becca done',
        cashierName: 'Admin',
        paymentMethod: 'CASH',
        status: 'COMPLETED',
        subtotal: 4200,
        taxAmount: 0,
        discountAmount: 0,
        totalAmount: 4200,
        amountPaid: 4200,
        changeAmount: 0,
      },
      items: [{
        productName: 'Betaderm N Cream 15g',
        quantity: 1,
        unitPrice: 4200,
        lineTotal: 4200,
        batchNumber: 'BATCH-20261204-001-B',
        expiryDate: '2026-12-17',
      }],
      paymentLines: [{ paymentMethod: 'CASH', amount: 4200 }],
    };
    const a4 = await render(
      { title: 'RECEIPT', number: data.sale.saleNumber },
      'A4',
      (ctx) => renderReceiptBody(ctx, data),
    );
    const thermal = await render(
      { title: 'RECEIPT', number: data.sale.saleNumber },
      'RECEIPT_80MM',
      (ctx) => renderReceiptBody(ctx, data),
    );
    expect(a4.includes('BATCH')).toBe(true);
    expect(a4.includes('EXPIRY')).toBe(true);
    expect(a4.replace(/\s+/g, '').includes('BATCH-20261204-001-B')).toBe(true);
    expect(a4.includes('12/17/2026')).toBe(true);
    expect(thermal.replace(/\s+/g, '').includes('BATCH-20261204-001-B')).toBe(true);
    expect(thermal.includes('12/17/2026')).toBe(true);
  });
});
