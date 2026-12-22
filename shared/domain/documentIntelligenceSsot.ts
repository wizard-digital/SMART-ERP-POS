/**
 * Document Intelligence SSOT — Increment 1–4
 * (intake / extract / match / review / draft-PO / draft-GR gates).
 *
 * Staging adapters may:
 * - create DRAFT PO via purchaseOrderService.createPO
 * - submit DRAFT PO → PENDING via purchaseOrderService.submitPO (required before GR)
 * - create DRAFT GR via goodsReceiptService.createGR
 *
 * Staging adapters must NEVER:
 * - send PO to supplier, finalizeGR, create AP/supplier bills, post inventory, or journals
 * - write cross_tenant_product_mappings / call matchImportLine (SPTX)
 *
 * COMMITTED is reserved for an authoritative business commit: it is set only once the linked
 * goods receipt is finalized (goods received). Draft PO/GR preparation leaves status at
 * READY_FOR_ADAPTER. A COMMITTED upload — and any other upload of the same file or the same
 * supplier invoice — can never prepare a PO or GR again.
 *
 * Physical originals remain DocumentService `documents` with entity_type DOC_INTELLIGENCE
 * until a later increment associates them after that commit.
 */
import type { DocIntelligenceMatchingState } from './documentIntelligenceMatchingSsot.js';
import type { DocIntDuplicateMatch, DocIntLifecycleState } from './documentIntelligenceLifecycleSsot.js';
export type { DocIntelligenceMatchingState } from './documentIntelligenceMatchingSsot.js';

export const DOC_INTELLIGENCE_ENTITY_TYPE = 'DOC_INTELLIGENCE' as const;

export const DOC_INTELLIGENCE_METADATA_KEY = 'docIntelligence' as const;

/**
 * Lifecycle states (explicit state machine).
 *
 * Mapping to the broader proposed vocabulary (no duplicate job framework):
 * - VALIDATING / REJECTED → intake-time fail-fast (not persisted) or FAILED after persist
 * - READY_FOR_EXTRACTION → QUEUED
 * - EXTRACTING → PROCESSING
 * - REVIEWED → READY_FOR_ADAPTER (human review complete; draft PO/GR adapters may run)
 * - COMMITTED → set only when the linked goods receipt is finalized (not by draft PO/GR)
 */
export const DOC_INTELLIGENCE_STATUSES = [
  'UPLOADED',
  'QUEUED',
  'PROCESSING',
  'EXTRACTED',
  'NEEDS_REVIEW',
  'READY_FOR_ADAPTER',
  'COMMITTED',
  'FAILED',
  'CANCELLED',
] as const;

export type DocIntelligenceStatus = (typeof DOC_INTELLIGENCE_STATUSES)[number];

/** Human-correctable classification. Unknown routes to review. */
export const DOC_INTELLIGENCE_CLASSIFICATIONS = [
  'UNKNOWN',
  'SUPPLIER_QUOTATION',
  'PROFORMA_INVOICE',
  'SUPPLIER_TAX_INVOICE',
  'COMMERCIAL_INVOICE',
  'PURCHASE_ORDER',
  'DELIVERY_NOTE',
  'PACKING_LIST',
  'GOODS_RECEIPT_DOCUMENT',
  'SUPPLIER_CREDIT_NOTE',
  'SUPPLIER_DEBIT_NOTE',
  'PRODUCT_CATALOGUE',
  'SUPPLIER_PRICE_LIST',
  'STOCK_LIST',
  'CUSTOMER_PURCHASE_ORDER',
  'PRODUCT_LABEL',
  'OTHER',
] as const;

export type DocIntelligenceClassification = (typeof DOC_INTELLIGENCE_CLASSIFICATIONS)[number];

const ALLOWED_TRANSITIONS: Record<DocIntelligenceStatus, readonly DocIntelligenceStatus[]> = {
  UPLOADED: ['QUEUED', 'PROCESSING', 'FAILED', 'CANCELLED'],
  QUEUED: ['PROCESSING', 'FAILED', 'CANCELLED'],
  PROCESSING: ['EXTRACTED', 'NEEDS_REVIEW', 'FAILED'],
  EXTRACTED: ['NEEDS_REVIEW', 'READY_FOR_ADAPTER', 'CANCELLED', 'PROCESSING'],
  NEEDS_REVIEW: ['EXTRACTED', 'NEEDS_REVIEW', 'READY_FOR_ADAPTER', 'CANCELLED', 'PROCESSING'],
  READY_FOR_ADAPTER: ['NEEDS_REVIEW', 'COMMITTED', 'CANCELLED', 'PROCESSING'],
  COMMITTED: [], // terminal: goods received on the linked GR
  FAILED: ['QUEUED', 'PROCESSING', 'CANCELLED'],
  CANCELLED: [],
};

