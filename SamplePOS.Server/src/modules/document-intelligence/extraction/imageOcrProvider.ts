import type { DocIntelligenceExtractionResult } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';
import { checkExtractionCancelled } from './extractionContext.js';
import { interpretHeaderDate, parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { localOcr } from './ocr/localOcr.js';
import { recognizeImageBestEffort } from './ocr/recognizeImageBest.js';
import { runPhotoTable } from './ocr/table/photoTableRunner.js';
import { photoTableToExtraction } from './ocr/table/photoTableLines.js';
import {
  extractLabelBlocks,
  isProductLabelInsteadOfTable,
  looksLikeProductLabelDocument,
} from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import { sanitizeExtractionProductLines } from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { classifyDocument } from '../../../../../shared/domain/documentIntelligenceClassifySsot.js';

const PROVIDER_VERSION = '1.5.1';

const DATE_TOKEN = /\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{4}-\d{2}-\d{2})\b/;

/**
 * Till bills print "Date 21-12-2026" on a line of its own, followed by OCR noise. Only a line that
 * starts with "Date" counts (never "Due Date"); a day/month that could be either is not guessed.
 */
function photoHeaderDate(headerText: string): { iso: string | null; original: string; ambiguous: boolean } | null {
  for (const line of headerText.split('\n')) {
    if (!/^\s*date\b/i.test(line)) continue;
    const token = DATE_TOKEN.exec(line)?.[1];
    if (!token) continue;
    const d = interpretHeaderDate(`Date ${token}`, ['date']);
    return { iso: d.iso, original: token, ambiguous: d.ambiguous };
  }
  return null;
}

