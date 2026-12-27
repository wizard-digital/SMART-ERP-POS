/**
 * Document Intelligence workbench — one eligibility view for UI and API.
 * Matching is not submission. Draft PO/GR are not posting.
 */
import {
  canReprocessDocIntelligence,
  docIntReuseBlockMessage,
  docIntReviewBlocker,
  docIntAutomaticProductConflict,
  isReadyForAdapter,
  isTerminalDocIntelligenceStatus,
  type DocIntelligenceState,
} from './documentIntelligenceSsot.js';
import { docIntLifecycleReadOnlyReason } from './documentIntelligenceLifecycleSsot.js';

export type DocIntWorkbenchAction =
  | 'retry'
  | 'rematch'
  | 'markReady'
  | 'draftPo'
  | 'draftGr'
  | 'cancel'
  | 'editSupplier'
  | 'editProduct'
  | 'editLots'
  | 'attachLabel'
  | 'correctFields';

export type DocIntWorkbenchPhase = 'intake' | 'review' | 'ready' | 'po_draft' | 'gr_draft' | 'closed';

export interface DocIntActionGate {
  allowed: boolean;
  reason: string;
}

const ALL: DocIntWorkbenchAction[] = [
  'retry',
  'rematch',
  'markReady',
  'draftPo',
  'draftGr',
  'cancel',
  'editSupplier',
  'editProduct',
  'editLots',
  'attachLabel',
  'correctFields',
];

function gate(allowed: boolean, reason: string): DocIntActionGate {
  return { allowed, reason };
}

export function docIntelligenceWorkbench(state: DocIntelligenceState): {
  phase: DocIntWorkbenchPhase;
  primary: DocIntWorkbenchAction | null;
  actions: Record<DocIntWorkbenchAction, DocIntActionGate>;
} {
  const status = state.status;
  const po = Boolean(state.linkedBusiness?.purchaseOrderId);
  const gr = Boolean(state.linkedBusiness?.goodsReceiptId);
  const readOnly = docIntLifecycleReadOnlyReason(state);
  const closed = isTerminalDocIntelligenceStatus(status) || readOnly != null;
  const reviewable =
    status === 'EXTRACTED' || status === 'NEEDS_REVIEW' || status === 'READY_FOR_ADAPTER';
  const ready = reviewable && isReadyForAdapter(state);
  const totalsMismatch = docIntReviewBlocker(state) ?? docIntAutomaticProductConflict(state);
  // Another upload of the same file/invoice is already used — this one may only be cancelled.
  const reuse = !po && !gr && state.reuseBlock ? docIntReuseBlockMessage(state.reuseBlock) : null;

  let phase: DocIntWorkbenchPhase = 'intake';
  if (closed) phase = 'closed';
  else if (gr) phase = 'gr_draft';
  else if (po) phase = 'po_draft';
  else if (status === 'READY_FOR_ADAPTER') phase = 'ready';
  else if (reviewable) phase = 'review';

  const actions = {} as Record<DocIntWorkbenchAction, DocIntActionGate>;
  const set = (action: DocIntWorkbenchAction, allowed: boolean, reason: string) => {
    actions[action] = gate(allowed, reason);
  };

  set(
    'retry',
    !closed && !po && canReprocessDocIntelligence(status),
    po ? 'A draft purchase order already exists' : closed ? 'Document is closed' : 'Processing can be retried',
  );
  set(
    'rematch',
    reviewable && !po,
    po ? 'Matches are locked after the draft purchase order' : 'Refresh matches while reviewing',
  );
  set(
    'markReady',
    (status === 'EXTRACTED' || status === 'NEEDS_REVIEW') && ready && !po,
    ready ? 'Review is complete' : totalsMismatch ?? 'Supplier, document type, and every line must be matched',
  );
  set(
    'draftPo',
    reviewable && ready && !po && !closed,
    po
      ? 'Draft purchase order already linked'
      : ready
        ? 'Create one draft purchase order'
        : totalsMismatch ?? 'Finish matching before a draft PO',
  );
  set(
    'draftGr',
    po && !gr && !closed,
    !po
      ? 'Prepare a draft purchase order first'
      : gr
        ? 'Draft goods receipt already linked'
        : 'Prepare one draft goods receipt',
  );
  // Cancel never undoes a PO/GR. Once goods are prepared or received, cancel is closed.
  const grRef = state.linkedBusiness?.goodsReceiptNumber ?? state.linkedBusiness?.goodsReceiptId;
  const poRef = state.linkedBusiness?.purchaseOrderNumber ?? state.linkedBusiness?.purchaseOrderId;
  set(
    'cancel',
    !closed && !po && !gr,
    closed
      ? 'Already closed'
      : gr
        ? `Cannot cancel — goods receipt ${grRef} is already linked. Reverse or cancel that receipt on Goods Receipts if needed.`
        : po
          ? `Cannot cancel — purchase order ${poRef} is already linked. Cancel or close that PO separately if needed.`
          : 'Cancel this staging document',
  );
  set(
    'editSupplier',
    reviewable && !po,
    po ? 'Supplier is fixed on the draft purchase order' : 'Supplier can be confirmed during review',
  );
  set(
    'editProduct',
    reviewable && !po,
    po ? 'Products are fixed on the draft purchase order' : 'Lines can be matched during review',
  );
  set(
    'editLots',
    reviewable && !gr,
    gr ? 'Batch details are on the draft goods receipt' : 'Batch and expiry stay proposed until the receipt is prepared',
  );
  set(
    'attachLabel',
    reviewable && !gr,
    gr ? 'Label photos cannot change a prepared receipt' : 'Optional label photo during review',
  );
  set(
    'correctFields',
    reviewable && !po,
    po ? 'Header corrections are locked after the draft purchase order' : 'Correct extracted fields during review',
  );

  if (reuse) {
    for (const action of ALL) {
      if (action !== 'cancel') actions[action] = gate(false, reuse);
    }
  }
  if (closed && !readOnly) {
    const why =
      status === 'CANCELLED'
        ? 'Cancelled — the document is read-only.'
        : 'Goods received — the document is read-only.';
    for (const action of ALL) {
      if (!actions[action].allowed) actions[action] = gate(false, why);
    }
  }
  if (readOnly) {
    for (const action of ALL) actions[action] = gate(false, readOnly);
  }

  for (const action of ALL) {
    if (!actions[action]) actions[action] = gate(false, 'Not available');
  }

  let primary: DocIntWorkbenchAction | null = null;
  if (!closed && gr) primary = null;
  else if (actions.draftGr.allowed) primary = 'draftGr';
  else if (actions.draftPo.allowed) primary = 'draftPo';
  else if (actions.markReady.allowed) primary = 'markReady';

  return { phase, primary, actions };
}