export function canTransitionDocIntelligenceStatus(
  from: DocIntelligenceStatus,
  to: DocIntelligenceStatus,
): boolean {
  if (from === to) return true;
  return (ALLOWED_TRANSITIONS[from] ?? []).includes(to);
}

export function assertDocIntelligenceTransition(
  from: DocIntelligenceStatus,
  to: DocIntelligenceStatus,
): void {
  if (!canTransitionDocIntelligenceStatus(from, to)) {
    throw new Error(`Invalid document-intelligence transition: ${from} → ${to}`);
  }
}

/** Statuses where extraction (first run or re-run) is allowed — idempotent; no business commit. */
export function canReprocessDocIntelligence(status: DocIntelligenceStatus): boolean {
  return (
    status === 'FAILED' ||
    status === 'EXTRACTED' ||
    status === 'NEEDS_REVIEW' ||
    status === 'READY_FOR_ADAPTER' ||
    status === 'UPLOADED' ||
    status === 'QUEUED' ||
    status === 'PROCESSING'
  );
}

export function isTerminalDocIntelligenceStatus(status: DocIntelligenceStatus): boolean {
  return status === 'CANCELLED' || status === 'COMMITTED';
}

/**
 * Physical-file duplicate = same content hash.
 * Business-document duplicate = same external doc identity hints (number + party).
 * These are intentionally distinct.
 */
export type DuplicateKind = 'PHYSICAL_FILE' | 'BUSINESS_DOCUMENT';

export interface DocIntelligenceCorrection {
  path: string;
  previousValue: unknown;
  newValue: unknown;
  correctedBy: string;
  correctedAt: string;
  reason?: string;
}

export type DocFieldValidationStatus = 'EXTRACTED' | 'WARNED' | 'MISSING' | 'CORRECTED' | 'VALIDATED';

export interface DocIntelligenceProvenance {
  providerId: string;
  providerVersion?: string;
  pageNumber?: number;
  /** Inclusive page span when field spans multiple pages. */
  pageNumberEnd?: number;
  /** Bounding region when available (OCR later). */
  region?: { x: number; y: number; width: number; height: number };
  fieldConfidence?: number;
  validationStatus?: DocFieldValidationStatus;
  extractedAt: string;
  /** Field path this provenance applies to, e.g. header.externalDocumentNumber */
  fieldPath?: string;
}

export const DOC_LOT_REVIEW_STATUSES = [
  'EXTRACTED',
  'NEEDS_CONFIRMATION',
  'CONFIRMED',
  'UNREADABLE',
  'MISSING',
] as const;
export type DocLotReviewStatus = (typeof DOC_LOT_REVIEW_STATUSES)[number];

export const DOC_LOT_FLAGS = [
  'EXPIRED',
  'AMBIGUOUS_DATE',
  'MONTH_PRECISION',
  'MFG_AFTER_EXPIRY',
  'INVALID_DATE',
  'UNREADABLE',
  'CONFLICTING',
  'MISSING_BATCH',
  'MISSING_EXPIRY',
  'ASSOCIATION_AMBIGUOUS',
  /** Several lots on one line whose quantities are missing or do not add up to the line quantity. */
  'QUANTITY_UNCONFIRMED',
] as const;
export type DocLotFlag = (typeof DOC_LOT_FLAGS)[number];

/**
 * Proposed batch/expiry for human review. Not an InventoryLot.
 * Stock receipt remains goodsReceiptService.createGR → finalizeGR / lotService.
 */
export interface DocIntelligenceProposedLot {
  batchNumber: string | null;
  manufacturingDate: string | null;
  expiryDate: string | null;
  expiryPrecision: 'DAY' | 'MONTH' | 'UNKNOWN';
  originalExpiryText: string | null;
  originalMfgText: string | null;
  quantity: number | null;
  uom: string | null;
  sourcePage: number | null;
  fieldConfidence: number;
  reviewStatus: DocLotReviewStatus;
  flags: DocLotFlag[];
  labelAssociationNeedsConfirm?: boolean;
}

