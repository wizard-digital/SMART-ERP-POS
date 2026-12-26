/**
 * Document Intelligence lifecycle & retention governance — single source of rules for API and UI.
 *
 * Lifecycle stage is derived, never a new status: ACTIVE → CANCELLED → ARCHIVED → PURGED.
 * - CANCELLED / COMMITTED stay the existing terminal statuses.
 * - ARCHIVED is an overlay recorded in state.lifecycle.archive (previous status kept).
 * - Restore clears the overlay and returns the recorded status — never ACTIVE.
 * - PURGED removes the original file and extracted content; the row, status history,
 *   lifecycle events and a minimal identity (hash + invoice identity) are retained as evidence.
 *
 * Retention is configurable per jurisdiction and tenant, but a tenant may only lengthen it.
 */
import type {
  DocIntelligenceClassification,
  DocIntelligenceState,
  DocIntelligenceStatus,
} from './documentIntelligenceSsot.js';

export type DocIntLifecycleStage = 'ACTIVE' | 'COMPLETED' | 'CANCELLED' | 'ARCHIVED' | 'PURGED';

export const DOC_INT_LIFECYCLE_FILTERS = ['active', 'completed', 'cancelled', 'archived', 'all'] as const;
export type DocIntLifecycleFilter = (typeof DOC_INT_LIFECYCLE_FILTERS)[number];

export interface DocIntArchiveRecord {
  archivedAt: string;
  archivedBy: string;
  reason: string;
  previousStatus: DocIntelligenceStatus;
  restoredAt?: string | null;
  restoredBy?: string | null;
  restoreReason?: string | null;
}

export interface DocIntLegalHoldRecord {
  placedAt: string;
  placedBy: string;
  reason: string;
  releasedAt?: string | null;
  releasedBy?: string | null;
  releaseReason?: string | null;
}

export interface DocIntRetentionExtension {
  /** YYYY-MM-DD — retention runs at least until this date. */
  until: string;
  at: string;
  by: string;
  reason: string;
}

/** Minimal business identity retained after purge so duplicate protection survives destruction. */
export interface DocIntInvoiceIdentity {
  supplierId: string | null;
  supplierName: string | null;
  documentNumber: string | null;
  documentDate: string | null;
  currency: string | null;
  total: number | null;
}

export interface DocIntPurgeRecord {
  status: 'IN_PROGRESS' | 'COMPLETED';
  claimId: string;
  startedAt: string;
  completedAt?: string | null;
  by: string;
  fileRemoved: boolean;
  /** Other document rows that still reference the same stored file (file kept). */
  fileSharedWith: string[];
  evidence: {
    contentHash: string;
    originalFilename: string;
    mimeType: string;
    size: number;
    classification: DocIntelligenceClassification;
    identity: DocIntInvoiceIdentity;
    retentionCategory: DocIntRetentionCategory;
    retentionExpiredOn: string | null;
  };
}

export type DocIntLifecycleAction =
  | 'CANCEL'
  | 'ARCHIVE'
  | 'RESTORE'
  | 'LEGAL_HOLD_PLACED'
  | 'LEGAL_HOLD_RELEASED'
  | 'RETENTION_EXTENDED'
  | 'DUPLICATE_OVERRIDE'
  | 'PURGED';

export interface DocIntLifecycleEvent {
  at: string;
  by: string;
  action: DocIntLifecycleAction;
  reason: string | null;
  fromStage: DocIntLifecycleStage;
  toStage: DocIntLifecycleStage;
  detail?: Record<string, unknown> | null;
}

export interface DocIntLifecycleState {
  cancellation?: { at: string; by: string | null; reason: string | null } | null;
  archive?: DocIntArchiveRecord | null;
  archiveHistory?: DocIntArchiveRecord[];
  legalHold?: DocIntLegalHoldRecord | null;
  legalHoldHistory?: DocIntLegalHoldRecord[];
  retentionExtensions?: DocIntRetentionExtension[];
  purge?: DocIntPurgeRecord | null;
  events?: DocIntLifecycleEvent[];
}

type LifecycleCarrier = Pick<DocIntelligenceState, 'status'> & {
  lifecycle?: DocIntLifecycleState | null;
};

