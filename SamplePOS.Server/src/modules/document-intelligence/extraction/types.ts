import type {
  DocIntelligenceExtractionResult,
} from '../../../../../shared/domain/documentIntelligenceSsot.js';

export interface ExtractionInput {
  buffer: Buffer;
  detectedMimeType: string;
  originalFilename: string;
  kind: string;
}

export interface DocumentExtractionProvider {
  readonly id: string;
  readonly version: string;
  supports(input: ExtractionInput): boolean;
  extract(input: ExtractionInput): Promise<DocIntelligenceExtractionResult>;
}