export interface DocIntelligenceExtractedLine {
  sourceLineNumber: number;
  /** Local catalogue SKU when the source column is explicitly SKU — never a supplier code. */
  sku?: string | null;
  supplierProductCode?: string | null;
  /** Manufacturer / MPN when present on the document — independent of catalogue match. */
  manufacturerCode?: string | null;
  barcode?: string | null;
  description?: string | null;
  brand?: string | null;
  packSize?: string | null;
  quantity?: number | null;
  /** Original document UoM text — preserve exactly; resolve to ERP UoM separately. */
  uom?: string | null;
  /**
   * Document unit cost / unit price from the supplier document (purchase side).
   * Never substitute ERP carrying cost or selling price during extraction/review.
   */
  unitPrice?: number | null;
  discount?: number | null;
  taxRate?: number | null;
  taxAmount?: number | null;
  lineTotal?: number | null;
  /**
   * Proposed lots for review only. Never inventory_batches / stock movements.
   * One product may have several lots; each stays a distinct proposed lot.
   */
  proposedLots?: DocIntelligenceProposedLot[];
  raw?: Record<string, unknown>;
  provenance?: DocIntelligenceProvenance[];
}

export interface DocIntelligenceExtractedHeader {
  documentTypeHint?: DocIntelligenceClassification | null;
  supplierName?: string | null;
  customerName?: string | null;
  externalDocumentNumber?: string | null;
  documentDate?: string | null;
  dueDate?: string | null;
  currency?: string | null;
  purchaseOrderReference?: string | null;
  deliveryReference?: string | null;
  taxId?: string | null;
  subtotal?: number | null;
  discountTotal?: number | null;
  freight?: number | null;
  taxTotal?: number | null;
  total?: number | null;
  /** Observed on the document only — never posted as a payment. */
  amountPaid?: number | null;
  outstandingBalance?: number | null;
  paymentStatus?: string | null;
  supplierReference?: string | null;
  goodsReceiptReference?: string | null;
  originalDocumentDateText?: string | null;
  originalDueDateText?: string | null;
  documentDateAmbiguous?: boolean;
  dueDateAmbiguous?: boolean;
  paymentTerms?: string | null;
  rawTextPreview?: string | null;
  provenance?: DocIntelligenceProvenance[];
}

/**
 * Durable hybrid lot-OCR pass marker. Bump DOCINT_LOT_ENRICHMENT_REVISION when the
 * Batch/Mfg/Expiry heal algorithm changes so stale staging docs are rescanned once.
 */
export const DOCINT_LOT_ENRICHMENT_REVISION = 1;

export type DocIntLotEnrichmentStatus =
  | 'COMPLETE'
  | 'UNAVAILABLE'
  | 'SKIPPED_NOT_PDF'
  | 'SKIPPED_COMPLETE';

export interface DocIntLotEnrichmentMeta {
  revision: number;
  status: DocIntLotEnrichmentStatus;
  at: string;
  ocrPageCount?: number;
}

export interface DocIntProductRegionMeta {
  revision: number;
  at: string;
  removedCount?: number;
}

export interface DocIntelligenceExtractionResult {
  providerId: string;
  providerVersion?: string;
  extractedAt: string;
  warnings: string[];
  header: DocIntelligenceExtractedHeader;
  lines: DocIntelligenceExtractedLine[];
  pageCount?: number;
  /** Hybrid page-OCR lot heal status — prevents stale BR-INV-011 on old extracts. */
  lotEnrichment?: DocIntLotEnrichmentMeta;
  /**
   * Product-vs-summary region sanitisation marker.
   * Bump DOCINT_PRODUCT_REGION_REVISION when rules change so stale staging is healed once.
   */
  productRegion?: DocIntProductRegionMeta;
}

export interface DocIntelligenceDuplicateHint {
  kind: DuplicateKind;
  otherDocumentId: string;
  note: string;
}

export interface DocIntelligenceReuseBlock {
  otherDocumentId: string;
  otherFilename: string | null;
  match: 'SAME_FILE' | 'SAME_INVOICE' | 'PROBABLE_INVOICE';
  /** True when goods were already received on the other upload. */
  otherReceived: boolean;
  purchaseOrderNumber: string | null;
  goodsReceiptNumber: string | null;
  /** PROBABLE_INVOICE only: fields that differ (e.g. total, date). */
  differences?: string[];
}

/** An administrator confirmed this upload is NOT the probable duplicate named here. */
export interface DocIntelligenceDuplicateOverride {
  otherDocumentId: string;
  at: string;
  by: string;
  reason: string;
}

/**
 * SSOT: an upload is "used" once it has a PO/GR, or goods were received (COMMITTED).
 * A cancelled upload never had a PO/GR (cancel is blocked once linked), so it is not used.
 */
