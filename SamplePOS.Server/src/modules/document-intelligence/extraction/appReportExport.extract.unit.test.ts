/**
 * Reports exported from this system (sales, valuation, PO lists…) are not supplier documents:
 * their rows must never become product lines, a supplier, or a document total.
 */
import { describe, expect, it } from '@jest/globals';
import {
  ReportPDFGenerator,
  formatCurrencyPDF,
  type PDFTableColumn,
} from '../../documents/pdfGenerator.js';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { appExportedReportTitle, parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

function render(build: (gen: ReportPDFGenerator) => void, layout?: 'portrait' | 'landscape'): Promise<Buffer> {
  const gen = new ReportPDFGenerator('Kampala Pharmacy Ltd', layout ? { layout } : undefined);
  const doc = gen.getDocument();
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  build(gen);
  gen.end();
  return done;
}

async function extract(buffer: Buffer, name: string) {
  return pdfEmbeddedTextProvider.extract({ buffer, detectedMimeType: 'application/pdf', originalFilename: name, kind: 'pdf' });
}

const valuationColumns: PDFTableColumn[] = [
  { header: 'Product', key: 'productName', width: 0.3 },
  { header: 'SKU', key: 'sku', width: 0.18 },
  { header: 'Qty on Hand', key: 'qty', width: 0.17, align: 'right' },
  { header: 'Unit Cost', key: 'unitCost', width: 0.17, align: 'right' },
  { header: 'Total Value', key: 'totalValue', width: 0.18, align: 'right' },
];
const goodsRows = Array.from({ length: 60 }, (_, i) => ({
  productName: `Amoxicillin 500mg caps ${i + 1}`,
  sku: `AMX-${1000 + i}`,
  qty: String(10 + i),
  unitCost: formatCurrencyPDF(2500),
  totalValue: formatCurrencyPDF((10 + i) * 2500),
}));

describe('reports exported from this system', () => {
  it('an inventory valuation report (goods-like rows, several pages) gives no products, supplier or total', async () => {
    const pdf = await render((gen) => {
      gen.addHeader({
        companyName: 'Kampala Pharmacy Ltd',
        title: 'Inventory Valuation Report',
        subtitle: 'As of Dec 23, 2026 - Valuation Method: FIFO',
        generatedAt: '12/23/2026, 10:15:00 AM',
      });
      gen.addSummaryCards([{ label: 'Total Value', value: formatCurrencyPDF(5_000_000) }]);
      gen.addTable(valuationColumns, goodsRows);
    });
    const r = await extract(pdf, 'inventory-valuation-2026-12-23.pdf');
    expect(r.header.documentTypeHint).toBe('OTHER');
    expect(r.lines).toEqual([]);
    expect(r.header).toMatchObject({ supplierName: null, total: null, externalDocumentNumber: null, documentDate: null });
    expect(r.warnings.join('\n')).toMatch(/"Inventory Valuation Report" is a report exported from this system/);
    // No "layout may need review" hint: nothing was missed, there are no goods to read.
    expect(r.warnings.join('\n')).not.toMatch(/No line items parsed/);
    expect(r.pageCount).toBeGreaterThan(1);
  });

  it('a sales report that used to read as a supplier tax invoice is OTHER, landscape too', async () => {
    const pdf = await render(
      (gen) => {
        gen.addHeader({
          companyName: 'Kampala Pharmacy Ltd',
          title: 'Sales by Cashier Report',
          subtitle: 'Performance Overview - Dec 01, 2026 to Dec 23, 2026',
          generatedAt: '12/23/2026, 10:15:00 AM',
          generatedBy: 'admin',
        });
        gen.addTable(
          [
            { header: 'Cashier', key: 'c', width: 0.4 },
            { header: 'Invoices', key: 'n', width: 0.2, align: 'right' },
            { header: 'Total Sales', key: 't', width: 0.4, align: 'right' },
          ],
          [
            { c: 'Jane', n: '42', t: formatCurrencyPDF(1_250_000) },
            { c: 'Tom', n: '17', t: formatCurrencyPDF(380_000) },
          ],
        );
      },
      'landscape',
    );
    const r = await extract(pdf, 'sales-by-cashier.pdf');
    expect(r.header.documentTypeHint).toBe('OTHER');
    expect(r.lines).toEqual([]);
  });

  it('reads the same on repeated calls', async () => {
    const pdf = await render((gen) => {
      gen.addHeader({ title: 'Payment Methods Report', subtitle: 'Dec 2026', generatedAt: '12/23/2026, 10:15:00 AM' });
      gen.addTable(valuationColumns, goodsRows.slice(0, 5));
    });
    const runs = await Promise.all([1, 2, 3].map(() => extract(pdf, 'payment.pdf')));
    expect(new Set(runs.map((r) => JSON.stringify({ h: r.header.documentTypeHint, l: r.lines, w: r.warnings }))).size).toBe(1);
  });

  it('recognises the Oct-2025 purchasing exports by their fixed title and stamp line', () => {
    expect(appExportedReportTitle('Purchase Orders Summary\nØ=ÜÅ Generated: Oct 25, 2025, 1:31 PM\nPO Number')).toBe(
      'Purchase Orders Summary',
    );
    expect(appExportedReportTitle('PO PO-2025-0008 - Items\npeeetee\nGenerated: 10/25/2025, 12:55:55 PM\nProduct')).toBe(
      'PO PO-2025-0008 - Items',
    );
    expect(appExportedReportTitle('Supplier Order History - becca\nØ=ÜÅ Oct 25, 2025, 1:47 PM\nPO Number')).toBe(
      'Supplier Order History - becca',
    );
  });
});

describe('supplier documents are never mistaken for app reports', () => {
  const invoice = (extra: { head?: string; foot?: string }) =>
    [
      'TAX INVOICE',
      'Medipharm Distributors Ltd',
      extra.head ?? '',
      'Invoice No: INV-7781',
      'Invoice Date: 23/12/2026',
      'Sl Description Qty Rate Amount',
      '1 Amoxicillin 500mg caps 10 2,500.00 25,000.00',
      '2 Paracetamol 500mg tabs 20 500.00 10,000.00',
      'Grand Total 35,000.00',
      extra.foot ?? '',
    ].join('\n');

  it.each([
    ['a "Generated by" footer and page numbers, but no "Generated:" stamp', { foot: 'Page 1 of 1\nGenerated by Tally' }],
    ['a "Generated:" stamp, but no "Generated by" footer', { head: 'Generated: 23/12/2026 10:00', foot: 'Page 1 of 1' }],
    ['a report-like title without the stamp line', { head: 'Purchase Orders Summary' }],
  ])('%s', (_label, extra) => {
    const text = invoice(extra);
    expect(appExportedReportTitle(text)).toBeNull();
    const f = parseEmbeddedPdfFields(text, 'invoice.pdf');
    expect(f.documentTypeHint).not.toBe('OTHER');
    expect(f.lines.length).toBeGreaterThan(0);
  });
});
