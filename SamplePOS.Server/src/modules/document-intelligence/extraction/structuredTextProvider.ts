import type { DocIntelligenceExtractionResult } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';

/**
 * Minimal structured JSON/XML intake — stores a preview; does not invent ERP entities.
 */
export const structuredTextProvider: DocumentExtractionProvider = {
  id: 'structured-text',
  version: '1.0.0',
  supports(input: ExtractionInput): boolean {
    return input.kind === 'json' || input.kind === 'xml';
  },
  async extract(input: ExtractionInput): Promise<DocIntelligenceExtractionResult> {
    const extractedAt = new Date().toISOString();
    const text = input.buffer.toString('utf8');
    const preview = text.slice(0, 4000);
    const warnings: string[] = [];

    if (input.kind === 'json') {
      try {
        JSON.parse(text);
      } catch (err) {
        warnings.push(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      providerId: 'structured-text',
      providerVersion: '1.0.0',
      extractedAt,
      warnings,
      header: {
        documentTypeHint: 'OTHER',
        rawTextPreview: preview,
        provenance: [
          {
            providerId: 'structured-text',
            providerVersion: '1.0.0',
            extractedAt,
            fieldConfidence: 0.7,
          },
        ],
      },
      lines: [],
    };
  },
};