export function docIntDocumentInUse(
  other: Pick<DocIntelligenceState, 'status' | 'linkedBusiness'> | null | undefined,
): boolean {
  if (!other) return false;
  if (other.status === 'COMMITTED') return true;
  if (other.status === 'CANCELLED') return false;
  return Boolean(other.linkedBusiness?.purchaseOrderId || other.linkedBusiness?.goodsReceiptId);
}

export function docIntReuseBlockMessage(block: DocIntelligenceReuseBlock): string {
  if (block.match === 'PROBABLE_INVOICE') {
    const used = block.otherReceived
      ? `goods were already received${block.goodsReceiptNumber ? ` on ${block.goodsReceiptNumber}` : ''}`
      : `it is already on ${block.goodsReceiptNumber ? `goods receipt ${block.goodsReceiptNumber}` : `purchase order ${block.purchaseOrderNumber ?? ''}`.trim()}`;
    const from = block.otherFilename ? ` "${block.otherFilename}"` : '';
    const diff = block.differences?.length ? ` (differs: ${block.differences.join(', ')})` : '';
    return `This is probably the same invoice as upload${from}${diff} — ${used}. An administrator must confirm it is a different invoice before it can be used.`;
  }
  const what = block.match === 'SAME_FILE' ? 'This same file' : 'This supplier invoice';
  const where = block.otherReceived
    ? `goods were already received${block.goodsReceiptNumber ? ` on ${block.goodsReceiptNumber}` : ''}`
    : block.goodsReceiptNumber
      ? `it is already on goods receipt ${block.goodsReceiptNumber}`
      : `it is already on purchase order ${block.purchaseOrderNumber ?? ''}`.trim();
  const from = block.otherFilename ? ` (upload "${block.otherFilename}")` : '';
  return `${what} was already used${from} — ${where}. It cannot be used again; cancel this upload.`;
}

export interface DocIntelligenceState {
  version: 1;
  status: DocIntelligenceStatus;
  classification: DocIntelligenceClassification;
  classificationSource: 'AUTO' | 'HUMAN';
  contentHash: string;
  detectedMimeType: string;
  originalFilename: string;
  revisionOfDocumentId?: string | null;
  physicalDuplicateOfDocumentId?: string | null;
  /** supplier|doc#|currency fingerprint for business-document duplicate detection */
  businessFingerprint?: string | null;
  businessDuplicateHints: DocIntelligenceDuplicateHint[];
  extraction?: DocIntelligenceExtractionResult | null;
  /** Snapshot of values before human edits (original extracted). */
  originalExtraction?: DocIntelligenceExtractionResult | null;
  corrections: DocIntelligenceCorrection[];
  /** Increment 2: supplier + line match results (staging only). */
  matching?: DocIntelligenceMatchingState | null;
  /** Set when a draft PO / draft GR (or later AP) was prepared via an adapter. */
  linkedBusiness?: {
    purchaseOrderId?: string | null;
    purchaseOrderNumber?: string | null;
    goodsReceiptId?: string | null;
    goodsReceiptNumber?: string | null;
    preparedAt?: string | null;
    preparedBy?: string | null;
    grPreparedAt?: string | null;
    grPreparedBy?: string | null;
    /** Set when the linked goods receipt is finalized — the document is then COMMITTED. */
    goodsReceivedAt?: string | null;
  } | null;
  /**
   * Another upload of the same file / same supplier invoice is already in use (PO, GR) or
   * received. This upload can never prepare a PO or GR — it may only be cancelled.
   */
  reuseBlock?: DocIntelligenceReuseBlock | null;
  /** Live duplicate matches across all lifecycle stages (active, cancelled, archived, purged). */
  duplicateMatches?: DocIntDuplicateMatch[];
  duplicateOverride?: DocIntelligenceDuplicateOverride | null;
  /** Cancellation, archive, legal hold, retention and purge records (stage is derived). */
  lifecycle?: DocIntLifecycleState | null;
  failureReason?: string | null;
  jobId?: string | null;
  statusHistory: Array<{
    from: DocIntelligenceStatus;
    to: DocIntelligenceStatus;
    at: string;
    by?: string | null;
    note?: string | null;
  }>;
  updatedAt: string;
}

/** Populated when draft PO/GR (or later AP) adapters run; idempotent keys only. */
export type DocIntelligenceLinkedBusiness = NonNullable<
  DocIntelligenceState['linkedBusiness']
>;

