/**
 * Cross-tenant goods transfer — shared domain SSOT.
 *
 * Two independent SMART-ERP-POS tenants (separate databases, possibly separate servers)
 * exchange goods through a digitally signed `.sptx` package. Nothing here touches a
 * database; this file is pure types, constants and transition rules used by the server
 * and the client.
 */

/** Package container format identifier and the only version this build accepts. */
export const SPTX_FORMAT = 'SPTX' as const;
export const SPTX_PACKAGE_VERSION = 1 as const;
export const SPTX_FILE_EXTENSION = '.sptx' as const;
/** Hard upload cap — a manifest with thousands of lines is still well under this. */
export const SPTX_MAX_PACKAGE_BYTES = 2 * 1024 * 1024;
export const SPTX_MAX_LINES = 2000;
export const SPTX_SIGNATURE_ALGORITHM = 'Ed25519' as const;
export const SPTX_HASH_ALGORITHM = 'SHA-256' as const;

/** GL clearing account shared by sender (debit) and receiver (credit). */
export const INTER_ENTITY_TRANSFER_CLEARING_ACCOUNT = '1350' as const;

/** Stock movement / posting identifiers (sender side). */
export const CROSS_TENANT_DISPATCH_REFERENCE_TYPE = 'CROSS_TENANT_DISPATCH' as const;
export const CROSS_TENANT_DISPATCH_ECONOMIC_EVENT = 'CROSS_TENANT_TRANSFER_OUT' as const;
/** Receiver side — the GRN itself is the posting document; this marks its origin. */
export const CROSS_TENANT_RECEIPT_REFERENCE_TYPE = 'CROSS_TENANT_RECEIPT' as const;

// ---------------------------------------------------------------------------
// Trusted trading partners
// ---------------------------------------------------------------------------

export const TRADING_PARTNER_TRUST_STATUSES = ['PENDING', 'ACTIVE', 'REVOKED'] as const;
export type TradingPartnerTrustStatus = (typeof TRADING_PARTNER_TRUST_STATUSES)[number];

