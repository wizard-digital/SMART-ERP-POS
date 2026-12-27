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
import { docIntCodeIsBatchNumber, productDescriptionConflicts, productSuggestionScore } from './documentIntelligenceProductSuggestions.js';
import {
  docIntFieldReviews,
  docIntLineAmountReconciles,
  docIntLineNeedsFieldReview,
  docIntReviewContext,
  type DocIntFieldVerification,
} from './documentIntelligenceFieldReview.js';
export { docIntLineAmountReconciles } from './documentIntelligenceFieldReview.js';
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
  PROCESSING: ['EXTRACTED', 'NEEDS_REVIEW', 'FAILED', 'CANCELLED'],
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
  /** A d/m date read in the day/month order the same document's unambiguous dates prove. */
  'DATE_ORDER_INFERRED',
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
  /** Values the operator entered. Null records a field the operator deliberately cleared. */
  operatorValues?: Partial<Record<'batch' | 'expiry' | 'manufacturing', string | null>>;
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
  /** Operator checked this line's values against the source (required for photo lines flagged for review). */
  reviewConfirmed?: boolean;
  /** Independent operator decisions, keyed by field. */
  fieldVerifications?: Record<string, DocIntFieldVerification>;
  /** Fields changed by an operator; each changed field needs its own confirmation. */
  editedReviewFields?: string[];
  /** Fields the operator corrected directly, excluding dependent calculated fields. */
  directReviewFields?: string[];
  /** Operator edited this line's lots; automatic reading must not restore or replace them. */
  operatorLotsEdited?: boolean;
  /** Number of corrections recorded before a label photo replaced this line's lots. */
  lotCorrectionOffset?: number;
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
  documentDateCorrected?: boolean;
  dueDateCorrected?: boolean;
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
  if (w.startsWith('photo geometry:')) return false;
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

const DOCINT_HEADER_TEXT_FIELDS = [
  'supplierName',
  'customerName',
  'externalDocumentNumber',
  'documentDate',
  'dueDate',
  'currency',
  'purchaseOrderReference',
  'deliveryReference',
  'taxId',
  'paymentStatus',
  'supplierReference',
  'goodsReceiptReference',
  'paymentTerms',
] as const;
const DOCINT_HEADER_NUMBER_FIELDS = [
  'subtotal',
  'discountTotal',
  'freight',
  'taxTotal',
  'total',
  'amountPaid',
  'outstandingBalance',
] as const;
const DOCINT_LINE_TEXT_FIELDS = [
  'sku',
  'supplierProductCode',
  'manufacturerCode',
  'barcode',
  'description',
  'brand',
  'packSize',
  'uom',
] as const;
const DOCINT_LINE_NUMBER_FIELDS = ['quantity', 'unitPrice', 'discount', 'taxRate', 'taxAmount', 'lineTotal'] as const;

export type DocIntCorrectionTarget =
  | { kind: 'header'; field: string; value: string | number | null; path: string }
  | { kind: 'line'; index: number; sourceLineNumber: number; field: string; value: unknown; path: string };

function correctionValue(field: string, numeric: boolean, raw: unknown): string | number | null {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
  if (numeric) {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.replace(/,/g, '').trim()) : NaN;
    if (!Number.isFinite(n)) throw new Error(`${field} must be a number`);
    return n;
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') throw new Error(`${field} must be text`);
  const s = String(raw).trim();
  if (s.length > 500) throw new Error(`${field} is too long`);
  return s;
}

/**
 * The only fields an operator may correct. Lines are addressed by printed line number
 * (`lineNo.<n>.<field>`) — `lines.<index>.<field>` is accepted for existing rows only.
 * Line numbers themselves are never editable: matching, PO and GR rows are keyed by them.
 */
