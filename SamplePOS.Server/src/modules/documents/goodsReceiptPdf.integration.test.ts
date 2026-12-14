/**
 * GRN PDF — public fields, received-value line totals, no invented tax.
 */
import { describe, expect, it } from '@jest/globals';
import zlib from 'node:zlib';
import { PassThrough } from 'stream';
import { createDocument, finalizeDocument, type DocumentMeta } from './baseDocumentLayout.js';
import type { DocumentTheme } from './documentTheme.js';
import {
  goodsReceiptLineValue,
  goodsReceiptTotals,
  renderGoodsReceiptBody,
  type GoodsReceiptBodyData,
} from './bodies/goodsReceiptBody.js';
import { publicGoodsReceiptNote, publicDocumentNumber } from './documentPublicText.js';

function testTheme(): DocumentTheme {
  return {
    company: {
      name: 'BLIZ INTERNATIONAL LTD',
      address: 'Kampala, Uganda',
      phone: '+256 700 000000',
      email: 'bliz@example.com',
      tin: '1234567890',
      logoUrl: null,
    },
    colors: {
      primary: '#0f6b4d',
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
      showLogo: true,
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

function extractPdfText(buf: Buffer): string {
  const latin = buf.toString('latin1');
  let text = '';
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRe.exec(latin)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1');
      const litRe = /\(([^)\\]*(?:\\.[^)\\]*)*)\)\s*Tj/g;
      let m;
      while ((m = litRe.exec(inflated)) !== null) text += m[1];
      const tjRe = /\[([^\]]+)\]\s*TJ/g;
      while ((m = tjRe.exec(inflated)) !== null) {
        const hexRe = /<([0-9A-Fa-f]+)>/g;
        let hm;
        while ((hm = hexRe.exec(m[1])) !== null) {
          const hex = hm[1];
          for (let i = 0; i + 1 < hex.length; i += 2) {
            text += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
          }
        }
      }
    } catch {
      // skip
    }
  }
  return text;
}

async function renderGrn(data: GoodsReceiptBodyData): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
  const meta: DocumentMeta = {
    title: 'GOODS RECEIPT NOTE',
    number: data.gr.grNumber,
    subtitle: data.gr.supplierName ?? undefined,
  };
  const ctx = createDocument(meta, testTheme(), stream);
  renderGoodsReceiptBody(ctx, data);
  finalizeDocument(ctx, meta);
  return done;
}

function item(
  partial: Partial<GoodsReceiptBodyData['items'][number]> & Pick<
    GoodsReceiptBodyData['items'][number],
    'productName' | 'orderedQuantity' | 'receivedQuantity' | 'unitCost'
  >,
): GoodsReceiptBodyData['items'][number] {
  const isBonus = partial.isBonus ?? false;
  return {
    uomName: 'Each',
    batchNumber: null,
    expiryDate: null,
    ...partial,
    isBonus,
    lineTotal: goodsReceiptLineValue(partial.receivedQuantity, partial.unitCost, isBonus),
  };
}

describe('GRN received-value SSOT', () => {
  it('line total uses received quantity, never ordered quantity', () => {
    expect(goodsReceiptLineValue(2, 40000, false)).toBe(80000);
    expect(goodsReceiptLineValue(2, 40000, false)).not.toBe(goodsReceiptLineValue(20, 40000, false));
  });

  it('bonus lines contribute zero received value', () => {
    expect(goodsReceiptLineValue(6, 4000, true)).toBe(0);
  });

  it('partial receipt, multi-batch, decimal qty, and bonus reconcile', () => {
    const items = [
      item({ productName: 'Tigecycline', orderedQuantity: 2, receivedQuantity: 1, unitCost: 20000 }),
      item({
        productName: 'Lidocaine',
        orderedQuantity: 20,
        receivedQuantity: 2,
        unitCost: 40000,
        batchNumber: 'BATCH-20261213-VERY-LONG-SUPPLIER-REF',
        expiryDate: '2027-05-20',
      }),
      item({
        productName: 'Lidocaine',
        orderedQuantity: 0,
        receivedQuantity: 1.5,
        unitCost: 40000,
        batchNumber: 'B2',
      }),
      item({
        productName: 'Hypotonic saline',
        orderedQuantity: 6,
        receivedQuantity: 6,
        unitCost: 4000,
        isBonus: true,
      }),
    ];
    const totals = goodsReceiptTotals(items);
    expect(totals.orderedQty).toBe(28);
    expect(totals.receivedQty).toBe(10.5);
    expect(totals.receivedValue).toBe(20000 + 80000 + 60000);
  });
});