export function createInitialDocIntelligenceState(input: {
  contentHash: string;
  detectedMimeType: string;
  originalFilename: string;
  revisionOfDocumentId?: string | null;
  physicalDuplicateOfDocumentId?: string | null;
}): DocIntelligenceState {
  const now = new Date().toISOString();
  return {
    version: 1,
    status: 'UPLOADED',
    classification: 'UNKNOWN',
    classificationSource: 'AUTO',
    contentHash: input.contentHash,
    detectedMimeType: input.detectedMimeType,
    originalFilename: input.originalFilename,
    revisionOfDocumentId: input.revisionOfDocumentId ?? null,
    physicalDuplicateOfDocumentId: input.physicalDuplicateOfDocumentId ?? null,
    businessFingerprint: null,
    businessDuplicateHints: [],
    extraction: null,
    originalExtraction: null,
    corrections: [],
    matching: null,
    linkedBusiness: null,
    failureReason: null,
    jobId: null,
    statusHistory: [{ from: 'UPLOADED', to: 'UPLOADED', at: now, note: 'intake' }],
    updatedAt: now,
  };
}

export function applyDocIntelligenceStatus(
  state: DocIntelligenceState,
  to: DocIntelligenceStatus,
  opts?: { by?: string | null; note?: string | null },
): DocIntelligenceState {
  assertDocIntelligenceTransition(state.status, to);
  const now = new Date().toISOString();
  return {
    ...state,
    status: to,
    updatedAt: now,
    statusHistory: [
      ...state.statusHistory,
      { from: state.status, to, at: now, by: opts?.by ?? null, note: opts?.note ?? null },
    ],
  };
}

/** Normalize business-document fingerprint parts (not physical file hash). */
export function normalizeBusinessDocKey(parts: {
  externalDocumentNumber?: string | null;
  supplierId?: string | null;
  supplierName?: string | null;
  currency?: string | null;
}): string | null {
  const docNo = (parts.externalDocumentNumber ?? '').trim().toLowerCase();
  if (!docNo) return null;
  const supplier =
    (parts.supplierId ?? '').trim().toLowerCase() ||
    (parts.supplierName ?? '').trim().toLowerCase() ||
    '';
  const currency = (parts.currency ?? '').trim().toLowerCase() || '';
  return `${supplier}|${docNo}|${currency}`;
}

/**
 * True when matching + classification are complete enough for adapters.
 * Skipped lines are allowed; unmatched/ambiguous lines are not.
 */
/**
 * Recovery/identification notes are stored as diagnostics.
 * They must not force NEEDS_REVIEW when extraction and matching succeeded.
 */
export function isDocIntReviewBlockingWarning(warning: string): boolean {
  const w = warning.toLowerCase();
  if (w.startsWith('identified as ')) return false;
  if (w.startsWith('extraction summary:')) return false;
  if (w.includes('inflated ') && w.includes('content stream')) return false;
  if (w.includes('recovered embedded text from pdf streams')) return false;
  if (w.includes('independent stream recovery')) return false;
  if (w.includes('pdf-parse')) return false;
  if (w.includes('all pages were read')) return false;
  if (w.includes('photograph treated as product')) return false;
  if (w.startsWith('ocr engine:')) return false;
  if (w.startsWith('ocr preprocess:')) return false;
  if (w.startsWith('ocr multi-psm')) return false;
  if (w.includes('used local ocr') || w.includes('used local tesseract')) return false;
  if (w.includes('detected image rotation')) return false;
  if (w.includes('scanned pdf ocr needs page images')) return false;
  if (w.includes('photo/scan parse recovered')) return false;
  if (w.includes('using layout ocr product table')) return false;
  if (w.includes('no re-scan')) return false;
  // Soft summary is informational; detailed field review happens per line.
  if (w.startsWith('some fields need review') && w.includes('product line')) return false;
  return true;
}

export function isReadyForAdapter(state: DocIntelligenceState): boolean {
  if (state.classification === 'UNKNOWN') return false;
  if (!state.matching?.supplier?.supplierId) return false;
  const lines = state.matching.lines ?? [];
  if (lines.length === 0 && (state.extraction?.lines?.length ?? 0) > 0) return false;
  // Tabular/docs with lines: every non-skipped line must be auto/manual matched
  for (const line of lines) {
    if (line.status === 'SKIPPED') continue;
    if (!line.localProductId) return false;
  }
  // PDF quotation with no lines cannot draft PO lines — not ready
  if (lines.length === 0) return false;
  return true;
}
