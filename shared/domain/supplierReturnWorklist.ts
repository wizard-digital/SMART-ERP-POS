import { isFullReceiptReverseReason } from './grFullReverseSsot.js';

/**
 * Supplier return (RGRN) worklist SSOT.
 *
 * Nested under Goods Receipts: Inventory → Goods Receipts → Returns tab.
 *
 * Accounting forks:
 * - Uninvoiced return / uninvoiced full reverse: stock + GR/IR cleared on post.
 *   No AP was created → no supplier bill, no SCN. Action = COMPLETE.
 * - Invoiced return: AP exists → POSTED without SCN = NEED_SCN (clear 2160 / reduce AP).
 *
 * Never tell operators to "Bill on GR first" just to unlock a credit note for an
 * uninvoiced reverse — that path invents AP after the receipt was already unwound.
 */

export type SupplierReturnActionStatus =
  | 'DRAFT'
  /** @deprecated not emitted — kept for older clients; use COMPLETE for uninvoiced */
  | 'NEED_BILL'
  | 'NEED_SCN'
  | 'HAS_SCN'
  | 'COMPLETE';

/** Parent receiving desk (inventory top nav: Goods Receipts). */
export const RECEIVING_RECEIPTS_ROUTE = '/inventory/goods-receipts';

/**
 * Supplier return worklist — sibling of receipts, not a top inventory tab.
 * @deprecated old path `/inventory/supplier-returns` redirects here
 */
export const SUPPLIER_RETURNS_ROUTE = '/inventory/goods-receipts/returns';

export const SUPPLIER_RETURNS_API = 'return-grn';
export const SUPPLIER_RETURNS_DEFAULT_FILTER = 'attention' as const;

export interface SupplierReturnWorklistRow {
  status: 'DRAFT' | 'POSTED' | string;
  hasCreditNote?: boolean | null;
  hasSupplierBill?: boolean | null;
  /** When present, used to distinguish open vs applied SCN */
  creditNoteStatus?: string | null;
  /** Optional: reason or flag from uninvoiced reverse orchestration */
  reason?: string | null;
  /** Parent GR marked reversed by this (or another) counter-document */
  sourceGrIsReversed?: boolean | null;
  /** Value of the returned stock. Zero means only free stock was returned. */
  totalAmount?: number | string | null;
}

function isFreeStockReturn(row: SupplierReturnWorklistRow): boolean {
  return row.totalAmount != null && Number(row.totalAmount) <= 0;
}

/** True when SCN must not be created for this return (full reverse / GR unwound). */
export function isSupplierReturnScnBlocked(row: SupplierReturnWorklistRow): boolean {
  if (row.sourceGrIsReversed) return true;
  return isUninvoicedReceiptReversal(row);
}

/**
 * Next step for a return on the all-supplier worklist.
 * Mirrors CASE in returnGrnRepository.list — keep SQL in sync; evidence test locks both.
 */
export function resolveSupplierReturnActionStatus(
  row: SupplierReturnWorklistRow,
): SupplierReturnActionStatus {
  const status = String(row.status || '').toUpperCase();
  const hasScn = Boolean(row.hasCreditNote);
  const hasBill = Boolean(row.hasSupplierBill);
  const scnSt = String(row.creditNoteStatus || '').toUpperCase();

  // Uninvoiced / full reverse: stock + GR/IR done — never NEED_SCN
  if (isSupplierReturnScnBlocked(row)) {
    if (status === 'DRAFT') return 'DRAFT';
    return hasScn ? (['POSTED', 'OPEN', 'DRAFT'].includes(scnSt) ? 'HAS_SCN' : 'COMPLETE') : 'COMPLETE';
  }
  if (status === 'DRAFT') return 'DRAFT';
  // Uninvoiced return / reverse: nothing left to bill or credit
  if (!hasScn && !hasBill) return 'COMPLETE';
  if (!hasScn && isFreeStockReturn(row)) return 'COMPLETE';
  if (!hasScn) return 'NEED_SCN';
  if (['POSTED', 'OPEN', 'DRAFT'].includes(scnSt)) return 'HAS_SCN';
  return 'COMPLETE';
}

/**
 * Default "Needs attention" filter: invoiced returns still waiting for SCN only.
 * Uninvoiced reversals must not clutter this list.
 */
export function isSupplierReturnNeedsAttention(row: SupplierReturnWorklistRow): boolean {
  if (isSupplierReturnScnBlocked(row) || isFreeStockReturn(row)) return false;
  return (
    String(row.status || '').toUpperCase() === 'POSTED' &&
    !row.hasCreditNote &&
    Boolean(row.hasSupplierBill)
  );
}

export function canCreateSupplierCreditNoteFromReturn(row: SupplierReturnWorklistRow): boolean {
  // Full / uninvoiced reverse already cleared GR/IR (and cancelled bills if any) — no SCN.
  if (isSupplierReturnScnBlocked(row) || isFreeStockReturn(row)) return false;
  return (
    String(row.status || '').toUpperCase() === 'POSTED' &&
    !row.hasCreditNote &&
    Boolean(row.hasSupplierBill)
  );
}

/**
 * Never force "create a bill so you can create an SCN" on uninvoiced returns.
 * SCN only applies when AP already exists on the source GR.
 */
export function mustBillBeforeSupplierCreditNote(_row: SupplierReturnWorklistRow): boolean {
  return false;
}

/** True when this RGRN was the orchestrated full reverse (with or without prior bill). */
export function isUninvoicedReceiptReversal(row: Pick<SupplierReturnWorklistRow, 'reason'>): boolean {
  return isFullReceiptReverseReason(row.reason);
}

export const SUPPLIER_RETURN_ACTION_LABELS: Record<SupplierReturnActionStatus, string> = {
  DRAFT: 'Draft',
  NEED_BILL: 'Need supplier bill',
  NEED_SCN: 'Need credit note',
  HAS_SCN: 'Apply credit note',
  COMPLETE: 'Done',
};

export function supplierReturnActionLabel(
  row: SupplierReturnWorklistRow,
  status: SupplierReturnActionStatus = resolveSupplierReturnActionStatus(row),
): string {
  if (status === 'COMPLETE' && isSupplierReturnScnBlocked(row)) {
    return 'Reversal complete';
  }
  if (status === 'COMPLETE' && !row.hasSupplierBill) {
    return 'Done (no bill)';
  }
  return SUPPLIER_RETURN_ACTION_LABELS[status];
}

const SUPPLIER_RETURN_ACTION_HINTS: Record<SupplierReturnActionStatus, string> = {
  DRAFT: 'Post the return to reduce stock.',
  NEED_BILL: 'Deprecated — uninvoiced returns do not require a bill.',
  NEED_SCN: 'Create a supplier credit note to clear return clearing (2160) / AP.',
  HAS_SCN: 'SCN exists — apply it to open bills under Credit / Debit Notes if still open.',
  COMPLETE: 'Return settled (SCN applied).',
};

export function supplierReturnActionHint(
  row: SupplierReturnWorklistRow,
  status: SupplierReturnActionStatus = resolveSupplierReturnActionStatus(row),
): string {
  if (status === 'COMPLETE') {
    if (!row.hasCreditNote && isFreeStockReturn(row)) {
      return 'Only free stock was returned — no credit note needed.';
    }
    if (!row.hasSupplierBill) {
      return 'Uninvoiced return/reversal — stock and GR/IR cleared; no bill or credit note needed.';
    }
  }
  return SUPPLIER_RETURN_ACTION_HINTS[status];
}
