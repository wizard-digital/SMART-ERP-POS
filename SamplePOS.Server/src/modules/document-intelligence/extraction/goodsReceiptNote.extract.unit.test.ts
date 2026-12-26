import { createHash } from 'crypto';
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { PassThrough } from 'stream';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { createDocument, finalizeDocument } from '../../documents/baseDocumentLayout.js';
import type { DocumentTheme } from '../../documents/documentTheme.js';
import {
  goodsReceiptLineValue,
  goodsReceiptTotals,
  renderGoodsReceiptBody,
  type GoodsReceiptBodyData,
} from '../../documents/bodies/goodsReceiptBody.js';

const here = dirname(fileURLToPath(import.meta.url));

const extract = (buffer: Buffer, name: string) =>
  pdfEmbeddedTextProvider.extract({ buffer, detectedMimeType: 'application/pdf', originalFilename: name, kind: 'pdf' });

type Item = GoodsReceiptBodyData['items'][number];

function item(p: Partial<Item> & Pick<Item, 'productName' | 'orderedQuantity' | 'receivedQuantity' | 'unitCost'>): Item {
  const isBonus = p.isBonus ?? false;
  return {
    uomName: 'PIECE',
    batchNumber: null,
    expiryDate: null,
    ...p,
    isBonus,
    lineTotal: goodsReceiptLineValue(p.receivedQuantity, p.unitCost, isBonus),
  };
}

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

async function renderGrn(items: Item[], grNumber = 'GR-2026-2001'): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
  const meta = { title: 'GOODS RECEIPT NOTE', number: grNumber, subtitle: 'SHREEJI PHARMACEUTICAL LTD' };
  const ctx = createDocument(meta, theme(), stream);
  renderGoodsReceiptBody(ctx, {
    gr: {
      grNumber, status: 'COMPLETED', receivedDate: '2026-12-14', poNumber: 'PO-2026-2001',
      supplierName: 'SHREEJI PHARMACEUTICAL LTD', receivedByName: 'Ops', supplierDeliveryNote: null,
      sourceDocument: null, supplierBillNumber: 'SBILL-2026-1971',
    },
    items,
  });
  finalizeDocument(ctx, meta);
  return done;
}

const lineView = (r: Awaited<ReturnType<typeof extract>>) =>
  r.lines.map((l) => ({
    d: l.description,
    q: l.quantity,
    u: l.uom,
    p: l.unitPrice,
    t: l.lineTotal,
    batch: l.proposedLots?.[0]?.batchNumber ?? null,
    exp: l.proposedLots?.[0]?.expiryDate ?? null,
  }));

describe('goods receipt note PDF — the real GR-2026-1988 file', () => {
  const file = join(here, '__fixtures__', 'goods-receipt-note-GR-2026-1988.pdf');

  it('reads type, number, total and exactly the three received lines with full batches', async () => {
    const buffer = readFileSync(file);
    expect(createHash('sha256').update(buffer).digest('hex')).toBe(
      '097902f1e0c4fa07fbc929a7a100ac45f3918c1de43a51471aff607169f45e0a',
    );
    const r = await extract(buffer, 'gr_GR_2026_1988.pdf');
    expect(r.header.documentTypeHint).toBe('GOODS_RECEIPT_DOCUMENT');
    expect(r.header.externalDocumentNumber).toBe('GR-2026-1988');
    expect(r.header.goodsReceiptReference).toBe('GR-2026-1988');
    expect(r.header.purchaseOrderReference).toBe('PO-2026-1988');
    expect(r.header.documentDate).toBe('2026-12-14');
    expect(r.header.total).toBe(136000);
    expect(r.header.paymentStatus).toBeNull();
    expect(lineView(r)).toEqual([
      { d: 'Mommys lactation Tea', q: 2, u: 'PIECE', p: 26000, t: 52000, batch: 'BATCH-20261214-013', exp: '2029-08-30' },
      { d: 'Olfen SR 100mg capsules 10s', q: 20, u: 'Capsule', p: 3000, t: 60000, batch: 'BATCH-20261214-014', exp: '2028-09-30' },
      { d: 'Kiss Lubriating gel 50ml', q: 3, u: 'PIECE', p: 8000, t: 24000, batch: 'BATCH-20261214-015', exp: '2028-10-30' },
    ]);
    expect(r.lines.reduce((s, l) => s + Number(l.lineTotal), 0)).toBe(r.header.total);
    expect(r.lines.every((l) => (l.proposedLots ?? []).length === 1)).toBe(true);
    expect(r.warnings.join(' ')).not.toMatch(/SUPPLIER_TAX_INVOICE|bad XRef/);
  });

  it('gives the same result on every read', async () => {
    const strip = (r: Awaited<ReturnType<typeof extract>>) =>
      JSON.stringify({ h: r.header, l: r.lines, w: r.warnings }, (k, v) => (k === 'extractedAt' ? undefined : v));
    const first = strip(await extract(readFileSync(file), 'gr.pdf'));
    for (let i = 0; i < 4; i++) {
      Buffer.allocUnsafe(1 + i * 900);
      expect(strip(await extract(readFileSync(file), 'gr.pdf'))).toBe(first);
    }
  });
});

