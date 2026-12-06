/**
 * Hook called by goodsReceiptService.finalizeGR for GRNs that originate from a
 * cross-tenant import (no PO, no supplier).
 *
 *  - Guard: the GRN may only be posted when the import is RECEIVED_PENDING_POSTING
 *    (every active line verified, no OPEN discrepancies).
 *  - GL: DR 1300 Inventory / CR 1350 Inter-Entity Transfer Clearing at the batch-subledger
 *    increase, through AccountingCore (source INVENTORY_MOVE), inside the caller's transaction.
 *  - Status: import → RECEIVED_POSTED with a transition event.
 *
 * Keeping this in its own module avoids an import cycle between goods-receipts and
 * cross-tenant-transfer (importService depends on goodsReceiptService).
 */
import type { PoolClient } from 'pg';
import {
  CROSS_TENANT_RECEIPT_REFERENCE_TYPE,
  INTER_ENTITY_TRANSFER_CLEARING_ACCOUNT,
  canTransitionImport,
  isImportTerminal,
  type ImportStatus,
} from '../../../../shared/cross-tenant-transfer/index.js';
import { BusinessError } from '../../middleware/errorHandler.js';
import { AccountingCore } from '../../services/accountingCore.js';
import * as glEntryService from '../../services/glEntryService.js';
import { importRepository, transferEventRepository } from './crossTenantRepository.js';

export interface LinkedImport {
  id: string;
  status: ImportStatus;
}

/** Returns the linked import (row-locked) or null when the GRN is an ordinary receipt. */
export async function lockLinkedCrossTenantImport(client: PoolClient, goodsReceiptId: string): Promise<LinkedImport | null> {
  const exists = await client.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cross_tenant_transfer_imports' LIMIT 1`,
  );
  if (exists.rows.length === 0) return null;
  return importRepository.lockByGoodsReceiptId(client, goodsReceiptId);
}

export function assertCrossTenantReceiptPostable(linked: LinkedImport): void {
  if (linked.status === 'RECEIVED_POSTED') {
    throw new BusinessError('Partner transfer is already posted', 'ERR_CT_IMPORT_ALREADY_POSTED');
  }
  if (!canTransitionImport(linked.status, 'RECEIVED_POSTED')) {
    throw new BusinessError(
      `Partner transfer is ${linked.status}. Resolve every product, verify every line and clear open discrepancies before posting.`,
      'ERR_CT_IMPORT_NOT_POSTABLE',
    );
  }
}

/**
 * The GRN draft of a partner transfer is owned by the import workflow. Cancelling it directly from the
 * receipts screen would leave the import pointing at a CANCELLED receipt (stuck before posting), so the
 * draft may only be cancelled once the import itself is CANCELLED / REJECTED (importService does that).
 */
export function assertCrossTenantDraftCancellable(linked: LinkedImport): void {
  if (!isImportTerminal(linked.status)) {
    throw new BusinessError(
      `This receipt belongs to a partner transfer (${linked.status}). Cancel or reject the transfer from the Partner inbound workspace instead.`,
      'ERR_CT_GRN_OWNED_BY_IMPORT',
    );
  }
}

export async function postCrossTenantReceiptToGL(
  client: PoolClient,
  linked: LinkedImport,
  gr: { id: string; grNumber: string; grDate: string; userId: string | null; glInventoryAmount: number },
): Promise<string | null> {
  let journalId: string | null = null;
  if (gr.glInventoryAmount > 0) {
    const result = await AccountingCore.createJournalEntry(
      {
        entryDate: gr.grDate,
        description: `Partner transfer receipt ${gr.grNumber}`,
        referenceType: CROSS_TENANT_RECEIPT_REFERENCE_TYPE,
        referenceId: gr.id,
        referenceNumber: gr.grNumber,
        lines: [
          { accountCode: glEntryService.AccountCodes.INVENTORY, description: `Inventory received ${gr.grNumber} (partner transfer)`, debitAmount: gr.glInventoryAmount, creditAmount: 0 },
          { accountCode: INTER_ENTITY_TRANSFER_CLEARING_ACCOUNT, description: `Inter-entity transfer clearing ${gr.grNumber}`, debitAmount: 0, creditAmount: gr.glInventoryAmount },
        ],
        userId: gr.userId ?? 'system',
        idempotencyKey: `${CROSS_TENANT_RECEIPT_REFERENCE_TYPE}-${gr.id}`,
        source: 'INVENTORY_MOVE',
      },
      undefined,
      client,
    );
    journalId = result.transactionId;
  }
  await importRepository.setStatus(client, linked.id, 'RECEIVED_POSTED');
  await transferEventRepository.insert(client, {
    scope: 'IMPORT',
    entityId: linked.id,
    eventType: 'IMPORT_POSTED',
    fromStatus: linked.status,
    toStatus: 'RECEIVED_POSTED',
    userId: gr.userId,
    payload: { goodsReceiptId: gr.id, goodsReceiptNumber: gr.grNumber, journalEntryId: journalId, amount: gr.glInventoryAmount },
  });
  return journalId;
}