export const imageOcrProvider: DocumentExtractionProvider = {
  id: 'image-ocr',
  version: PROVIDER_VERSION,
  supports(input: ExtractionInput): boolean {
    return input.kind === 'jpeg' || input.kind === 'png' || input.kind === 'tiff';
  },
  async extract(input: ExtractionInput): Promise<DocIntelligenceExtractionResult> {
    const extractedAt = new Date().toISOString();
    // Staged: the geometry-aware table pass (worker thread) first. Its own page text feeds the header
    // fields; the multi-variant page OCR runs only when no line-item table was reconstructed.
    const photo = input.kind === 'tiff' ? null : await runPhotoTable(input.buffer);
    await checkExtractionCancelled();
    const headerText = photo?.ok ? (photo.table?.headerText ?? '') : '';
    const pageText = photo?.ok ? (photo.table?.pageText ?? '') : '';
    const photoExtraction =
      photo?.ok && photo.table && photo.table.lines.length > 0
        ? photoTableToExtraction(photo, { providerId: 'image-ocr', providerVersion: PROVIDER_VERSION, extractedAt })
        : null;
    const tableStage =
      !!photoExtraction &&
      !isProductLabelInsteadOfTable(`${headerText}\n${pageText}`, input.originalFilename, photoExtraction.lines);
    const ocr = tableStage
      ? { text: headerText, warnings: [] as string[], meanConfidence: null }
      : await recognizeImageBestEffort(input.buffer, input.detectedMimeType);
    const warnings = [...ocr.warnings];
    if (photo?.ok && photo.geometry.quality.problems.length) {
      warnings.push(`Photo quality: ${photo.geometry.quality.problems.join('; ')} — check the values against the photo, or retake it.`);
    }
    if (localOcr.sendsDataExternally) {
      warnings.push('Refusing external OCR — tenant documents stay on-host');
    }
    const asOf = new Date().toISOString().slice(0, 10);
    const labelMode = tableStage
      ? isProductLabelInsteadOfTable(ocr.text, input.originalFilename, photoExtraction!.lines)
      : !!(ocr.text && looksLikeProductLabelDocument(ocr.text, input.originalFilename));
    const labelLines = labelMode
      ? extractLabelBlocks(ocr.text, {
          asOfDate: asOf,
          preferDmy: true,
          meanOcrConfidence: ocr.meanConfidence ?? null,
        })
      : [];
    const fields = ocr.text
      ? parseEmbeddedPdfFields(ocr.text, input.originalFilename)
      : null;
    if (fields?.parseWarnings?.length) {
      // The page-text line sum is about lines the table replaces; the table checks its own total.
      warnings.push(...fields.parseWarnings.filter((w) => !(tableStage && /^Line totals \(/.test(w))));
    }
    const tableDate = tableStage && !fields?.documentDate ? photoHeaderDate(headerText) : null;
    if (tableDate?.ambiguous) {
      warnings.push(`Document date "${tableDate.original}" is ambiguous (day/month). Enter the date in review.`);
    }
    if (!ocr.text && !tableStage) {
      warnings.push('Unreadable image — confirm document type and enter fields in review');
    }
    if (labelMode) {
      warnings.push('Photograph treated as product/carton label(s). Confirm product-to-label association.');
    }

    const table =
      photo?.ok && !labelMode
        ? photoExtraction ?? photoTableToExtraction(photo, { providerId: 'image-ocr', providerVersion: PROVIDER_VERSION, extractedAt })
        : null;
    const useTable = !!table && table.lines.length > 0;
    if (useTable) warnings.unshift(...table.warnings);
    else if (photo && !photo.ok && !labelMode) warnings.push(`Photo table pass skipped: ${photo.reason}`);
    else if (photo?.ok && !labelMode) warnings.push('Photo table pass found no line-item table header; lines come from page text.');

    // Header text alone rarely names a till bill's type; the reconstructed table supplies the line facts.
    const tableType =
      useTable && (fields?.documentTypeHint ?? 'UNKNOWN') === 'UNKNOWN'
        ? classifyDocument({
            text: `${headerText}\n${pageText}`,
            filename: input.originalFilename,
            hasLineAmounts: table.lines.some((l) => l.lineTotal != null || l.unitPrice != null),
            hasLineQuantities: table.lines.some((l) => l.quantity != null),
            hasGrandTotal: table.total != null,
            hasInvoiceNumber: Boolean(fields?.externalDocumentNumber),
          })
        : null;
    if (tableType && tableType.classification !== 'UNKNOWN') {
      warnings.push(
        `Identified as ${tableType.classification} (${Math.round(tableType.confidence * 100)}%): ${tableType.reasons.slice(0, 4).join('; ')}`,
      );
    }

    const lines = labelLines.length > 0 ? labelLines : useTable ? table.lines : fields?.lines ?? [];

    const { extraction } = sanitizeExtractionProductLines({
      providerId: 'image-ocr',
      providerVersion: PROVIDER_VERSION,
      extractedAt,
      warnings,
      pageCount: 1,
      header: {
        documentTypeHint: labelMode
          ? 'PRODUCT_LABEL'
          : tableType && tableType.classification !== 'UNKNOWN'
            ? tableType.classification
            : fields?.documentTypeHint ?? 'UNKNOWN',
        externalDocumentNumber: fields?.externalDocumentNumber ?? null,
        supplierName: fields?.supplierName ?? null,
        customerName: fields?.customerName ?? null,
        documentDate: fields?.documentDate ?? tableDate?.iso ?? null,
        dueDate: fields?.dueDate ?? null,
        currency: fields?.currency ?? null,
        // A printed total that the line amounts add up to outranks a total parsed from page text.
        total: useTable && table.totalMatchesLines ? table.total : fields?.total ?? (useTable ? table.total : null),
        taxId: fields?.taxId ?? null,
        paymentTerms: fields?.paymentTerms ?? null,
        subtotal: fields?.subtotal ?? null,
        taxTotal: fields?.taxTotal ?? null,
        deliveryReference: fields?.deliveryReference ?? null,
        purchaseOrderReference: fields?.purchaseOrderReference ?? null,
        rawTextPreview: (tableStage ? `${headerText}\n${pageText}` : ocr.text || '').slice(0, 4000) || null,
        provenance: [
          {
            providerId: 'image-ocr',
            providerVersion: PROVIDER_VERSION,
            extractedAt,
            fieldPath: 'header.rawTextPreview',
            pageNumber: 1,
            validationStatus: ocr.text ? 'EXTRACTED' : 'MISSING',
            fieldConfidence: ocr.text ? 0.4 : 0.05,
          },
        ],
      },
      lines,
    });
    return extraction;
  },
};