export function resolveDocIntCorrection(
  path: string,
  rawValue: unknown,
  lines: ReadonlyArray<Pick<DocIntelligenceExtractedLine, 'sourceLineNumber'>>,
): DocIntCorrectionTarget {
  const header = /^header\.([A-Za-z]+)$/.exec(path);
  if (header) {
    const field = header[1]!;
    const numeric = (DOCINT_HEADER_NUMBER_FIELDS as readonly string[]).includes(field);
    if (!numeric && !(DOCINT_HEADER_TEXT_FIELDS as readonly string[]).includes(field)) {
      throw new Error(`header.${field} cannot be corrected`);
    }
    return { kind: 'header', field, value: correctionValue(field, numeric, rawValue), path };
  }
  const line = /^(lineNo|lines)\.(\d{1,6})\.([A-Za-z]+)$/.exec(path);
  if (!line) throw new Error(`Unsupported correction path: ${path}`);
  const [, mode, ref, field] = line as unknown as [string, string, string, string];
  const index =
    mode === 'lineNo' ? lines.findIndex((l) => Number(l.sourceLineNumber) === Number(ref)) : Number(ref);
  if (index < 0 || index >= lines.length) throw new Error(`No extraction line ${mode === 'lineNo' ? 'numbered' : 'at index'} ${ref}`);
  const sourceLineNumber = Number(lines[index]!.sourceLineNumber);
  const canonical = `lineNo.${sourceLineNumber}.${field}`;
  if (field === 'proposedLots') {
    if (!Array.isArray(rawValue)) throw new Error('proposedLots must be an array');
    return { kind: 'line', index, sourceLineNumber, field, value: rawValue, path: canonical };
  }
  if (field === 'lotFieldCorrection') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new Error('Correct one batch or expiry field at a time');
    }
    const v = rawValue as Record<string, unknown>;
    if (v.field !== 'batch' && v.field !== 'expiry') throw new Error('Only batch and expiry can be corrected here');
    if (typeof v.lotIndex !== 'number' || !Number.isInteger(v.lotIndex) || v.lotIndex < 0 || v.lotIndex > 999) {
      throw new Error('Invalid batch index');
    }
    if (v.value !== null && typeof v.value !== 'string') throw new Error('Enter a value for the correction');
    if (v.expected !== undefined && typeof v.expected !== 'string') throw new Error('Invalid field snapshot');
    return {
      kind: 'line',
      index,
      sourceLineNumber,
      field,
      value: {
        field: v.field,
        lotIndex: v.lotIndex,
        value: v.value,
        ...(v.expected !== undefined ? { expected: v.expected } : {}),
      },
      path: `lineNo.${sourceLineNumber}.proposedLots`,
    };
  }
  if (field === 'reviewConfirmed') {
    if (typeof rawValue !== 'boolean') throw new Error('reviewConfirmed must be true or false');
    return { kind: 'line', index, sourceLineNumber, field, value: rawValue, path: canonical };
  }
  if (field === 'fieldVerification') {
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw new Error('Verify one field at a time');
    }
    const v = rawValue as Record<string, unknown>;
    if (typeof v.field !== 'string' || !/^(description|quantity|unit|unitPrice|lineTotal|batch|expiry)(:\d{1,3})?$/.test(v.field)) {
      throw new Error('Verify one field at a time');
    }
    if (typeof v.value !== 'string') throw new Error('The value to verify is required');
    if (v.decision !== undefined && v.decision !== 'verified' && v.decision !== 'left_blank') {
      throw new Error('Unsupported verification decision');
    }
    return {
      kind: 'line',
      index,
      sourceLineNumber,
      field,
      value: { field: v.field, value: v.value, decision: v.decision ?? 'verified' },
      path: `lineNo.${sourceLineNumber}.verify.${v.field}`,
    };
  }
  const numeric = (DOCINT_LINE_NUMBER_FIELDS as readonly string[]).includes(field);
  if (!numeric && !(DOCINT_LINE_TEXT_FIELDS as readonly string[]).includes(field)) {
    throw new Error(`Line field ${field} cannot be corrected`);
  }
  return { kind: 'line', index, sourceLineNumber, field, value: correctionValue(field, numeric, rawValue), path: canonical };
}

const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function lineArithmeticMismatch(lines: DocIntelligenceExtractedLine[]): string | null {
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const bad = lines.filter((l) => docIntLineAmountReconciles(l) === false);
  if (!bad.length) return null;
  const l = bad[0];
  const others = bad.length > 1 ? ` (${bad.length - 1} more line${bad.length > 2 ? 's' : ''} also do not add up)` : '';
  return `Line ${l.sourceLineNumber}${l.description ? ` (${l.description})` : ''}: ${fmt(l.quantity!)} × ${fmt(l.unitPrice!)} = ${fmt(l.quantity! * l.unitPrice!)} but the line amount is ${fmt(l.lineTotal!)} — quantity or price misread${others}. Correct the line.`;
}

/**
 * Amounts that do not reconcile: a line whose quantity × price is not its amount, or lines vs
 * printed totals (a missing or duplicated product row). Accepts any legitimate reading of the
 * header (pre-/post-tax, discount, freight); null when it reconciles or cannot be checked.
 */
