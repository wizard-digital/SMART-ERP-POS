import { createRequire } from 'module';
import { checkExtractionCancelled, ExtractionCancelledError } from './extractionContext.js';
import {
  docIntLineAmountReconciles,
  type DocIntelligenceExtractionResult,
  type DocIntelligenceProvenance,
} from '../../../../../shared/domain/documentIntelligenceSsot.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';
import { appExportedReportTitle, parseEmbeddedPdfFields, type ParsedPdfFields } from './pdfEmbeddedTextParsers.js';
import { localOcr } from './ocr/localOcr.js';
import { salvagePdfText } from './salvagePdfText.js';
import {
  buildLotEnrichmentMeta,
  enrichPdfLinesWithPageOcr,
  ocrEntirePdfToText,
} from './hybridPdfLotEnrichment.js';
import {
  aggregateDocIntWarnings,
  salvageTextLooksUsable,
} from './docIntWarningAggregate.js';
import { sanitizeExtractionProductLines } from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { isProductLabelInsteadOfTable } from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import { extractImagePdfTable, type PdfTableResult } from './ocr/table/pdfPhotoTable.js';
import { isAppInvoiceLines, parseAppInvoice } from './appInvoicePdfParser.js';

const require = createRequire(import.meta.url);
// Import lib entry to avoid pdf-parse debug side-effect when main is executed as script.
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (
  data: Uint8Array,
  options?: { pagerender?: (pageData: { getTextContent: () => Promise<{ items: Array<{ str?: string }> }> }) => Promise<string> },
) => Promise<{ text?: string; numpages?: number; info?: Record<string, unknown> }>;

function pdfHasImages(buffer: Buffer): boolean {
  const latin = buffer.toString('latin1');
  // Compressed object streams can hide image dictionaries; keep visual OCR in that case.
  return /\/Subtype\s*\/Image\b|\/ObjStm\b/.test(latin);
}

