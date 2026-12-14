import type { DocIntelligenceExtractionResult } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { localOcr } from './ocr/localOcr.js';
import { recognizeImageBestEffort } from './ocr/recognizeImageBest.js';
import {
  extractLabelBlocks,
  looksLikeProductLabelDocument,
} from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import { sanitizeExtractionProductLines } from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';

export const imageOcrProvider: DocumentExtractionProvider = {
  id: 'image-ocr',
  version: '1.2.0',
  supports(input: ExtractionInput): boolean {
    return input.kind === 'jpeg' || input.kind === 'png' || input.kind === 'tiff';
  },
  async extract(input: ExtractionInput): Promise<DocIntelligenceExtractionResult> {
    const extractedAt = new Date().toISOString();
    const ocr = await recognizeImageBestEffort(input.buffer, input.detectedMimeType);
    const warnings = [...ocr.warnings];
    if (localOcr.sendsDataExternally) {
      warnings.push('Refusing external OCR — tenant documents stay on-host');
    }
    const asOf = new Date().toISOString().slice(0, 10);
    const labelMode = !!(ocr.text && looksLikeProductLabelDocument(ocr.text, input.originalFilename));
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
    if (fields?.parseWarnings?.length) warnings.push(...fields.parseWarnings);
    if (!ocr.text) {
      warnings.push('Unreadable image — confirm document type and enter fields in review');
    }
    if (labelMode) {
      warnings.push('Photograph treated as product/carton label(s). Confirm product-to-label association.');
    }

    const lines = labelLines.length > 0 ? labelLines : fields?.lines ?? [];

    const { extraction } = sanitizeExtractionProductLines({
      providerId: 'image-ocr',
      providerVersion: '1.1.0',
      extractedAt,
      warnings,
      pageCount: 1,
      header: {
        documentTypeHint: labelMode
          ? 'PRODUCT_LABEL'
          : fields?.documentTypeHint ?? 'UNKNOWN',
        externalDocumentNumber: fields?.externalDocumentNumber ?? null,
        supplierName: fields?.supplierName ?? null,
        customerName: fields?.customerName ?? null,
        documentDate: fields?.documentDate ?? null,
        dueDate: fields?.dueDate ?? null,
        currency: fields?.currency ?? null,
        total: fields?.total ?? null,
        taxId: fields?.taxId ?? null,
        paymentTerms: fields?.paymentTerms ?? null,
        subtotal: fields?.subtotal ?? null,
        taxTotal: fields?.taxTotal ?? null,
        deliveryReference: fields?.deliveryReference ?? null,
        purchaseOrderReference: fields?.purchaseOrderReference ?? null,
        rawTextPreview: (ocr.text || '').slice(0, 4000) || null,
        provenance: [
          {
            providerId: 'image-ocr',
            providerVersion: '1.1.0',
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
