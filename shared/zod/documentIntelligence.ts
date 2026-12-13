import { z } from 'zod';
import {
  DOC_INTELLIGENCE_CLASSIFICATIONS,
  DOC_INTELLIGENCE_STATUSES,
} from '../domain/documentIntelligenceSsot.js';

export const DocIntelligenceStatusSchema = z.enum(DOC_INTELLIGENCE_STATUSES);
export const DocIntelligenceClassificationSchema = z.enum(DOC_INTELLIGENCE_CLASSIFICATIONS);

export const DocIntelligenceUploadMetaSchema = z.object({
  revisionOfDocumentId: z.string().uuid().optional(),
  /** Optional human note stored in metadata only. */
  notes: z.string().max(2000).optional(),
});

export const DocIntelligenceListQuerySchema = z.object({
  status: DocIntelligenceStatusSchema.optional(),
  classification: DocIntelligenceClassificationSchema.optional(),
  search: z.string().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const DocIntelligenceClassifySchema = z.object({
  classification: DocIntelligenceClassificationSchema,
  reason: z.string().max(500).optional(),
});

export const DocIntelligenceCorrectionSchema = z.object({
  /** Dot-path into extraction header/lines, e.g. header.total or lines.0.quantity */
  path: z.string().min(1).max(200),
  newValue: z.unknown(),
  reason: z.string().max(500).optional(),
});

export const DocIntelligenceIdParamSchema = z.object({
  id: z.string().uuid(),
});
