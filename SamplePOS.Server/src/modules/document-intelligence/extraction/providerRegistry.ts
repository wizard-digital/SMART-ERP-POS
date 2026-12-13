import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { tabularProvider } from './tabularProvider.js';
import { structuredTextProvider } from './structuredTextProvider.js';
import { imageOcrProvider } from './imageOcrProvider.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';
import type { DocIntelligenceExtractionResult } from '../../../../../shared/domain/documentIntelligenceSsot.js';

const PROVIDERS: DocumentExtractionProvider[] = [
  pdfEmbeddedTextProvider,
  imageOcrProvider,
  tabularProvider,
  structuredTextProvider,
];

export function listExtractionProviders(): Array<{ id: string; version: string }> {
  return PROVIDERS.map((p) => ({ id: p.id, version: p.version }));
}

export async function runExtraction(input: ExtractionInput): Promise<DocIntelligenceExtractionResult> {
  const provider = PROVIDERS.find((p) => p.supports(input));
  if (!provider) {
    const extractedAt = new Date().toISOString();
    return {
      providerId: 'none',
      providerVersion: '1.0.0',
      extractedAt,
      warnings: [
        `No v1 extraction provider for kind=${input.kind}. File preserved for review; OCR not enabled.`,
      ],
      header: { documentTypeHint: 'UNKNOWN', rawTextPreview: null },
      lines: [],
    };
  }
  return provider.extract(input);
}
