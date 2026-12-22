import { z } from 'zod';
import {
  DOC_INTELLIGENCE_CLASSIFICATIONS,
  DOC_INTELLIGENCE_STATUSES,
} from '../domain/documentIntelligenceSsot.js';
import { DOC_INT_LIFECYCLE_FILTERS } from '../domain/documentIntelligenceLifecycleSsot.js';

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
  /** Daily work queue by default; cancelled / archived only when asked for. */
  lifecycle: z.enum(DOC_INT_LIFECYCLE_FILTERS).default('active'),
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

/** Archive / restore / legal hold / duplicate override all require a recorded reason. */
export const DocIntelligenceGovernanceReasonSchema = z.object({
  reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(1000),
});

/** Cancellation reason is kept with the document and shown in the Cancelled list. */
export const DocIntelligenceCancelSchema = DocIntelligenceGovernanceReasonSchema;

export const DocIntelligenceRetentionExtendSchema = DocIntelligenceGovernanceReasonSchema.extend({
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
});

export const DocIntelligenceDuplicateOverrideSchema = DocIntelligenceGovernanceReasonSchema.extend({
  otherDocumentId: z.string().uuid(),
});

export const DocIntelligencePurgeRunSchema = z.object({
  dryRun: z.boolean().default(true),
  limit: z.number().int().min(1).max(500).default(100),
});