export interface TradingPartner {
  id: string;
  partnerTenantId: string;
  partnerName: string;
  partnerReference: string;
  publicKey: string;
  keyFingerprint: string;
  keyVersion: number;
  keyAlgorithm: string;
  trustStatus: TradingPartnerTrustStatus;
  allowInbound: boolean;
  allowOutbound: boolean;
  autoCreateProducts: boolean;
  effectiveFrom: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revocationReason: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SigningKeySummary {
  id: string;
  keyId: string;
  algorithm: string;
  publicKey: string;
  fingerprint: string;
  version: number;
  status: 'ACTIVE' | 'RETIRED';
  createdAt: string;
  retiredAt: string | null;
}

/** What a tenant hands to a partner so the partner can register it as trusted. */
export interface TenantIdentityCard {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  keyId: string;
  keyAlgorithm: string;
  publicKey: string;
  keyFingerprint: string;
  keyVersion: number;
}

// ---------------------------------------------------------------------------
// Sender dispatch document
// ---------------------------------------------------------------------------

export const DISPATCH_STATUSES = [
  'DRAFT',
  'DISPATCH_AUTHORIZED',
  'EXPORTED',
  'ACKNOWLEDGED',
  'CANCELLED',
] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

export const DISPATCH_TRANSITIONS: Record<DispatchStatus, readonly DispatchStatus[]> = {
  DRAFT: ['DISPATCH_AUTHORIZED', 'CANCELLED'],
  DISPATCH_AUTHORIZED: ['EXPORTED'],
  EXPORTED: ['EXPORTED', 'ACKNOWLEDGED'],
  ACKNOWLEDGED: ['ACKNOWLEDGED'],
  CANCELLED: [],
};

export function canTransitionDispatch(from: DispatchStatus, to: DispatchStatus): boolean {
  return DISPATCH_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface DispatchLineInput {
  productId: string;
  /** Quantity in the unit the operator entered. */
  quantity: number;
  /** Unit of entry; null/undefined = product base unit. */
  uomId?: string | null;
  /** Pin a specific inventory batch (lot). Omit for FEFO. */
  inventoryBatchId?: string | null;
  notes?: string | null;
}

export interface CreateDispatchInput {
  partnerId: string;
  sourceStoreId?: string | null;
  dispatchDate?: string | null;
  notes?: string | null;
  lines: DispatchLineInput[];
}

export interface DispatchLine {
  id: string;
  dispatchId: string;
  lineNumber: number;
  productId: string;
  sku: string;
  barcode: string | null;
  productName: string;
  description: string | null;
  categoryName: string | null;
  quantityBase: number;
  baseUomName: string;
  uomId: string | null;
  uomName: string | null;
  conversionFactor: number;
  enteredQty: number;
  inventoryBatchId: string | null;
  lotNumber: string | null;
  expiryDate: string | null;
  manufacturingDate: string | null;
  unitCost: number;
  lineCost: number;
  notes: string | null;
}

export interface DispatchDocument {
  id: string;
  dispatchNumber: string;
  partnerId: string;
  partnerName: string;
  partnerTenantId: string;
  sourceStoreId: string | null;
  sourceStoreName: string | null;
  status: DispatchStatus;
  notes: string | null;
  dispatchDate: string;
  dispatchedBy: string | null;
  dispatchedByName: string | null;
  dispatchedAt: string | null;
  journalEntryId: string | null;
  totalCost: number;
  manifestSha256: string | null;
  exportedAt: string | null;
  exportCount: number;
  acknowledgedAt: string | null;
  acknowledgement: DispatchAcknowledgementSummary | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** Number of dispatch lines; populated on list summaries where `lines` is not loaded. */
  lineCount: number;
  lines: DispatchLine[];
}

export interface DispatchAcknowledgementSummary {
  receiverStatus: ImportStatus;
  receiverReference: string | null;
  acceptedQtyTotal: number;
  dispatchedQtyTotal: number;
  discrepancyCount: number;
  acknowledgedAt: string;
}

// ---------------------------------------------------------------------------
// Manifest — what travels inside the .sptx package
// ---------------------------------------------------------------------------

export interface SptxPartyIdentity {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
}

export interface SptxManifestLine {
  lineNumber: number;
  senderProductId: string;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category: string | null;
  quantityBase: number;
  baseUom: string;
  uom: string | null;
  conversionFactor: number;
  enteredQty: number;
  lotNumber: string | null;
  expiryDate: string | null;
  manufacturingDate: string | null;
  /** Sender inventory cost per base unit — transfer value, not a selling price. */
  unitCost: number;
  notes: string | null;
}

export interface SptxManifest {
  documentVersion: 1;
  transferUuid: string;
  createdAt: string;
  sender: SptxPartyIdentity;
  destination: SptxPartyIdentity;
  dispatch: {
    dispatchNumber: string;
    dispatchDate: string;
    dispatchedBy: string;
    dispatchedByName: string | null;
    sourceStoreCode: string | null;
    sourceStoreName: string | null;
    notes: string | null;
    totalCost: number;
    currency: string | null;
  };
  lines: SptxManifestLine[];
}

export interface SptxSignature {
  algorithm: typeof SPTX_SIGNATURE_ALGORITHM;
  keyId: string;
  keyFingerprint: string;
  keyVersion: number;
  /** base64 Ed25519 signature over canonical JSON of `manifest`. */
  value: string;
}

export interface SptxPackage {
  format: typeof SPTX_FORMAT;
  version: typeof SPTX_PACKAGE_VERSION;
  kind: 'TRANSFER' | 'ACKNOWLEDGEMENT';
  manifest: SptxManifest | SptxAcknowledgementManifest;
  integrity: { algorithm: typeof SPTX_HASH_ALGORITHM; manifestSha256: string };
  signature: SptxSignature;
}

/** Receiver → sender feedback so the sender can distinguish imported / verified / posted. */
export interface SptxAcknowledgementManifest {
  documentVersion: 1;
  transferUuid: string;
  createdAt: string;
  sender: SptxPartyIdentity;
  destination: SptxPartyIdentity;
  receiverStatus: ImportStatus;
  receiverReference: string | null;
  lines: Array<{
    lineNumber: number;
    senderProductId: string;
    dispatchedQty: number;
    acceptedQty: number;
    observedQty: number | null;
    discrepancies: Array<{ type: DiscrepancyType; difference: number; notes: string | null }>;
  }>;
}

// ---------------------------------------------------------------------------
// Receiver import document
// ---------------------------------------------------------------------------

export const IMPORT_STATUSES = [
  'IMPORTED',
  'PRODUCT_REVIEW_REQUIRED',
  'READY_FOR_VERIFICATION',
  'RECEIVING_IN_PROGRESS',
  'DISCREPANCY_REVIEW',
  'RECEIVED_PENDING_POSTING',
  'RECEIVED_POSTED',
  'REJECTED',
  'CANCELLED',
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export const IMPORT_TRANSITIONS: Record<ImportStatus, readonly ImportStatus[]> = {
  IMPORTED: ['PRODUCT_REVIEW_REQUIRED', 'READY_FOR_VERIFICATION', 'REJECTED', 'CANCELLED'],
  PRODUCT_REVIEW_REQUIRED: ['PRODUCT_REVIEW_REQUIRED', 'READY_FOR_VERIFICATION', 'REJECTED', 'CANCELLED'],
  READY_FOR_VERIFICATION: ['PRODUCT_REVIEW_REQUIRED', 'RECEIVING_IN_PROGRESS', 'DISCREPANCY_REVIEW', 'RECEIVED_PENDING_POSTING', 'REJECTED', 'CANCELLED'],
  RECEIVING_IN_PROGRESS: ['RECEIVING_IN_PROGRESS', 'DISCREPANCY_REVIEW', 'RECEIVED_PENDING_POSTING', 'READY_FOR_VERIFICATION', 'CANCELLED'],
  DISCREPANCY_REVIEW: ['DISCREPANCY_REVIEW', 'RECEIVING_IN_PROGRESS', 'RECEIVED_PENDING_POSTING', 'CANCELLED'],
  RECEIVED_PENDING_POSTING: ['RECEIVING_IN_PROGRESS', 'DISCREPANCY_REVIEW', 'RECEIVED_POSTED', 'CANCELLED'],
  RECEIVED_POSTED: [],
  REJECTED: [],
  CANCELLED: [],
};

export function canTransitionImport(from: ImportStatus, to: ImportStatus): boolean {
  return IMPORT_TRANSITIONS[from]?.includes(to) ?? false;
}

export const IMPORT_TERMINAL_STATUSES: readonly ImportStatus[] = ['RECEIVED_POSTED', 'REJECTED', 'CANCELLED'];

export const PRODUCT_MATCH_STATUSES = [
  'MATCHED_MAPPING',
  'MATCHED_BARCODE',
  'MATCHED_SKU',
  'MATCHED_MANUAL',
  'MISSING_FROM_CATALOGUE',
  'AMBIGUOUS_MATCH',
  'INVALID_PRODUCT_DATA',
  'UOM_INCOMPATIBLE',
] as const;
export type ProductMatchStatus = (typeof PRODUCT_MATCH_STATUSES)[number];

export const LINE_RESOLUTION_STATUSES = ['UNRESOLVED', 'RESOLVED', 'HELD', 'REJECTED'] as const;
export type LineResolutionStatus = (typeof LINE_RESOLUTION_STATUSES)[number];

export const PRODUCT_CREATE_POLICIES = ['MANAGER_APPROVAL', 'TRUSTED_SENDER_AUTO_CREATE'] as const;
export type ProductCreatePolicy = (typeof PRODUCT_CREATE_POLICIES)[number];
export const DEFAULT_PRODUCT_CREATE_POLICY: ProductCreatePolicy = 'MANAGER_APPROVAL';

export interface MatchCandidate {
  productId: string;
  sku: string;
  barcode: string | null;
  name: string;
  baseUomName: string | null;
  matchedOn: 'MAPPING' | 'BARCODE' | 'SKU';
}

export interface ImportLine {
  id: string;
  importId: string;
  lineNumber: number;
  // Immutable sender data (signed)
  senderProductId: string;
  senderSku: string;
  senderBarcode: string | null;
  senderProductName: string;
  senderDescription: string | null;
  senderCategory: string | null;
  senderQtyBase: number;
  senderBaseUom: string;
  senderUomName: string | null;
  senderConversionFactor: number;
  senderEnteredQty: number;
  senderLotNumber: string | null;
  senderExpiryDate: string | null;
  senderUnitCost: number;
  // Receiver product resolution
  matchStatus: ProductMatchStatus;
  matchCandidates: MatchCandidate[];
  localProductId: string | null;
  localProductName: string | null;
  localSku: string | null;
  localBaseUomName: string | null;
  resolutionStatus: LineResolutionStatus;
  resolvedBy: string | null;
  resolvedAt: string | null;
  holdReason: string | null;
  // Receiver verification (separate from sender data)
  observedQty: number | null;
  acceptedQty: number | null;
  rejectedQty: number | null;
  observedLotNumber: string | null;
  observedExpiryDate: string | null;
  verifiedBy: string | null;
  verifiedAt: string | null;
  goodsReceiptItemId: string | null;
  discrepancies: ImportDiscrepancy[];
}

export const DISCREPANCY_TYPES = [
  'SHORTAGE',
  'EXCESS',
  'DAMAGE',
  'WRONG_PRODUCT',
  'WRONG_BATCH',
  'EXPIRED_GOODS',
  'UOM_MISMATCH',
  'OTHER',
] as const;
export type DiscrepancyType = (typeof DISCREPANCY_TYPES)[number];

export const DISCREPANCY_STATUSES = ['OPEN', 'APPROVED', 'REJECTED'] as const;
export type DiscrepancyStatus = (typeof DISCREPANCY_STATUSES)[number];

export interface ImportDiscrepancy {
  id: string;
  importId: string;
  importLineId: string;
  discrepancyType: DiscrepancyType;
  senderQty: number;
  observedQty: number;
  difference: number;
  notes: string | null;
  status: DiscrepancyStatus;
  recordedBy: string | null;
  recordedAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  resolutionNotes: string | null;
}

export interface ImportDocument {
  id: string;
  transferUuid: string;
  senderTenantId: string;
  senderTenantSlug: string;
  senderName: string;
  partnerId: string;
  dispatchNumber: string;
  dispatchDate: string;
  packageSha256: string;
  signatureKeyFingerprint: string;
  signatureVerifiedAt: string;
  destinationStoreId: string | null;
  destinationStoreName: string | null;
  goodsReceiptId: string | null;
  goodsReceiptNumber: string | null;
  goodsReceiptStatus: string | null;
  status: ImportStatus;
  importedBy: string | null;
  importedByName: string | null;
  importedAt: string;
  postedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  version: number;
  lines: ImportLine[];
  summary: ImportSummary;
}

export interface ImportSummary {
  totalLines: number;
  matched: number;
  missing: number;
  ambiguous: number;
  invalid: number;
  uomIncompatible: number;
  held: number;
  readyForVerification: number;
  verified: number;
  discrepancies: number;
  openDiscrepancies: number;
  dispatchedQtyTotal: number;
  acceptedQtyTotal: number;
  outstandingQtyTotal: number;
}

export interface ImportEvent {
  id: string;
  scope: 'DISPATCH' | 'IMPORT' | 'PARTNER';
  entityId: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  userId: string | null;
  userRole: string | null;
  correlationId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

/** Pre-import preview returned by validate — nothing persisted. */
export interface ImportPreview {
  valid: boolean;
  errors: string[];
  warnings: string[];
  transferUuid: string | null;
  sender: SptxPartyIdentity | null;
  destination: SptxPartyIdentity | null;
  dispatch: SptxManifest['dispatch'] | null;
  partner: { id: string; partnerName: string; trustStatus: TradingPartnerTrustStatus } | null;
  signatureVerified: boolean;
  destinationMatches: boolean;
  alreadyImported: { importId: string; status: ImportStatus; goodsReceiptNumber: string | null } | null;
  lines: Array<{
    lineNumber: number;
    senderProductId: string;
    sku: string;
    barcode: string | null;
    name: string;
    quantityBase: number;
    baseUom: string;
    lotNumber: string | null;
    expiryDate: string | null;
    matchStatus: ProductMatchStatus;
    localProductId: string | null;
    localProductName: string | null;
    candidates: MatchCandidate[];
  }>;
  summary: Pick<ImportSummary, 'totalLines' | 'matched' | 'missing' | 'ambiguous' | 'invalid' | 'uomIncompatible'>;
}

export interface VerifyLineInput {
  observedQty: number;
  acceptedQty: number;
  observedLotNumber?: string | null;
  observedExpiryDate?: string | null;
  discrepancies?: Array<{ type: DiscrepancyType; quantity?: number | null; notes?: string | null }>;
}