/** The current archive record. Only a JSON object counts — the same rule as the list SQL. */
export function docIntActiveArchive(state: Pick<LifecycleCarrier, 'lifecycle'>): DocIntArchiveRecord | null {
  const archive: unknown = state.lifecycle?.archive;
  return archive != null && typeof archive === 'object' && !Array.isArray(archive)
    ? (archive as DocIntArchiveRecord)
    : null;
}

export function docIntLifecycleStage(state: LifecycleCarrier): DocIntLifecycleStage {
  if (state.lifecycle?.purge?.status === 'COMPLETED') return 'PURGED';
  if (docIntActiveArchive(state)) return 'ARCHIVED';
  if (state.status === 'CANCELLED') return 'CANCELLED';
  if (state.status === 'COMMITTED') return 'COMPLETED';
  return 'ACTIVE';
}

/** Archived or purged → read-only: no workbench action may change it. */
export function docIntLifecycleReadOnlyReason(state: LifecycleCarrier): string | null {
  const stage = docIntLifecycleStage(state);
  if (stage === 'PURGED') return 'Purged — the original file and extracted data were destroyed under the retention policy.';
  if (stage === 'ARCHIVED') return 'Archived — read-only. An administrator can restore it to its previous state.';
  return null;
}

export function docIntLifecycleStageLabel(stage: DocIntLifecycleStage): string {
  switch (stage) {
    case 'ACTIVE':
      return 'Active';
    case 'COMPLETED':
      return 'Completed';
    case 'CANCELLED':
      return 'Cancelled';
    case 'ARCHIVED':
      return 'Archived';
    case 'PURGED':
      return 'Purged';
  }
}

export function docIntMatchesLifecycleFilter(state: LifecycleCarrier, filter: DocIntLifecycleFilter): boolean {
  const stage = docIntLifecycleStage(state);
  switch (filter) {
    case 'all':
      return true;
    case 'active':
      return stage === 'ACTIVE';
    case 'completed':
      return stage === 'COMPLETED';
    case 'cancelled':
      return stage === 'CANCELLED';
    case 'archived':
      return stage === 'ARCHIVED' || stage === 'PURGED';
  }
}

// ---------------------------------------------------------------------------
// Retention policy
// ---------------------------------------------------------------------------

export type DocIntRetentionCategory =
  | 'FAILED_NON_BUSINESS'
  | 'ACCIDENTAL_DUPLICATE'
  | 'TAX_RECORD'
  | 'GENERAL'
  | 'LINKED_BUSINESS';

export type DocIntTaxPeriod = 'FY_JULY_JUNE' | 'CALENDAR_YEAR' | 'MONTH';

export interface DocIntRetentionPolicy {
  jurisdiction: string;
  taxPeriod: DocIntTaxPeriod;
  failedNonBusinessDays: number;
  accidentalDuplicateDays: number;
  taxRecordYearsAfterPeriod: number;
  generalDays: number;
}

/**
 * Jurisdiction baselines (minimums). Uganda: tax records are kept at least five years after the
 * end of the tax period they relate to (income-tax year July–June). This is a floor, not a
 * licence to destroy records after five years — tenants may lengthen every period.
 */
export const DOC_INT_JURISDICTION_BASELINES: Readonly<Record<string, DocIntRetentionPolicy>> = {
  UG: {
    jurisdiction: 'UG',
    taxPeriod: 'FY_JULY_JUNE',
    failedNonBusinessDays: 90,
    accidentalDuplicateDays: 90,
    taxRecordYearsAfterPeriod: 5,
    generalDays: 365,
  },
};

export const DOC_INT_DEFAULT_JURISDICTION = 'UG';

const NUMERIC_POLICY_KEYS = [
  'failedNonBusinessDays',
  'accidentalDuplicateDays',
  'taxRecordYearsAfterPeriod',
  'generalDays',
] as const;

