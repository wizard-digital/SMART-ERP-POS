import { createHash } from 'crypto';
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { salvagePdfText } from './salvagePdfText.js';
import { detectFileSignature } from '../fileSignature.js';
import {
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
} from '../../../../../shared/domain/documentIntelligenceMatchingSsot.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '__fixtures__', 'supplier-invoice-SBILL-2026-1908.pdf');
const EXPECTED_SHA256 = 'd901a5be527d9c7f738790565545df5a6172282a69e4f04514fc43366ec9bbc6';

describe('SBILL-2026-1908 supplier invoice — exact PDF regression', () => {
  it('accepts the PDF by signature and preserves bytes through the upload sniff', () => {
    const buffer = readFileSync(fixture);
    expect(createHash('sha256').update(buffer).digest('hex')).toBe(EXPECTED_SHA256);
    const detected = detectFileSignature(buffer, 'supplier-invoice-SBILL-2026-1908.pdf');
    expect(detected.kind).toBe('pdf');
    expect(detected.mimeType).toBe('application/pdf');
    expect(createHash('sha256').update(buffer).digest('hex')).toBe(EXPECTED_SHA256);
  });

  it('keeps stream recovery when pdf-parse reads the file but scores lower; no false bad-XRef', async () => {
    const buffer = readFileSync(fixture);
    const salvaged = salvagePdfText(buffer);
    expect(salvaged.text).toMatch(/SBILL-2026-1908/);
    expect(salvaged.text).toMatch(/PHARMACURE COMPANY LIMITED/);
    expect(salvaged.text).toMatch(/Mounjaro/i);

    const result = await pdfEmbeddedTextProvider.extract({
      buffer,
      detectedMimeType: 'application/pdf',
      originalFilename: 'supplier-invoice-SBILL-2026-1908.pdf',
      kind: 'pdf',
    });

    expect(result.warnings.join(' ')).toMatch(/weaker extract.*stream recovery was used/i);
    expect(result.warnings.join(' ')).not.toMatch(/bad XRef/i);
    expect(result.header.rawTextPreview).toMatch(/SBILL-2026-1908/);
    expect(result.lines.length).toBe(5);
  }, 120_000);

  it('extracts structured invoice header and five lines with reconciled total', async () => {
    const buffer = readFileSync(fixture);
    const result = await pdfEmbeddedTextProvider.extract({
      buffer,
      detectedMimeType: 'application/pdf',
      originalFilename: 'supplier-invoice-SBILL-2026-1908.pdf',
      kind: 'pdf',
    });

    expect(result.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(result.header.externalDocumentNumber).toBe('SBILL-2026-1908');
    expect(result.header.supplierReference).toBe('INV-GR-2026-1926');
    expect(result.header.goodsReceiptReference).toBe('GR-2026-1926');
    expect(result.header.externalDocumentNumber).not.toBe(result.header.supplierReference);
    expect(result.header.supplierName).toBe('PHARMACURE COMPANY LIMITED');
    expect(result.header.taxId).toBe('1000000000');
    expect(result.header.currency).toBe('UGX');
    expect(result.header.total).toBe(1429000);
    expect(result.header.subtotal).toBe(1429000);
    expect(result.header.amountPaid).toBe(1250000);
    expect(result.header.outstandingBalance).toBe(179000);
    expect(result.header.paymentStatus).toBe('PARTIALLY_PAID');
    expect(result.header.amountPaid).not.toBe(result.header.total);
    expect(result.header.originalDocumentDateText).toBe('12/8/2026');
    expect(result.header.originalDueDateText).toBe('1/7/2027');
    expect(result.header.documentDateAmbiguous).toBe(true);
    expect(result.header.dueDateAmbiguous).toBe(true);
    expect(result.header.documentDate).toBeNull();
    expect(result.header.dueDate).toBeNull();
    expect(result.warnings.join(' ')).toMatch(/ambiguous/i);

    const lines = result.lines.map((l) => ({
      d: l.description,
      q: l.quantity,
      u: l.uom,
      p: l.unitPrice,
      t: l.lineTotal,
    }));
    expect(lines).toEqual([
      {
        d: 'Mounjaro(tirzepatide 5mg/0.6ml inj)',
        q: 1,
        u: 'EA',
        p: 1250000,
        t: 1250000,
      },
      {
        d: 'Tigecycline 50mg Injection IV',
        q: 2,
        u: 'EA',
        p: 20000,
        t: 40000,
      },
      {
        d: 'Lidocaine spray (xylocaine )',
        q: 2,
        u: 'EA',
        p: 40000,
        t: 80000,
      },
      {
        d: 'Budesonide Nebules 20s',
        q: 20,
        u: 'EA',
        p: 1750,
        t: 35000,
      },
      {
        d: 'Hypertonic saline 3% ( Pulmoclear 3%)',
        q: 6,
        u: 'EA',
        p: 4000,
        t: 24000,
      },
    ]);
    const lineSum = result.lines.reduce((s, l) => s + Number(l.lineTotal), 0);
    expect(lineSum).toBe(1429000);
    expect(result.lines.every((l) => !(l.proposedLots ?? []).length)).toBe(true);
  }, 120_000);

  it('matches existing Pharmacure by exact name and TIN; does not invent a supplier', () => {
    const named = matchDocIntelligenceSupplier({
      supplierName: 'PHARMACURE COMPANY LIMITED',
      taxId: '1000000000',
      exactNameMatches: [
        {
          supplierId: 'sup-pharma-1',
          name: 'PHARMACURE COMPANY LIMITED',
          taxId: '1000000000',
          isActive: true,
        },
      ],
      taxIdMatches: [
        {
          supplierId: 'sup-pharma-1',
          name: 'PHARMACURE COMPANY LIMITED',
          taxId: '1000000000',
          isActive: true,
        },
      ],
      fuzzyNameCandidates: [],
    });
    expect(named.status).toBe('MATCHED_TAX_ID');
    expect(named.supplierId).toBe('sup-pharma-1');

    const missing = matchDocIntelligenceSupplier({
      supplierName: 'PHARMACURE COMPANY LIMITED',
      taxId: '1000000000',
      exactNameMatches: [],
      taxIdMatches: [],
      fuzzyNameCandidates: [],
    });
    expect(missing.supplierId).toBeNull();
    expect(missing.status).not.toBe('MATCHED_EXACT_NAME');
  });

  it('does not auto-create products when catalogue has no match', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      description: 'Mounjaro(tirzepatide 5mg/0.6ml inj)',
      uom: 'EA',
      mappingProduct: null,
      barcodeMatches: [],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(result.localProductId).toBeNull();
    expect(result.status).toBe('MISSING');
  });
});
