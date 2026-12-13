import { createRequire } from 'module';
import type {
  DocIntelligenceExtractionResult,
  DocIntelligenceProvenance,
} from '../../../../../shared/domain/documentIntelligenceSsot.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';
import { parseEmbeddedPdfFields, type ParsedPdfFields } from './pdfEmbeddedTextParsers.js';
import { localOcr } from './ocr/localOcr.js';
import { salvagePdfText } from './salvagePdfText.js';

const require = createRequire(import.meta.url);
// Import lib entry to avoid pdf-parse debug side-effect when main is executed as script.
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (
  data: Buffer,
  options?: { pagerender?: (pageData: { getTextContent: () => Promise<{ items: Array<{ str?: string }> }> }) => Promise<string> },
) => Promise<{ text?: string; numpages?: number; info?: Record<string, unknown> }>;

const PROVIDER_ID = 'pdf-embedded-text';
const PROVIDER_VERSION = '1.4.0';

/**
 * Split pdf-parse text by form-feed page breaks when present; otherwise one block.
 */
function splitPages(text: string, pageCount: number): string[] {
  const parts = text.split('\f').map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) return parts;
  if (pageCount > 1) {
    return [text];
  }
  return text ? [text] : [];
}

export const pdfEmbeddedTextProvider: DocumentExtractionProvider = {
  id: PROVIDER_ID,
  version: PROVIDER_VERSION,
  supports(input: ExtractionInput): boolean {
    return input.kind === 'pdf' || input.detectedMimeType === 'application/pdf';
  },
  async extract(input: ExtractionInput): Promise<DocIntelligenceExtractionResult> {
    const extractedAt = new Date().toISOString();
    const warnings: string[] = [];
    let text = '';
    let pageCount = 0;
    let parserError: string | null = null;

    const score = (src: string) => {
      const f = parseEmbeddedPdfFields(src, input.originalFilename);
      return (
        f.lines.length * 3 +
        (f.externalDocumentNumber ? 2 : 0) +
        (f.total != null ? 2 : 0) +
        (f.supplierName ? 1 : 0) +
        (f.documentDate ? 1 : 0) +
        (f.documentTypeHint && f.documentTypeHint !== 'UNKNOWN' ? 3 : 0)
      );
    };

    const salvaged = salvagePdfText(input.buffer);
    warnings.push(...salvaged.warnings);
    if (salvaged.text) {
      text = salvaged.text;
    }

    try {
      const parsed = await pdfParse(input.buffer);
      const parsedText = String(parsed.text || '').trim();
      pageCount = Number(parsed.numpages || 0);
      if (parsedText && (!text || score(parsedText) >= score(text))) {
        text = parsedText;
      } else if (text && score(salvaged.text) > score(parsedText)) {
        warnings.push(
          `Primary PDF parser (pdf-parse 1.1.1 / pdf.js) diagnostic: incomplete or weaker extract (${parsedText.length} chars, score ${score(parsedText)}). Independent stream recovery was used (${salvaged.text.length} chars); this is not treated as a corrupt file.`,
        );
      }
    } catch (err) {
      parserError = err instanceof Error ? err.message : String(err);
      warnings.push(
        `Primary PDF parser (pdf-parse 1.1.1 / pdf.js) diagnostic: ${parserError}. Independent stream recovery was used; this is not treated as a corrupt file.`,
      );
    }

    if (salvaged.text && parserError) {
      warnings.push(
        'Recovered embedded text from PDF streams (broken xref / hex-encoded / non-standard PDF).',
      );
    }

    if (!text) {
      const ocr = await localOcr.recognize(input.buffer, input.detectedMimeType);
      warnings.push(...ocr.warnings);
      if (ocr.text) {
        text = ocr.text;
        warnings.push('Used local OCR (on-host; not a cloud provider).');
      } else {
        warnings.push(
          `No embedded text on ${pageCount || 1} page(s). Upload a clear photo of each page, or enable local OCR. Pages were not discarded.`,
        );
      }
    }
    if (pageCount > 1) {
      warnings.push(
        `Multi-page PDF (${pageCount} pages). All pages were read; continued item tables are joined; repeated headers are not extra products.`,
      );
    }

    const pages = splitPages(text, pageCount);
    const preview = text.slice(0, 4000);
    const emptyFields: ParsedPdfFields = {
      documentTypeHint: 'UNKNOWN',
      classificationMeta: {
        classification: 'UNKNOWN',
        confidence: 0.1,
        scores: [],
        reasons: ['No embedded text'],
      },
      externalDocumentNumber: null,
      deliveryReference: null,
      purchaseOrderReference: null,
      documentDate: null,
      dueDate: null,
      supplierName: null,
      customerName: null,
      currency: null,
      total: null,
      taxId: null,
      paymentTerms: null,
      subtotal: null,
      taxTotal: null,
      amountPaid: null,
      outstandingBalance: null,
      paymentStatus: null,
      supplierReference: null,
      goodsReceiptReference: null,
      originalDocumentDateText: null,
      originalDueDateText: null,
      documentDateAmbiguous: false,
      dueDateAmbiguous: false,
      lines: [],
      parseWarnings: [],
    };
    const fields = text ? parseEmbeddedPdfFields(text, input.originalFilename) : emptyFields;
    warnings.push(...(fields.parseWarnings ?? []));

    if (fields.documentTypeHint !== 'UNKNOWN') {
      warnings.push(
        `Identified as ${fields.documentTypeHint} (${Math.round((fields.classificationMeta?.confidence ?? 0) * 100)}%): ${
          (fields.classificationMeta?.reasons ?? []).slice(0, 4).join('; ') || 'scored classifier'
        }`,
      );
    } else if (text) {
      warnings.push(
        `Document type needs confirmation: ${(fields.classificationMeta?.reasons ?? []).join('; ') || 'uncertain'}`,
      );
    }
    if (text && fields.lines.length === 0) {
      warnings.push(
        'No line items parsed. Tally-style, numbered goods tables, and qty/rate/amount rows are attempted; other layouts may need review.',
      );
    }

    const baseProv = (
      fieldPath: string,
      pageNumber: number | null,
      status: DocIntelligenceProvenance['validationStatus'],
      confidence: number,
    ): DocIntelligenceProvenance => ({
      providerId: PROVIDER_ID,
      providerVersion: PROVIDER_VERSION,
      pageNumber: pageNumber ?? (pageCount > 0 ? 1 : undefined),
      pageNumberEnd: pageCount > 1 && !pageNumber ? pageCount : undefined,
      fieldPath,
      validationStatus: status,
      fieldConfidence: confidence,
      extractedAt,
    });

    const headerProvenance: DocIntelligenceProvenance[] = [
      baseProv('header.rawTextPreview', 1, text ? 'EXTRACTED' : 'MISSING', text ? 0.6 : 0.1),
      baseProv(
        'header.documentTypeHint',
        1,
        fields.documentTypeHint && fields.documentTypeHint !== 'UNKNOWN' ? 'EXTRACTED' : 'MISSING',
        fields.classificationMeta?.confidence ?? 0.55,
      ),
    ];

    const headerFields: Array<[string, unknown, number]> = [
      ['header.externalDocumentNumber', fields.externalDocumentNumber, 0.7],
      ['header.supplierName', fields.supplierName, 0.6],
      ['header.customerName', fields.customerName, 0.45],
      ['header.documentDate', fields.documentDate, 0.65],
      ['header.currency', fields.currency, 0.55],
      ['header.total', fields.total, 0.7],
      ['header.deliveryReference', fields.deliveryReference, 0.55],
      ['header.purchaseOrderReference', fields.purchaseOrderReference, 0.4],
      ['header.dueDate', fields.dueDate, 0.5],
      ['header.taxId', fields.taxId, 0.4],
      ['header.subtotal', fields.subtotal, 0.5],
      ['header.taxTotal', fields.taxTotal, 0.5],
      ['header.amountPaid', fields.amountPaid, 0.6],
      ['header.outstandingBalance', fields.outstandingBalance, 0.6],
      ['header.paymentStatus', fields.paymentStatus, 0.55],
      ['header.supplierReference', fields.supplierReference, 0.65],
      ['header.goodsReceiptReference', fields.goodsReceiptReference, 0.6],
    ];
    for (const [path, value, conf] of headerFields) {
      const ok = value != null && value !== '';
      headerProvenance.push(baseProv(path, 1, ok ? 'EXTRACTED' : 'MISSING', ok ? conf : 0.1));
    }

    const extractedLines = fields.lines.map((line, idx) => ({
      ...line,
      provenance: [
        baseProv(
          `lines.${idx}.description`,
          1,
          line.description ? 'EXTRACTED' : 'MISSING',
          line.description ? 0.6 : 0.1,
        ),
        baseProv(
          `lines.${idx}.quantity`,
          1,
          line.quantity != null ? 'EXTRACTED' : 'MISSING',
          line.quantity != null ? 0.6 : 0.1,
        ),
        baseProv(
          `lines.${idx}.supplierProductCode`,
          1,
          line.supplierProductCode ? 'EXTRACTED' : 'MISSING',
          line.supplierProductCode ? 0.5 : 0.1,
        ),
      ],
    }));

    return {
      providerId: PROVIDER_ID,
      providerVersion: PROVIDER_VERSION,
      extractedAt,
      warnings,
      pageCount: pageCount || pages.length || 0,
      header: {
        documentTypeHint: fields.documentTypeHint ?? 'UNKNOWN',
        externalDocumentNumber: fields.externalDocumentNumber,
        supplierName: fields.supplierName,
        customerName: fields.customerName,
        documentDate: fields.documentDate,
        currency: fields.currency,
        total: fields.total,
        deliveryReference: fields.deliveryReference,
        purchaseOrderReference: fields.purchaseOrderReference,
        dueDate: fields.dueDate,
        originalDocumentDateText: fields.originalDocumentDateText,
        originalDueDateText: fields.originalDueDateText,
        documentDateAmbiguous: fields.documentDateAmbiguous,
        dueDateAmbiguous: fields.dueDateAmbiguous,
        taxId: fields.taxId,
        paymentTerms: fields.paymentTerms,
        subtotal: fields.subtotal,
        taxTotal: fields.taxTotal,
        amountPaid: fields.amountPaid,
        outstandingBalance: fields.outstandingBalance,
        paymentStatus: fields.paymentStatus,
        supplierReference: fields.supplierReference,
        goodsReceiptReference: fields.goodsReceiptReference,
        rawTextPreview: preview || null,
        provenance: headerProvenance,
      },
      lines: extractedLines,
    };
  },
};