/** Merge a tenant override onto the jurisdiction baseline. Overrides may only lengthen retention. */
export function resolveDocIntRetentionPolicy(
  override?: Partial<DocIntRetentionPolicy> | null,
): { policy: DocIntRetentionPolicy; warnings: string[] } {
  const warnings: string[] = [];
  const jurisdiction = (override?.jurisdiction ?? DOC_INT_DEFAULT_JURISDICTION).toUpperCase();
  const baseline = DOC_INT_JURISDICTION_BASELINES[jurisdiction];
  if (!baseline) {
    warnings.push(`No retention baseline for jurisdiction ${jurisdiction}; Uganda baseline applied.`);
  }
  const base = baseline ?? DOC_INT_JURISDICTION_BASELINES[DOC_INT_DEFAULT_JURISDICTION]!;
  const policy: DocIntRetentionPolicy = { ...base };
  for (const key of NUMERIC_POLICY_KEYS) {
    const v = override?.[key];
    if (v == null) continue;
    if (!Number.isFinite(v) || !Number.isInteger(v)) {
      warnings.push(`${key} must be a whole number; baseline ${base[key]} kept.`);
    } else if (v < base[key]) {
      warnings.push(`${key} ${v} is shorter than the ${base.jurisdiction} minimum ${base[key]}; minimum kept.`);
    } else {
      policy[key] = v;
    }
  }
  if (override?.taxPeriod && override.taxPeriod !== base.taxPeriod) {
    warnings.push(`taxPeriod is fixed by jurisdiction ${base.jurisdiction} (${base.taxPeriod}).`);
  }
  return { policy, warnings };
}

const TAX_RECORD_CLASSES: ReadonlySet<DocIntelligenceClassification> = new Set([
  'UNKNOWN',
  'SUPPLIER_TAX_INVOICE',
  'COMMERCIAL_INVOICE',
  'PROFORMA_INVOICE',
  'PURCHASE_ORDER',
  'DELIVERY_NOTE',
  'PACKING_LIST',
  'GOODS_RECEIPT_DOCUMENT',
  'SUPPLIER_CREDIT_NOTE',
  'SUPPLIER_DEBIT_NOTE',
  'OTHER',
]);

function isoDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime()) || d.getUTCMonth() !== Number(m[2]) - 1) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Calendar day of a timestamp in the business time zone (the same clock as "today").
 * A bare YYYY-MM-DD is already a calendar day and is kept as is.
 */