describe('goods receipt note text', () => {
  it('a product name wrapped onto a bare number is name, not the Ordered cell', () => {
    const text = [
      'GOODS RECEIPT NOTE', 'RECEIVED ITEMS',
      'PRODUCT', 'ORDERED', 'RECEIVED', 'UNIT COST', 'LINE TOTAL', 'BATCH', 'EXPIRY',
      'Normal saline infusion bag', '500', '10', '10', 'UGX 2,000.00', 'UGX 20,000.00', '—', '—',
      'Ordered qty', '10', 'Received qty', '10', 'Received value', 'UGX 20,000.00',
    ].join('\n');
    const f = parseEmbeddedPdfFields(text, 'grn.pdf');
    expect(f.lines.map((l) => [l.description, l.quantity, l.uom, l.unitPrice, l.lineTotal, l.proposedLots ?? []])).toEqual([
      ['Normal saline infusion bag 500', 10, null, 2000, 20000, []],
    ]);
    expect(f.total).toBe(20000);
  });
});

describe('goods receipt note PDF — rendered by the app', () => {
  it('missing batch/expiry, no unit, bonus, ambiguous expiry, wrapped batch and name: every cell lands in its line', async () => {
    const items = [
      item({ productName: 'Paracetamol 500mg tablets', orderedQuantity: 10, receivedQuantity: 10, unitCost: 500 }),
      item({
        productName: 'Amoxicillin 250mg/5ml suspension 100ml bottle for paediatric use',
        orderedQuantity: 4, receivedQuantity: 3, unitCost: 7500,
        batchNumber: 'BATCH-20261213-VERY-LONG-SUPPLIER-REF', expiryDate: '2028-09-30',
      }),
      item({ productName: 'Ceftriaxone 1g inj', orderedQuantity: 5, receivedQuantity: 5, unitCost: 4000, uomName: null, batchNumber: 'CF2291' }),
      item({ productName: 'ORS sachets', orderedQuantity: 6, receivedQuantity: 6, unitCost: 300, isBonus: true, expiryDate: '2029-01-31' }),
      item({ productName: 'Metformin 500mg', orderedQuantity: 2, receivedQuantity: 2, unitCost: 1500, batchNumber: 'MT77', expiryDate: '2028-09-05' }),
    ];
    const r = await extract(await renderGrn(items), 'gr-render.pdf');
    expect(r.header.documentTypeHint).toBe('GOODS_RECEIPT_DOCUMENT');
    expect(r.header.externalDocumentNumber).toBe('GR-2026-2001');
    expect(r.header.total).toBe(goodsReceiptTotals(items).receivedValue);
    expect(r.lines.map((l) => [l.quantity, l.uom, l.unitPrice, l.lineTotal])).toEqual(
      items.map((it) => [it.receivedQuantity, it.uomName, it.unitCost, it.lineTotal]),
    );
    expect(r.lines.map((l) => l.description)).toEqual([
      'Paracetamol 500mg tablets',
      'Amoxicillin 250mg/5ml suspension 100ml bottle for paediatric use',
      'Ceftriaxone 1g inj',
      'ORS sachets (BONUS)',
      'Metformin 500mg',
    ]);
    const lots = r.lines.map((l) => l.proposedLots ?? []);
    expect(lots[0]).toEqual([]);
    expect(lots[1].map((l) => [l.batchNumber, l.expiryDate])).toEqual([['BATCH-20261213-VERY-LONG-SUPPLIER-REF', '2028-09-30']]);
    expect(lots[2].map((l) => [l.batchNumber, l.expiryDate])).toEqual([['CF2291', null]]);
    expect(lots[3].map((l) => [l.batchNumber, l.expiryDate])).toEqual([[null, '2029-01-31']]);
    // 9/5/2028 reads either way: kept as printed and sent for confirmation, never guessed.
    expect(lots[4].map((l) => [l.batchNumber, l.expiryDate, l.originalExpiryText, l.flags])).toEqual([
      ['MT77', null, '9/5/2028', ['AMBIGUOUS_DATE']],
    ]);
  });

  it('multi-page table: every item once, in order, totals reconcile', async () => {
    const items = Array.from({ length: 45 }, (_, i) =>
      item({
        productName: `Product ${String(i + 1).padStart(2, '0')} capsules`,
        orderedQuantity: i + 1,
        receivedQuantity: i + 1,
        unitCost: 100 * (i + 1),
        batchNumber: `B-${1000 + i}`,
        expiryDate: '2028-12-31',
      }),
    );
    const r = await extract(await renderGrn(items, 'GR-2026-2002'), 'gr-multipage.pdf');
    expect(r.lines.map((l) => l.description)).toEqual(items.map((it) => it.productName));
    expect(r.lines.map((l) => [l.quantity, l.unitPrice, l.lineTotal])).toEqual(
      items.map((it) => [it.receivedQuantity, it.unitCost, it.lineTotal]),
    );
    expect(r.lines.map((l) => l.proposedLots?.[0]?.batchNumber)).toEqual(items.map((it) => it.batchNumber));
    expect(r.lines.reduce((s, l) => s + Number(l.lineTotal), 0)).toBe(goodsReceiptTotals(items).receivedValue);
    expect(r.header.total).toBe(goodsReceiptTotals(items).receivedValue);
  });
});