const PROVIDER_ID = 'pdf-embedded-text';
const PROVIDER_VERSION = '1.8.2';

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
    let pdfInfo: Record<string, unknown> | undefined;

    const score = (src: string) => {
      const f = parseEmbeddedPdfFields(src, input.originalFilename);
      // Prefer cleaner product tables — do not reward summary false-positives as extra lines.
      const withQty = f.lines.filter((l) => l.quantity != null).length;
      const withMoney = f.lines.filter(
        (l) => (l.unitPrice != null && l.unitPrice > 0) || (l.lineTotal != null && l.lineTotal > 0),
      ).length;
      const reconciled = f.lines.filter((l) => docIntLineAmountReconciles(l) === true).length;
      return (
        f.lines.length * 2 +
        withQty * 3 +
        withMoney * 3 +
        reconciled * 3 +
        (f.externalDocumentNumber ? 2 : 0) +
        (f.total != null ? 2 : 0) +
        (f.supplierName ? 1 : 0) +
        (f.documentDate ? 1 : 0) +
        (f.documentTypeHint && f.documentTypeHint !== 'UNKNOWN' ? 3 : 0)
      );
    };

    const salvaged = salvagePdfText(input.buffer);
    warnings.push(...salvaged.warnings);
    // Do not let binary/stream junk block page OCR for image-only PDFs.
    if (salvaged.text && salvageTextLooksUsable(salvaged.text)) {
      text = salvaged.text;
    }

    try {
      // pdf.js 1.10 (inside pdf-parse) builds sub-streams from `bytes.buffer` and ignores
      // byteOffset, and its worker clone turns a Buffer back into a pooled Buffer. A Node
      // Buffer under 4 KB lives inside a shared pool, so pdf.js would read other bytes
      // ("bad XRef entry"). A plain Uint8Array owns exactly the PDF bytes.
      const parsed = await pdfParse(new Uint8Array(input.buffer));
      const parsedText = String(parsed.text || '').trim();
      pageCount = Number(parsed.numpages || 0);
      pdfInfo = parsed.info;
      const appInvoice = text ? parseAppInvoice(text) : null;
      let separatedAppInvoice = false;
      if (
        !appInvoice &&
        /#\s*DESCRIPTION\s*QTY(?:\s*BATCH\s*EXPIRY)?\s*UNIT\s*PRICE\s*TOTAL/i.test(parsedText) &&
        /BILL\s*TO/i.test(parsedText)
      ) {
        // Preserve each drawn cell when the stream recovery cannot read the PDF's fonts.
        const separated = await pdfParse(new Uint8Array(input.buffer), {
          pagerender: async (page) => {
            const content = await page.getTextContent();
            return content.items.map((item) => item.str ?? '').filter((s) => s.trim()).join('\n') + '\n';
          },
        });
        const separatedText = String(separated.text || '').trim();
        if (parseAppInvoice(separatedText)) {
          text = separatedText;
          separatedAppInvoice = true;
        }
      }
      // Prefer salvage on ties — pdf-parse often glues SubtotalUGX / product columns.
      if (appInvoice || separatedAppInvoice) {
        // Keep the cell boundaries of the ERP invoice table.
      } else if (parsedText && (!text || score(parsedText) > score(text))) {
        text = parsedText;
      } else if (text && salvageTextLooksUsable(salvaged.text) && parsedText) {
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

    if (salvaged.text && salvageTextLooksUsable(salvaged.text) && parserError) {
      warnings.push(
        'Recovered embedded text from PDF streams (broken xref / hex-encoded / non-standard PDF).',
      );
    }

    let scannedLayoutLines: import('../../../../../shared/domain/documentIntelligenceSsot.js').DocIntelligenceExtractedLine[] | null =
      null;
    let pageOcrText: string | null = null;
    let pageOcrMeanConf: number | null = null;
    // Image-only PDF: read each page's table by geometry (rows, columns, item attributes) first.
    let table: PdfTableResult | null = null;
    if (!text) {
      try {
        const t = await extractImagePdfTable(input.buffer, {
          providerId: PROVIDER_ID,
          providerVersion: PROVIDER_VERSION,
          extractedAt,
          maxPages: Math.min(pageCount || 40, 40) || 40,
        });
        const pageWords = t.pages.map((p) => `${p.headerText}\n${p.pageText}`).join('\n');
        if (t.lines.length > 0 && !isProductLabelInsteadOfTable(pageWords, input.originalFilename, t.lines)) table = t;
        else if (t.lines.length > 0) warnings.push('Image-only PDF: treated as product label(s); lines come from page text.');
        else if (t.pages.length) {
          const failed = t.pages.flatMap((p) => (!p.outcome.ok ? [`page ${p.page}: ${p.outcome.reason}`] : []));
          warnings.push(
            failed.length
              ? `Image-only PDF: the page table pass did not complete (${failed.join('; ')}); lines come from page text. Check every line against the document.`
              : 'Image-only PDF: no line-item table found by the page table pass; lines come from page text.',
          );
        }
      } catch (err) {
        if (err instanceof ExtractionCancelledError) throw err;
        warnings.push(`Image-only PDF table pass failed (${err instanceof Error ? err.message : String(err)}); lines come from page text.`);
      }
    }
    if (table) {
      pageCount = table.pages.length;
      text = table.pages.map((p) => `${p.headerText}\n${p.pageText}`).join('\f');
      pageOcrText = text;
    }
    await checkExtractionCancelled();
    if (!text) {
      // Image-only / WhatsApp / scanned PDFs: tesseract.js cannot read raw PDF bytes.
      // Rasterize pages → OCR PNGs (same engine as hybrid lot OCR).
      const fullOcr = await ocrEntirePdfToText(input.buffer, {
        maxPages: Math.min(pageCount || 40, 40) || 40,
      });
      warnings.push(...fullOcr.warnings);
      if (fullOcr.pageCount > 0) pageCount = fullOcr.pageCount;
      if (fullOcr.layoutLines?.length) {
        scannedLayoutLines = fullOcr.layoutLines;
      }
      pageOcrMeanConf = fullOcr.meanConfidence;
      if (fullOcr.text) {
        text = fullOcr.text;
        pageOcrText = fullOcr.text;
      } else if (!scannedLayoutLines?.length) {
        // Fallback: try localOcr on buffer (works for JPEG/PNG uploads mislabeled as pdf rarely).
        const ocr = await localOcr.recognize(input.buffer, input.detectedMimeType);
        warnings.push(...ocr.warnings);
        if (ocr.text) {
          text = ocr.text;
          pageOcrText = ocr.text;
          warnings.push('Used local OCR (on-host; not a cloud provider).');
        } else {
          warnings.push(
            `No embedded text on ${pageCount || 1} page(s) and page OCR found nothing usable. Upload a clearer photo of each page. Pages were not discarded.`,
          );
        }
      }
    }
    if (pageCount > 1) {
      warnings.push(
        `Multi-page PDF (${pageCount} pages). All pages were read; continued item tables are joined; repeated headers are not extra products.`,
      );
    }

    const pages = splitPages(text, pageCount);
    let preview = text.slice(0, 4000);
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
    const fields = table
      ? parseEmbeddedPdfFields(`${table.pages[0]!.headerText}\n${table.pages[0]!.pageText}`, input.originalFilename)
      : text
        ? parseEmbeddedPdfFields(text, input.originalFilename)
        : emptyFields;
    if (isAppInvoiceLines(fields.lines) && pdfInfo) {
      const author = typeof pdfInfo.Author === 'string' ? pdfInfo.Author.trim() : '';
      const title = typeof pdfInfo.Title === 'string' ? pdfInfo.Title.trim() : '';
      if (author && title === `INVOICE ${fields.externalDocumentNumber}`) {
        fields.supplierName = author;
      }
    }
    // The page-text line sum is about lines the table replaces; the table checks its own total.
    warnings.push(...(fields.parseWarnings ?? []).filter((w) => !(table && /^Line totals \(/.test(w))));
    if (table) {
      fields.lines = table.lines;
      warnings.unshift(...table.warnings);
      // One invoice across pages: a later page naming another document number is flagged, not merged silently.
      for (const p of table.pages.slice(1)) {
        const other = parseEmbeddedPdfFields(p.headerText, input.originalFilename).externalDocumentNumber;
        if (other && fields.externalDocumentNumber && other !== fields.externalDocumentNumber) {
          warnings.push(`Page ${p.page} shows document number ${other}; page 1 shows ${fields.externalDocumentNumber}. Check that the pages belong to one invoice.`);
        }
      }
      const last = table.pages[table.pages.length - 1]!;
      const lastFields = table.pages.length > 1 ? parseEmbeddedPdfFields(`${last.headerText}\n${last.pageText}`, input.originalFilename) : fields;
      // The totals block is printed once, after the last item.
      if (lastFields !== fields) {
        for (const k of ['subtotal', 'taxTotal', 'amountPaid', 'outstandingBalance', 'paymentStatus'] as const) {
          if (lastFields[k] != null) (fields as Record<typeof k, unknown>)[k] = lastFields[k];
        }
      }
      // A printed total the line amounts add up to outranks a total parsed from page text.
      fields.total = table.totalMatchesLines ? table.total : (table.total ?? lastFields.total ?? fields.total);
      const sum = Math.round(table.lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0) * 100) / 100;
      if (fields.total == null) {
        warnings.push(`Printed invoice total not read. The line amounts add up to ${sum}; confirm the total against the document.`);
      } else if (!table.totalMatchesLines && Math.abs(sum - fields.total) >= 0.01) {
        warnings.push(`The line amounts add up to ${sum}, but the printed total reads ${fields.total}. Lines marked for review need checking.`);
      }
      if (table.pagesWithLines.length < table.pages.length) {
        const empty = table.pages.filter((p) => p.lineCount === 0).map((p) => p.page);
        warnings.push(`No line items read on page(s) ${empty.join(', ')}. Check those pages for items.`);
      }
    }
    // Prefer layout-OCR lines when they recover a fuller goods table than text-only parse.
    if (scannedLayoutLines?.length && !table) {
      const textLineCount = fields.lines.length;
      const layoutScore =
        scannedLayoutLines.length * 2 +
        scannedLayoutLines.filter((l) => l.unitPrice != null || l.lineTotal != null).length * 3 +
        scannedLayoutLines.filter((l) =>
          (l.proposedLots ?? []).some((p) => p.batchNumber || p.expiryDate || p.originalExpiryText),
        ).length *
          5;
      const textScore =
        textLineCount * 2 +
        fields.lines.filter((l) => l.unitPrice != null || l.lineTotal != null).length * 3 +
        fields.lines.filter((l) =>
          (l.proposedLots ?? []).some((p) => p.batchNumber || p.expiryDate || p.originalExpiryText),
        ).length *
          5;
      if (layoutScore >= textScore) {
        fields.lines = scannedLayoutLines;
        warnings.push(
          `Using layout OCR product table (${scannedLayoutLines.length} lines) over text-only parse (${textLineCount} lines).`,
        );
      }
    }

    // Hybrid: selectable product rows + image-drawn Batch/Mfg/Expiry → page OCR for lots only.
    // When full-page OCR already ran, reuse that text (no redundant re-scan).
    let lotEnrichment = buildLotEnrichmentMeta('SKIPPED_COMPLETE', 0);
    if (table) {
      lotEnrichment = buildLotEnrichmentMeta('SKIPPED_COMPLETE', table.pages.length);
    } else if (
      text &&
      isAppInvoiceLines(fields.lines) &&
      (!pdfHasImages(input.buffer) ||
        // A company logo does not add lot data to this ERP's generated invoice template.
        // Batch and expiry are printed as table cells, so page OCR is not needed.
        (pdfInfo?.Title === `INVOICE ${fields.externalDocumentNumber}` &&
          typeof pdfInfo?.Producer === 'string' &&
          /PDFKit/i.test(pdfInfo.Producer) &&
          (parseAppInvoice(text)?.warnings.length ?? 1) === 0))
    ) {
      // This generated invoice is entirely text; lots, when present, are already in the table.
      lotEnrichment = buildLotEnrichmentMeta('SKIPPED_COMPLETE', 0);
      for (const line of fields.lines) {
        line.raw = { ...line.raw, textOnlyAppInvoice: true };
      }
    } else if (text && fields.lines.length > 0) {
      const hybrid = await enrichPdfLinesWithPageOcr({
        pdfBuffer: input.buffer,
        embeddedText: text,
        lines: fields.lines,
        filename: input.originalFilename,
        pageCount: pageCount || undefined,
        reusePageOcrText: pageOcrText,
        meanOcrConfidence: pageOcrMeanConf,
      });
      warnings.push(...hybrid.warnings);
      fields.lines = hybrid.lines;
      lotEnrichment = buildLotEnrichmentMeta(hybrid.status, hybrid.ocrPageCount);
      if (hybrid.ocrTextPreview && hybrid.ocrTextPreview.length > preview.length && !pageOcrText) {
        // Keep embedded preview for commercial identity; append OCR lot evidence tip.
        preview = `${preview}\n\n--- visual lot OCR (truncated) ---\n${hybrid.ocrTextPreview.slice(0, 1500)}`;
      }
    }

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
    if (text && fields.lines.length === 0 && !appExportedReportTitle(text)) {
      warnings.push(
        'No line items parsed. Tally-style, numbered goods tables, and qty/rate/amount rows are attempted; other layouts may need review.',
      );
    }

    const lotsNeedingConfirm = fields.lines.reduce((n, l) => {
      const lots = l.proposedLots ?? [];
      return (
        n +
        lots.filter(
          (p) =>
            p.reviewStatus === 'NEEDS_CONFIRMATION' ||
            p.flags.includes('AMBIGUOUS_DATE') ||
            p.flags.includes('ASSOCIATION_AMBIGUOUS'),
        ).length
      );
    }, 0);
    const lotsWithBatchOrExpiry = fields.lines.filter((l) =>
      (l.proposedLots ?? []).some((p) => p.batchNumber || p.expiryDate || p.originalExpiryText),
    ).length;
    const aggregatedWarnings = aggregateDocIntWarnings({
      warnings,
      pageCount: pageCount || 0,
      lineCount: fields.lines.length,
      lotsNeedingConfirm,
      lotsWithBatchOrExpiry,
      preserveDocumentWarnings: true,
    });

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
      // Table lines carry per-value page regions; the generic page-1 provenance would hide them.
      provenance: table && line.provenance?.length ? line.provenance : [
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

    const { extraction } = sanitizeExtractionProductLines({
      providerId: PROVIDER_ID,
      providerVersion: PROVIDER_VERSION,
      extractedAt,
      warnings: aggregatedWarnings,
      pageCount: pageCount || pages.length || 0,
      lotEnrichment,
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
    });
    return extraction;
  },
};