function businessDay(value: unknown, timeZone: string): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return isoDay(text);
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return isoDay(text);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(
    new Date(ms),
  );
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addYears(day: string, years: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return `${String(y + years).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** Last day of the tax period that contains `day`. */
export function docIntTaxPeriodEnd(day: string, period: DocIntTaxPeriod): string {
  const [y, m] = day.split('-').map(Number) as [number, number];
  if (period === 'CALENDAR_YEAR') return `${y}-12-31`;
  if (period === 'MONTH') {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  }
  return m >= 7 ? `${y + 1}-06-30` : `${y}-06-30`;
}

export function docIntInvoiceIdentity(
  state: Pick<DocIntelligenceState, 'extraction' | 'matching'> & { lifecycle?: DocIntLifecycleState | null },
): DocIntInvoiceIdentity {
  const header = state.extraction?.header;
  if (!header && state.lifecycle?.purge?.evidence?.identity) return state.lifecycle.purge.evidence.identity;
  const total = typeof header?.total === 'number' && Number.isFinite(header.total) ? header.total : null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    supplierId: text(state.matching?.supplier?.supplierId),
    supplierName: text(header?.supplierName),
    documentNumber: text(header?.externalDocumentNumber),
    documentDate: isoDay(header?.documentDate),
    currency: text(header?.currency)?.toUpperCase() ?? null,
    total,
  };
}

function hasBusinessIdentity(id: DocIntInvoiceIdentity): boolean {
  return Boolean(id.documentNumber && (id.supplierId || id.supplierName));
}

function lastEnteredStatusAt(state: DocIntelligenceState, status: DocIntelligenceStatus): string | null {
  for (let i = state.statusHistory.length - 1; i >= 0; i--) {
    const h = state.statusHistory[i]!;
    if (h.to === status) return h.at;
  }
  return null;
}

export interface DocIntRetentionStatus {
  category: DocIntRetentionCategory;
  /** Day the retention clock starts from. */
  basisDate: string | null;
  /** Policy expiry before extensions; null = follows the linked business record (never purged here). */
  policyExpiresOn: string | null;
  extendedUntil: string | null;
  /** max(policy, extensions); null = never purged from Document Intelligence. */
  expiresOn: string | null;
  expired: boolean;
  explanation: string;
}

export function docIntRetentionStatus(
  state: DocIntelligenceState & { lifecycle?: DocIntLifecycleState | null },
  ctx: {
    policy: DocIntRetentionPolicy;
    /** Document row creation (upload) time. */
    uploadedAt: string;
    /** An earlier upload of the identical file is still retained (not purged). */
    identicalOriginalRetained: boolean;
    /** Business-date "today" (YYYY-MM-DD) in `timeZone`. */
    today: string;
    /** IANA zone that `today` is in; event timestamps are converted to calendar days in this zone. */
    timeZone: string;
  },
): DocIntRetentionStatus {
  const { policy } = ctx;
  const lc = state.lifecycle ?? null;
  const identity = docIntInvoiceIdentity(state);
  const classification = (lc?.purge?.evidence?.classification ?? state.classification) as DocIntelligenceClassification;
  const archive = docIntActiveArchive(state);
  const effectiveStatus: DocIntelligenceStatus = archive?.previousStatus ?? state.status;
  const extendedUntil =
    (lc?.retentionExtensions ?? []).map((e) => isoDay(e.until)).filter((d): d is string => Boolean(d)).sort().at(-1) ??
    null;
  const tz = ctx.timeZone;
  const uploadDay = businessDay(ctx.uploadedAt, tz) ?? ctx.today;
  const terminalDay =
    businessDay(lc?.cancellation?.at ?? null, tz) ??
    businessDay(lastEnteredStatusAt(state, effectiveStatus), tz) ??
    businessDay(archive?.archivedAt ?? null, tz) ??
    uploadDay;

  let category: DocIntRetentionCategory;
  let basisDate: string | null;
  let policyExpiresOn: string | null;
  let explanation: string;
  if (state.linkedBusiness?.purchaseOrderId || state.linkedBusiness?.goodsReceiptId) {
    category = 'LINKED_BUSINESS';
    basisDate = null;
    policyExpiresOn = null;
    explanation = 'Linked to a purchase order or goods receipt — kept for as long as that record is kept.';
  } else if (effectiveStatus === 'FAILED' && !hasBusinessIdentity(identity)) {
    category = 'FAILED_NON_BUSINESS';
    basisDate = terminalDay;
    policyExpiresOn = addDays(terminalDay, policy.failedNonBusinessDays);
    explanation = `Failed upload with no supplier invoice identity — ${policy.failedNonBusinessDays} days after it failed.`;
  } else if (effectiveStatus === 'CANCELLED' && state.physicalDuplicateOfDocumentId && ctx.identicalOriginalRetained) {
    category = 'ACCIDENTAL_DUPLICATE';
    basisDate = terminalDay;
    policyExpiresOn = addDays(terminalDay, policy.accidentalDuplicateDays);
    explanation = `Cancelled copy of a file that is still retained on another upload — ${policy.accidentalDuplicateDays} days after cancellation.`;
  } else if (TAX_RECORD_CLASSES.has(classification) || hasBusinessIdentity(identity)) {
    category = 'TAX_RECORD';
    basisDate = identity.documentDate ?? uploadDay;
    const periodEnd = docIntTaxPeriodEnd(basisDate, policy.taxPeriod);
    policyExpiresOn = addYears(periodEnd, policy.taxRecordYearsAfterPeriod);
    explanation = `Tax/business record (${policy.jurisdiction}) — ${policy.taxRecordYearsAfterPeriod} years after the tax period ending ${periodEnd}.`;
  } else {
    category = 'GENERAL';
    basisDate = terminalDay;
    policyExpiresOn = addDays(terminalDay, policy.generalDays);
    explanation = `Non-tax supplier document — ${policy.generalDays} days after it was closed.`;
  }

  const expiresOn =
    policyExpiresOn == null ? null : extendedUntil && extendedUntil > policyExpiresOn ? extendedUntil : policyExpiresOn;
  return {
    category,
    basisDate,
    policyExpiresOn,
    extendedUntil,
    expiresOn,
    expired: expiresOn != null && ctx.today > expiresOn,
    explanation: extendedUntil && expiresOn === extendedUntil ? `${explanation} Extended until ${extendedUntil}.` : explanation,
  };
}

/** Every reason a document may not be purged now. Empty = eligible. */
export function docIntPurgeBlockers(
  state: DocIntelligenceState & { lifecycle?: DocIntLifecycleState | null },
  ctx: { retention: DocIntRetentionStatus; dependencies: string[] },
): string[] {
  const blockers: string[] = [];
  const lc = state.lifecycle;
  if (lc?.purge?.status === 'COMPLETED') return ['Already purged.'];
  if (!docIntActiveArchive(state)) blockers.push('Only archived documents can be purged.');
  if (lc?.legalHold) blockers.push(`Legal hold since ${lc.legalHold.placedAt.slice(0, 10)}: ${lc.legalHold.reason}`);
  if (ctx.retention.expiresOn == null) {
    blockers.push('Retention follows the linked business record — never purged from Document Intelligence.');
  } else if (!ctx.retention.expired) {
    blockers.push(`Retention runs until ${ctx.retention.expiresOn}.`);
  }
  blockers.push(...ctx.dependencies);
  return blockers;
}

// ---------------------------------------------------------------------------
// Governance gates (archive / restore / legal hold / retention) — state part
// ---------------------------------------------------------------------------

export type DocIntGovernanceAction = 'archive' | 'restore' | 'placeHold' | 'releaseHold' | 'extendRetention';

export interface DocIntGovernanceGate {
  allowed: boolean;
  reason: string;
}

/**
 * State-only gates. The server additionally checks live business dependencies (PO, GR,
 * supplier invoice, journal) before archive, and every gate before purge.
 */
export function docIntGovernanceGates(
  state: DocIntelligenceState & { lifecycle?: DocIntLifecycleState | null },
  dependencies: string[] = [],
): Record<DocIntGovernanceAction, DocIntGovernanceGate> {
  const stage = docIntLifecycleStage(state);
  const lc = state.lifecycle;
  const linked = Boolean(state.linkedBusiness?.purchaseOrderId || state.linkedBusiness?.goodsReceiptId);
  const g = (allowed: boolean, reason: string): DocIntGovernanceGate => ({ allowed, reason });

  let archive: DocIntGovernanceGate;
  if (stage === 'ARCHIVED' || stage === 'PURGED') archive = g(false, 'Already archived.');
  else if (stage === 'COMPLETED') archive = g(false, 'Goods were received — the document stays with its goods receipt.');
  else if (linked) archive = g(false, 'Linked to a purchase order or goods receipt — cannot be archived.');
  else if (dependencies.length) archive = g(false, dependencies.join(' '));
  else if (stage === 'CANCELLED') archive = g(true, 'Remove from the daily lists; file and history are kept.');
  else if (state.status === 'FAILED') archive = g(true, 'Remove this failed upload from the daily lists; file and history are kept.');
  else archive = g(false, 'Only cancelled or failed documents can be archived. Cancel it first.');

  let restore: DocIntGovernanceGate;
  if (stage === 'PURGED') restore = g(false, 'Purged — the original file no longer exists.');
  else if (lc?.purge?.status === 'IN_PROGRESS') restore = g(false, 'Purge in progress — cannot restore.');
  else if (stage !== 'ARCHIVED') restore = g(false, 'Only archived documents can be restored.');
  else {
    const back = docIntActiveArchive(state)?.previousStatus === 'FAILED' ? 'Failed' : 'Cancelled';
    restore = g(true, `Return to ${back} (never reopens the document).`);
  }

  const placeHold =
    stage === 'PURGED'
      ? g(false, 'Purged — nothing left to hold.')
      : lc?.legalHold
        ? g(false, 'Already under legal hold.')
        : g(true, 'Protect from purge until formally released.');
  const releaseHold = lc?.legalHold ? g(true, 'Release requires a reason.') : g(false, 'No legal hold.');
  const extendRetention =
    stage === 'PURGED'
      ? g(false, 'Purged.')
      : linked
        ? g(false, 'Retention follows the linked business record.')
        : g(true, 'Keep the document longer than the policy requires.');

  return { archive, restore, placeHold, releaseHold, extendRetention };
}

// ---------------------------------------------------------------------------
// Duplicate classification
// ---------------------------------------------------------------------------

export type DocIntDuplicateKind = 'EXACT_FILE' | 'CONFIRMED_INVOICE' | 'PROBABLE_INVOICE';

export interface DocIntDuplicateMatch {
  otherDocumentId: string;
  otherFilename: string | null;
  kind: DocIntDuplicateKind;
  otherStage: DocIntLifecycleStage;
  /** Other upload is on a PO/GR or its goods were received. */
  otherInUse: boolean;
  /** Fields that differ (probable duplicates only). */
  differences: string[];
}

/**
 * Whitespace class for invoice keys. Written so JavaScript and PostgreSQL ARE read it the same way
 * (Postgres TRIM strips only spaces, and its \s alone misses no-break / zero-width spaces).
 */
export const DOCINT_KEY_SPACE_CLASS = String.raw`[\s\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+`;
const KEY_SPACE = new RegExp(DOCINT_KEY_SPACE_CLASS, 'g');

/** Case- and whitespace-insensitive key for supplier document numbers and names (duplicates, locks, SQL). */
export function docIntDocumentNumberKey(v: string | null | undefined): string {
  return (v ?? '').toLowerCase().replace(KEY_SPACE, ' ').trim();
}

const normKey = docIntDocumentNumberKey;

/**
 * EXACT_FILE: identical bytes (SHA-256).
 * CONFIRMED_INVOICE: same confirmed supplier + document number, no conflicting date/currency/total.
 * PROBABLE_INVOICE: same document number, supplier not confirmed on both, or a field conflicts
 *   (an OCR misread must not silently reject a legitimate invoice, nor silently allow a copy).
 * Different confirmed suppliers with the same number → not a duplicate.
 */
export function classifyDocIntDuplicate(
  self: { contentHash: string; identity: DocIntInvoiceIdentity },
  other: { contentHash: string; identity: DocIntInvoiceIdentity },
): { kind: DocIntDuplicateKind; differences: string[] } | null {
  if (self.contentHash && self.contentHash === other.contentHash) return { kind: 'EXACT_FILE', differences: [] };
  const a = self.identity;
  const b = other.identity;
  if (!a.documentNumber || normKey(a.documentNumber) !== normKey(b.documentNumber)) return null;
  const sameSupplierOnPaper = Boolean(
    a.supplierName && b.supplierName && normKey(a.supplierName) === normKey(b.supplierName),
  );
  let matchedSupplierDiffers = false;
  if (a.supplierId && b.supplierId) {
    if (a.supplierId !== b.supplierId) {
      // Both papers name the same supplier → one copy was matched to the wrong supplier.
      if (!sameSupplierOnPaper) return null;
      matchedSupplierDiffers = true;
    }
  } else if (a.supplierName && b.supplierName && !sameSupplierOnPaper) {
    return null;
  }
  const differences: string[] = [];
  if (a.documentDate && b.documentDate && a.documentDate !== b.documentDate) differences.push('date');
  if (a.currency && b.currency && a.currency !== b.currency) differences.push('currency');
  if (a.total != null && b.total != null && Math.abs(a.total - b.total) > 0.005) differences.push('total');
  const supplierConfirmed = Boolean(a.supplierId && b.supplierId && a.supplierId === b.supplierId);
  if (matchedSupplierDiffers) differences.unshift('matched supplier differs');
  else if (!supplierConfirmed) differences.unshift('supplier not confirmed');
  return { kind: supplierConfirmed && differences.length === 0 ? 'CONFIRMED_INVOICE' : 'PROBABLE_INVOICE', differences };
}

export function docIntDuplicateLabel(m: Pick<DocIntDuplicateMatch, 'kind' | 'differences'>): string {
  if (m.kind === 'EXACT_FILE') return 'Exact file duplicate';
  if (m.kind === 'CONFIRMED_INVOICE') return 'Same supplier invoice';
  return `Probable same invoice${m.differences.length ? ` (${m.differences.join(', ')})` : ''}`;
}
