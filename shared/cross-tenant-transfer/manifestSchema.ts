import { z } from 'zod';
import {
  DISCREPANCY_TYPES,
  IMPORT_STATUSES,
  SPTX_FORMAT,
  SPTX_HASH_ALGORITHM,
  SPTX_MAX_LINES,
  SPTX_PACKAGE_VERSION,
  SPTX_SIGNATURE_ALGORITHM,
} from './types.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');
const isoTimestamp = z.string().min(10).max(40);
const bounded = (max: number) => z.string().trim().min(1).max(max);
const nullableBounded = (max: number) => z.string().trim().max(max).nullable();

export const SptxPartySchema = z.object({
  tenantId: z.string().uuid(),
  tenantSlug: bounded(128),
  tenantName: bounded(255),
});

export const SptxManifestLineSchema = z.object({
  lineNumber: z.number().int().min(1),
  senderProductId: z.string().uuid(),
  sku: bounded(255),
  barcode: nullableBounded(255),
  name: bounded(255),
  description: nullableBounded(2000),
  category: nullableBounded(255),
  quantityBase: z.number().positive().finite(),
  baseUom: bounded(100),
  uom: nullableBounded(100),
  conversionFactor: z.number().positive().finite(),
  enteredQty: z.number().positive().finite(),
  lotNumber: nullableBounded(100),
  expiryDate: isoDate.nullable(),
  manufacturingDate: isoDate.nullable(),
  unitCost: z.number().min(0).finite(),
  notes: nullableBounded(1000),
});

export const SptxManifestSchema = z
  .object({
    documentVersion: z.literal(1),
    transferUuid: z.string().uuid(),
    createdAt: isoTimestamp,
    sender: SptxPartySchema,
    destination: SptxPartySchema,
    dispatch: z.object({
      dispatchNumber: bounded(64),
      dispatchDate: isoDate,
      dispatchedBy: bounded(64),
      dispatchedByName: nullableBounded(255),
      sourceStoreCode: nullableBounded(64),
      sourceStoreName: nullableBounded(255),
      notes: nullableBounded(2000),
      totalCost: z.number().min(0).finite(),
      currency: nullableBounded(8),
    }),
    lines: z.array(SptxManifestLineSchema).min(1).max(SPTX_MAX_LINES),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (m.sender.tenantId === m.destination.tenantId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['destination', 'tenantId'], message: 'Sender and destination tenant must differ' });
    }
    const seen = new Set<number>();
    for (const line of m.lines) {
      if (seen.has(line.lineNumber)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: `Duplicate line number ${line.lineNumber}` });
      }
      seen.add(line.lineNumber);
    }
  });

export const SptxAcknowledgementManifestSchema = z
  .object({
    documentVersion: z.literal(1),
    transferUuid: z.string().uuid(),
    createdAt: isoTimestamp,
    sender: SptxPartySchema,
    destination: SptxPartySchema,
    receiverStatus: z.enum(IMPORT_STATUSES),
    receiverReference: nullableBounded(64),
    lines: z
      .array(
        z.object({
          lineNumber: z.number().int().min(1),
          senderProductId: z.string().uuid(),
          dispatchedQty: z.number().min(0).finite(),
          acceptedQty: z.number().min(0).finite(),
          observedQty: z.number().min(0).finite().nullable(),
          discrepancies: z.array(
            z.object({
              type: z.enum(DISCREPANCY_TYPES),
              difference: z.number().finite(),
              notes: nullableBounded(1000),
            }),
          ),
        }),
      )
      .max(SPTX_MAX_LINES),
  })
  .strict();

export const SptxSignatureSchema = z
  .object({
    algorithm: z.literal(SPTX_SIGNATURE_ALGORITHM),
    keyId: bounded(128),
    keyFingerprint: z.string().regex(/^[a-f0-9]{64}$/, 'Fingerprint must be SHA-256 hex'),
    keyVersion: z.number().int().min(1),
    value: z.string().min(80).max(120),
  })
  .strict();

