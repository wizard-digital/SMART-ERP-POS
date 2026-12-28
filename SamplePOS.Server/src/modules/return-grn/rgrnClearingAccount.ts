/**
 * Resolves which clearing account (2150 GR/IR or 2160 Supplier Return Clearing)
 * was debited when a Return GRN was posted — used when posting Supplier Credit Notes.
 */
import type { PoolClient } from 'pg';
import { AccountCodes } from '../../services/glEntryService.js';

export async function resolveRgrnClearingAccountCode(
    client: PoolClient,
    returnGrnId: string,
): Promise<string> {
    const rgrnClearingResult = await client.query<{ account_code: string }>(
        `SELECT a."AccountCode" AS account_code
         FROM ledger_transactions lt
         JOIN ledger_entries le ON le."TransactionId" = lt."Id"
         JOIN accounts a ON a."Id" = le."AccountId"
         WHERE lt."ReferenceType" = 'RETURN_GRN'
           AND lt."ReferenceId" = $1
           AND le."DebitAmount" > 0
           AND a."AccountCode" IN ('2150','2160')
         LIMIT 1`,
        [returnGrnId],
    );
    return rgrnClearingResult.rows[0]?.account_code ?? AccountCodes.GRIR_CLEARING;
}

/**
 * Whether the receipt was billed when the return was posted.
 * `billedBefore` limits the check to bills that existed at that moment, for repairs.
 */
export async function grnHasSupplierInvoiceForReturn(
    client: PoolClient,
    grnId: string,
    billedBefore?: Date | string | null,
): Promise<boolean> {
    const invoiceCheck = await client.query<{ has_invoice: boolean }>(
        `SELECT EXISTS(
            SELECT 1
            FROM supplier_invoices si
            WHERE si.deleted_at IS NULL
              AND si.document_type = 'SUPPLIER_INVOICE'
              AND UPPER(COALESCE(si."Status",'')) NOT IN ('CANCELLED', 'VOID', 'VOIDED', 'DELETED')
              AND ($2::timestamptz IS NULL OR si."CreatedAt" <= $2::timestamptz)
              AND (
                si."Id" IN (
                  SELECT sigl.invoice_id
                  FROM supplier_invoice_grn_links sigl
                  WHERE sigl.grn_id = $1
                )
                OR si."InternalReferenceNumber" = (
                  SELECT receipt_number FROM goods_receipts WHERE id = $1
                )
                OR si."InternalReferenceNumber" = (
                  SELECT 'INV-' || receipt_number FROM goods_receipts WHERE id = $1
                )
              )
         ) AS has_invoice`,
        [grnId, billedBefore ?? null],
    );
    return invoiceCheck.rows[0]?.has_invoice ?? false;
}