export function docIntTotalsMismatch(state: Pick<DocIntelligenceState, 'extraction'>): string | null {
  const lines = state.extraction?.lines ?? [];
  const perLine = lineArithmeticMismatch(lines);
  if (perLine) return perLine;
  const h = state.extraction?.header;
  const subtotal = finiteOrNull(h?.subtotal);
  const total = finiteOrNull(h?.total);
  if (!lines.length || (subtotal == null && total == null)) return null;
  let sum = 0;
  for (const l of lines) {
    const amount =
      finiteOrNull(l.lineTotal) ??
      (finiteOrNull(l.quantity) != null && finiteOrNull(l.unitPrice) != null ? l.quantity! * l.unitPrice! : null);
    if (amount == null) return null;
    sum += amount;
  }
  const tax = finiteOrNull(h?.taxTotal) ?? 0;
  const discount = finiteOrNull(h?.discountTotal) ?? 0;
  const freight = finiteOrNull(h?.freight) ?? 0;
  const readings = [
    subtotal,
    subtotal != null ? subtotal - discount : null,
    total,
    total != null ? total - tax : null,
    total != null ? total - tax - freight + discount : null,
  ].filter((v): v is number => v != null);
  const tolerance = 0.01 * lines.length + 0.01;
  if (readings.some((r) => Math.abs(r - sum) <= tolerance)) return null;
  const printed = subtotal ?? total!;
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return `Line amounts add up to ${fmt(sum)} but the document shows ${subtotal != null ? 'subtotal' : 'total'} ${fmt(printed)} — a row may be missing, duplicated or misread. Correct the lines or the printed total.`;
}

const STORED_TOTALS_WARNING = /^Line totals \(.*\) do not equal document total \(/i;
const STORED_SUMMARY = /^(?:Some fields need review\.|Extraction summary:)\s/i;

function liveSummary(summary: string, lines: DocIntelligenceExtractedLine[]): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const withLots = lines.filter((l) =>
    (l.proposedLots ?? []).some((p) => p.batchNumber || p.expiryDate || p.originalExpiryText),
  ).length;
  const needConfirm = lines.reduce(
    (n, l) =>
      n +
      (l.proposedLots ?? []).filter(
        (p) =>
          p.reviewStatus === 'NEEDS_CONFIRMATION' ||
          p.flags.includes('AMBIGUOUS_DATE') ||
          p.flags.includes('ASSOCIATION_AMBIGUOUS'),
      ).length,
    0,
  );
  let s = summary.replace(/\b\d+ product lines? extracted/, `${plural(lines.length, 'product line')} extracted`);
  s = withLots
    ? s.replace(/\b\d+ with batch\/expiry/, `${withLots} with batch/expiry`)
    : s.replace(/;\s*\d+ with batch\/expiry/, '');
  s = needConfirm
    ? s.replace(/\b\d+ batch\/expiry values? need confirmation/, `${plural(needConfirm, 'batch/expiry value')} need confirmation`)
    : s.replace(/;?\s*\d+ batch\/expiry values? need confirmation/, '');
  if (/batch\/expiry read from page images|no batch\/expiry (?:found|associated) (?:on|from) page images/.test(s)) {
    if (withLots > 0) {
      s = s.replace(
        /batch\/expiry read from page images|no batch\/expiry (?:found|associated) (?:on|from) page images/,
        `${withLots} with batch/expiry`,
      );
    } else {
      s = s.replace('batch/expiry read from page images', 'no batch/expiry found on page images');
    }
  }
  if (!needConfirm && !/photo\/OCR confidence/i.test(s)) s = s.replace(/^Some fields need review\./i, 'Extraction summary:');
  return s;
}

/**
 * Extraction warnings as the operator should see them now. Counts and totals written at parse
 * time go stale once lines change (product-region heal, lot scan, corrections), so they are
 * always read live from the current lines.
 */
export function docIntDisplayWarnings(state: Pick<DocIntelligenceState, 'extraction'>): string[] {
  const lines = state.extraction?.lines ?? [];
  // A photo line the operator confirmed no longer needs its reader's review note.
  const checked = lines
    .filter((l) => docIntPhotoReviewLine(l) && l.reviewConfirmed === true)
    .map((l) => `Line ${l.sourceLineNumber} (`);
  const stored = (state.extraction?.warnings ?? [])
    .filter((w) => !STORED_TOTALS_WARNING.test(w))
    .filter((w) => !checked.some((prefix) => w.startsWith(prefix)))
    .map((w) => (STORED_SUMMARY.test(w) ? liveSummary(w, lines) : STORED_PHOTO_SUMMARY.test(w) ? livePhotoSummary(state) : w));
  const totals = docIntTotalsMismatch(state);
  const unconfirmed = docIntUnconfirmedValues(state);
  return [...stored, ...(totals ? [totals] : []), ...(unconfirmed ? [unconfirmed] : [])];
}

const STORED_PHOTO_SUMMARY = /^Photo table: \d+ line\(s\) read, /;