/** Container envelope — manifest validated separately by `kind`. */
export const SptxPackageEnvelopeSchema = z
  .object({
    format: z.literal(SPTX_FORMAT),
    version: z.literal(SPTX_PACKAGE_VERSION),
    kind: z.enum(['TRANSFER', 'ACKNOWLEDGEMENT']),
    manifest: z.unknown(),
    integrity: z
      .object({
        algorithm: z.literal(SPTX_HASH_ALGORITHM),
        manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
    signature: SptxSignatureSchema,
  })
  .strict();

export type SptxPackageEnvelope = z.infer<typeof SptxPackageEnvelopeSchema>;

// ---------------------------------------------------------------------------
// API input schemas (receiver + sender) — reused by routes and client forms
// ---------------------------------------------------------------------------

export const RegisterTradingPartnerSchema = z.object({
  partnerTenantId: z.string().uuid(),
  partnerName: bounded(255),
  partnerReference: bounded(128),
  publicKey: z.string().trim().min(40).max(200),
  keyAlgorithm: z.literal(SPTX_SIGNATURE_ALGORITHM).default(SPTX_SIGNATURE_ALGORITHM),
  keyVersion: z.number().int().min(1).default(1),
  allowInbound: z.boolean().default(true),
  allowOutbound: z.boolean().default(true),
  autoCreateProducts: z.boolean().default(false),
});
export type RegisterTradingPartnerInput = z.infer<typeof RegisterTradingPartnerSchema>;

export const RotateTradingPartnerKeySchema = z.object({
  publicKey: z.string().trim().min(40).max(200),
  keyVersion: z.number().int().min(1),
  reason: bounded(500),
});

export const RevokeTradingPartnerSchema = z.object({
  reason: bounded(500),
});

export const UpdateTradingPartnerSchema = z.object({
  partnerName: bounded(255).optional(),
  allowInbound: z.boolean().optional(),
  allowOutbound: z.boolean().optional(),
  autoCreateProducts: z.boolean().optional(),
});

export const CreateDispatchSchema = z.object({
  partnerId: z.string().uuid(),
  sourceStoreId: z.string().uuid().nullable().optional(),
  dispatchDate: isoDate.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().positive().finite(),
        uomId: z.string().uuid().nullable().optional(),
        inventoryBatchId: z.string().uuid().nullable().optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
      }),
    )
    .min(1)
    .max(SPTX_MAX_LINES),
});

export const ImportPackageBodySchema = z.object({
  package: z.unknown(),
  destinationStoreId: z.string().uuid().nullable().optional(),
  fileName: z.string().trim().max(255).nullable().optional(),
});

export const MapLineProductSchema = z.object({
  localProductId: z.string().uuid(),
  confirmUomMismatch: z.boolean().optional().default(false),
});

/**
 * Receiver-side overrides when creating a local product from a sender line.
 * Only identity/description/unit fields are pre-filled from the sender; commercial and
 * accounting settings are the receiver's own decision (never copied from the package).
 */
export const CreateProductFromLineSchema = z.object({
  name: bounded(255).optional(),
  sku: bounded(255).optional(),
  barcode: z.string().trim().max(255).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  category: z.string().trim().max(255).nullable().optional(),
  unitOfMeasure: bounded(100).optional(),
  trackExpiry: z.boolean().optional(),
  sellingPrice: z.number().min(0).finite().optional(),
  /** Receiver confirms the created product's base unit may differ from the sender's (records UOM_MISMATCH). */
  confirmUomMismatch: z.boolean().optional().default(false),
});
export type CreateProductFromLineInput = z.input<typeof CreateProductFromLineSchema>;

export const HoldLineSchema = z.object({
  reason: bounded(500),
});

export const VerifyLineSchema = z.object({
  observedQty: z.number().min(0).finite(),
  acceptedQty: z.number().min(0).finite(),
  observedLotNumber: z.string().trim().max(100).nullable().optional(),
  observedExpiryDate: isoDate.nullable().optional(),
  discrepancies: z
    .array(
      z.object({
        type: z.enum(DISCREPANCY_TYPES),
        quantity: z.number().min(0).finite().nullable().optional(),
        notes: z.string().trim().max(1000).nullable().optional(),
      }),
    )
    .max(20)
    .optional(),
});

export const ApproveDiscrepancySchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  resolutionNotes: z.string().trim().max(1000).nullable().optional(),
});

export const CancelImportSchema = z.object({
  reason: bounded(500),
});

export const ImportAcknowledgementBodySchema = z.object({
  package: z.unknown(),
});