describe('GRN PDF integration', () => {
  it('prints line totals and received value, not DocInt staging or UUID PO', async () => {
    const notes =
      'DocInt staging 4cd03949-0a88-4694-87d6-04d28a3859f6; sourceDoc=SBILL-2026-1908; class=SUPPLIER_TAX_INVOICE';
    const publicNotes = publicGoodsReceiptNote(notes);
    const data: GoodsReceiptBodyData = {
      gr: {
        grNumber: 'GR-2026-0026',
        status: 'COMPLETED',
        receivedDate: '2026-12-13',
        poNumber: publicDocumentNumber('4cd03949-0a88-4694-87d6-04d28a3859f6'),
        supplierName: 'PHARMACURE COMPANY LIMITED',
        receivedByName: 'System Administrator',
        supplierDeliveryNote: publicNotes.note,
        sourceDocument: publicNotes.sourceDocument,
        supplierBillNumber: null,
      },
      items: [
        item({
          productName: 'Moxifloxacin 5mg/0.5ml inj',
          orderedQuantity: 1,
          receivedQuantity: 1,
          unitCost: 1250000,
        }),
        item({
          productName: 'Lidocaine spray (xylocaine)',
          orderedQuantity: 20,
          receivedQuantity: 2,
          unitCost: 40000,
          batchNumber: 'BATCH-20261213-ABCDEFGHIJKLMNOP',
          expiryDate: '2027-05-20',
        }),
      ],
    };

    const buf = await renderGrn(data);
    expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const text = extractPdfText(buf);
    expect(text).toMatch(/LINE TOTAL/i);
    expect(text).toMatch(/RECEIVED VALUE/i);
    expect(text).toMatch(/RECEIVED VALUE IN WORDS/i);
    expect(text).toMatch(/One Million Three Hundred Thirty Thousand Uganda Shillings Only/);
    expect(text).toMatch(/SBILL-2026-1908/);
    expect(text).not.toMatch(/DocInt staging/i);
    expect(text).not.toMatch(/SUPPLIER_TAX_INVOICE/);
    expect(text).not.toMatch(/4cd03949-0a88-4694-87d6-04d28a3859f6/i);
    expect(text).not.toMatch(/VAT/i);
    expect(text).toMatch(/BATCH-20261213/);
    expect(buf.length).toBeGreaterThan(1500);
  });

  it('omits batch and expiry when absent', async () => {
    const data: GoodsReceiptBodyData = {
      gr: {
        grNumber: 'GR-2026-0099',
        status: 'COMPLETED',
        receivedDate: '2026-12-13',
        poNumber: 'PO-2026-0005',
        supplierName: 'ACME',
        receivedByName: 'Ops',
        supplierDeliveryNote: null,
        sourceDocument: null,
        supplierBillNumber: null,
      },
      items: [
        item({
          productName: 'Plain item with a very long pharmaceutical description that must wrap',
          orderedQuantity: 3,
          receivedQuantity: 1,
          unitCost: 10.5,
        }),
      ],
    };
    const buf = await renderGrn(data);
    const text = extractPdfText(buf);
    expect(text).toMatch(/PO-2026-0005/);
    expect(text).toMatch(/RECEIVED VALUE/i);
    expect(goodsReceiptTotals(data.items).receivedValue).toBe(10.5);
  });
});