export function docIntLinePresentation(
  state: DocIntelligenceState,
  line: { status: string; localProductId?: string | null },
): { productLocked: boolean; lotsLocked: boolean; statusLabel: string } {
  const work = docIntelligenceWorkbench(state);
  const matched = line.status.startsWith('MATCHED') && Boolean(line.localProductId);
  const skipped = line.status === 'SKIPPED';
  if (work.phase === 'closed') {
    return { productLocked: true, lotsLocked: true, statusLabel: skipped ? 'Skipped' : 'Closed' };
  }
  if (work.phase === 'gr_draft' && matched) {
    return {
      productLocked: true,
      lotsLocked: true,
      statusLabel: 'On draft goods receipt',
    };
  }
  if (work.phase === 'po_draft' && matched) {
    return {
      productLocked: true,
      lotsLocked: !work.actions.editLots.allowed,
      statusLabel: 'On draft purchase order',
    };
  }
  if (skipped) return { productLocked: true, lotsLocked: true, statusLabel: 'Skipped' };
  // Same gates the server enforces (e.g. a reuse-blocked copy may only be cancelled).
  const locks = { productLocked: !work.actions.editProduct.allowed, lotsLocked: !work.actions.editLots.allowed };
  if (matched) return { ...locks, statusLabel: 'Matched — not yet on a PO' };
  return { ...locks, statusLabel: 'Needs a product match' };
}

export function assertDocIntelligenceAction(
  state: DocIntelligenceState,
  action: DocIntWorkbenchAction,
): void {
  const gate = docIntelligenceWorkbench(state).actions[action];
  if (!gate.allowed) {
    throw Object.assign(new Error(gate.reason || 'This action is not allowed for the current document state'), {
      statusCode: 409,
    });
  }
}