function livePhotoSummary(state: Pick<DocIntelligenceState, 'extraction'>): string {
  const lines = state.extraction?.lines ?? [];
  const photo = lines.filter((l) => (l.raw as { photoTable?: unknown } | undefined)?.photoTable != null);
  const review = photo.filter((l) => docIntPhotoReviewLine(l));
  const checked = review.filter((l) => l.reviewConfirmed === true).length;
  let s =
    `Photo table: ${photo.length} line(s) read, ${photo.length - review.length} confirmed by qty × rate = amount, ` +
    `${review.length - checked} need review${checked ? `, ${checked} checked by you` : ''}.`;
  const total = finiteOrNull(state.extraction?.header?.total);
  const allAmounts = lines.every(
    (l) => finiteOrNull(l.lineTotal) != null || (finiteOrNull(l.quantity) != null && finiteOrNull(l.unitPrice) != null),
  );
  if (total != null && lines.length && allAmounts && !docIntTotalsMismatch(state)) {
    s += ` Line amounts match the printed total ${total}.`;
  }
  return s;
}

/** Photo-read lines the reader flagged for review (a value computed, unreadable or ambiguous). */
export function docIntPhotoReviewLine(l: Pick<DocIntelligenceExtractedLine, 'raw'>): boolean {
  const photo = (l.raw as { photoTable?: { status?: unknown } } | undefined)?.photoTable;
  return photo?.status === 'review';
}

/** Lines whose uncertain fields the operator has not verified individually; null when none. */
export function docIntUnconfirmedValues(
  state: Pick<DocIntelligenceState, 'extraction'> &
    Partial<Pick<DocIntelligenceState, 'matching' | 'linkedBusiness' | 'status'>>,
): string | null {
  const historical =
    Boolean(state.linkedBusiness?.purchaseOrderId || state.linkedBusiness?.goodsReceiptId) ||
    state.status === 'COMMITTED' ||
    state.status === 'CANCELLED';
  const open = (state.extraction?.lines ?? []).filter((l) => {
    if (historical && l.reviewConfirmed === true && !l.fieldVerifications) return false;
    if (state.matching?.lines?.some((m) => Number(m.sourceLineNumber) === Number(l.sourceLineNumber) && m.status === 'SKIPPED')) {
      return false;
    }
    return docIntLineNeedsFieldReview(l, docIntReviewContext(state, l.sourceLineNumber));
  });
  if (!open.length) return null;
  const nums = open.map((l) => l.sourceLineNumber).join(', ');
  return `Line${open.length > 1 ? 's' : ''} ${nums}: values read from the photo were not all printed clearly. Check ${open.length > 1 ? 'each line' : 'the line'} against the photo, correct any wrong value, then confirm each field.`;
}

/** True when every required field of the line has its own valid verification. */
export function docIntAllRequiredFieldsVerified(
  line: DocIntelligenceExtractedLine,
  state: Pick<DocIntelligenceState, 'matching'>,
): boolean {
  return docIntFieldReviews(line, docIntReviewContext(state, line.sourceLineNumber)).every((f) => !f.unresolved);
}

/** First reason the document cannot be marked ready on its figures; null when they are settled. */
export function docIntReviewBlocker(state: Pick<DocIntelligenceState, 'extraction'>): string | null {
  return docIntTotalsMismatch(state) ?? docIntUnconfirmedValues(state);
}

export function docIntAutomaticProductConflict(state: DocIntelligenceState): string | null {
  for (const line of state.matching?.lines ?? []) {
    if (!line.localProductId || line.status === 'SKIPPED' || line.status === 'MATCHED_MANUAL') continue;
    const ext = state.extraction?.lines?.find((l) => Number(l.sourceLineNumber) === Number(line.sourceLineNumber));
    const product = line.candidates?.find((c) => c.productId === line.localProductId);
    if (!ext || !product) continue;
    const conflicts = productDescriptionConflicts(ext.description, product.name);
    if (conflicts.length) {
      return `Line ${line.sourceLineNumber}: matched product "${product.name}" differs from "${ext.description}" (${conflicts.join(', ')}). Select the correct product.`;
    }
    if (
      state.status !== 'COMMITTED' &&
      (line.matchedOn === 'MAPPING' || line.matchedOn === 'SUPPLIER_CODE') &&
      docIntCodeIsBatchNumber(ext) &&
      productSuggestionScore(ext.description, product.name) < 0.8
    ) {
      return `Line ${line.sourceLineNumber}: matched product "${product.name}" was selected using batch number "${ext.supplierProductCode}". Select the correct product for "${ext.description}".`;
    }
  }
  return null;
}

export function isReadyForAdapter(state: DocIntelligenceState): boolean {
  if (docIntReviewBlocker(state)) return false;
  if (docIntAutomaticProductConflict(state)) return false;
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
  // Every extracted product row needs a matching row (matched or skipped) — none silently left out.
  const covered = new Set(lines.map((l) => l.sourceLineNumber));
  if ((state.extraction?.lines ?? []).some((e) => !covered.has(e.sourceLineNumber))) return false;
  return true;
}
