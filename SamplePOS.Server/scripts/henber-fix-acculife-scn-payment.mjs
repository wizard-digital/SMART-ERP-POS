/**
 * Henber — fix ACCULIFE AP double-count: PAY-000600 allocated 35k to SCN-2026-0011
 * (credit note already DR'd 2100). Soft-delete that allocation and post entity-tagged
 * CR 2100 / DR original bank account for 35,000.
 *
 * Usage:
 *   DRY_RUN=1 node scripts/henber-fix-acculife-scn-payment.mjs
 *   DRY_RUN=0 node scripts/henber-fix-acculife-scn-payment.mjs
 */
import pg from 'pg';
import { existsSync } from 'node:fs';

const DRY_RUN = process.env.DRY_RUN !== '0';
const url =
  process.env.HENBER_DATABASE_URL ||
  `postgresql://postgres:${process.env.PROD_PG_PASSWORD ?? process.env.DB_PASSWORD}@${process.env.PROD_PG_HOST ?? '127.0.0.1'}:${process.env.PROD_PG_PORT ?? '15432'}/pos_tenant_henber_pharmacy`;

const PAYMENT_NUMBER = 'PAY-000600';
const SCN_NUMBER = 'SCN-2026-0011';
const AMOUNT = 35000;
const SYSTEM_USER = process.env.SYSTEM_USER_ID || '4971ceff-c094-41b0-bfaf-a3d88ea634a1';

const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 20000 });
let accountingPool;
const fmt = (n) => Number(n || 0).toFixed(2);

const NET = `
  lt."Status" = 'POSTED'
  AND lt."IsReversed" = FALSE
  AND lt."Id" NOT IN (
    SELECT "ReversedByTransactionId" FROM ledger_transactions
    WHERE "ReversedByTransactionId" IS NOT NULL
  )
`;

try {
  console.log('ACCULIFE SCN payment fix | DRY_RUN=', DRY_RUN);

  const pay = await pool.query(
    `SELECT sp.*, s."CompanyName", s."Id" AS supplier_id
     FROM supplier_payments sp
     JOIN suppliers s ON s."Id"=sp."SupplierId"
     WHERE sp."PaymentNumber"=$1`,
    [PAYMENT_NUMBER],
  );
  const payment = pay.rows[0];
  if (!payment) throw new Error('Payment not found');

  const scn = await pool.query(
    `SELECT * FROM supplier_invoices WHERE "SupplierInvoiceNumber"=$1`,
    [SCN_NUMBER],
  );
  const creditNote = scn.rows[0];
  if (!creditNote) throw new Error('SCN not found');

  const alloc = await pool.query(
    `SELECT * FROM supplier_payment_allocations
     WHERE "PaymentId"=$1 AND "SupplierInvoiceId"=$2 AND deleted_at IS NULL`,
    [payment.Id, creditNote.Id],
  );
  if (!alloc.rows.length) {
    console.log('No active allocation PAY→SCN — already fixed?');
  } else {
    console.log('Allocation to soft-delete:', alloc.rows[0].Id, fmt(alloc.rows[0].AmountAllocated));
  }

  const payJe = await pool.query(
    `SELECT lt."Id" AS txn_id, lt."TransactionNumber",
            a."AccountCode", a."Id" AS account_id,
            le."DebitAmount"::float8 AS dr, le."CreditAmount"::float8 AS cr
     FROM ledger_transactions lt
     JOIN ledger_entries le ON le."TransactionId"=lt."Id"
     JOIN accounts a ON a."Id"=le."AccountId"
     WHERE lt."ReferenceType"='SUPPLIER_PAYMENT' AND lt."ReferenceId"=$1 AND ${NET}
     ORDER BY a."AccountCode"`,
    [payment.Id],
  );
  console.log('Payment JE lines:');
  console.table(payJe.rows.map((r) => ({
    txn: r.TransactionNumber,
    acct: r.AccountCode,
    dr: fmt(r.dr),
    cr: fmt(r.cr),
  })));

  const bankLine = payJe.rows.find((r) => Number(r.cr) > 0);
  if (!bankLine) throw new Error('Could not find bank credit line on payment JE');

  const before = await pool.query(
    `SELECT COALESCE(SUM(le."CreditAmount"-le."DebitAmount"),0)::float8 AS gl
     FROM ledger_entries le
     JOIN ledger_transactions lt ON lt."Id"=le."TransactionId"
     JOIN accounts a ON a."Id"=le."AccountId"
     WHERE a."AccountCode"='2100' AND le."EntityId"::uuid=$1::uuid AND ${NET}`,
    [payment.supplier_id],
  );
  console.log('ACCULIFE GL 2100 before:', fmt(before.rows[0].gl));

  if (DRY_RUN) {
    console.log('Would: soft-delete allocation, reduce AllocatedAmount by', AMOUNT);
    console.log('Would: post CORRECTION CR 2100', AMOUNT, '/ DR', bankLine.AccountCode, AMOUNT);
    process.exit(0);
  }

  // Point any internal AccountingCore connections at the same tenant database.
  process.env.DATABASE_URL = url;
  // Local checkouts load TypeScript source; production images contain compiled, alias-resolved code.
  let AccountingCore;
  if (existsSync(new URL('../src/services/accountingCore.ts', import.meta.url))) {
    const { tsImport } = await import('tsx/esm/api');
    ({ AccountingCore } = await tsImport('../src/services/accountingCore.ts', import.meta.url));
    ({ pool: accountingPool } = await tsImport('../src/db/pool.ts', import.meta.url));
  } else {
    ({ AccountingCore } = await import('../dist/SamplePOS.Server/src/services/accountingCore.js'));
    ({ pool: accountingPool } = await import('../dist/SamplePOS.Server/src/db/pool.js'));
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Serialize runs for this payment and re-read the allocation under the lock.
    await client.query('SELECT "Id" FROM supplier_payments WHERE "Id"=$1 FOR UPDATE', [payment.Id]);
    const description = `Reverse AP double-count: ${PAYMENT_NUMBER} allocated to ${SCN_NUMBER}`;
    const previous = await client.query(
      `SELECT "TransactionNumber" FROM ledger_transactions
       WHERE "ReferenceType"='CORRECTION' AND "ReferenceId"=$1 AND "Description"=$2
       LIMIT 1`,
      [payment.Id, description],
    );
    const locked = await client.query(
      `SELECT * FROM supplier_payment_allocations
       WHERE "PaymentId"=$1 AND "SupplierInvoiceId"=$2 AND deleted_at IS NULL
       FOR UPDATE`,
      [payment.Id, creditNote.Id],
    );

apply: {
    if (previous.rows.length || !locked.rows.length) {
      await client.query('ROLLBACK');
      console.log(previous.rows.length
        ? `Correction already posted: ${previous.rows[0].TransactionNumber}. No changes made.`
        : 'No active allocation PAY→SCN. No changes made.');
      break apply;
    }
    const otherCorrection = await client.query(
      `SELECT "Id", "TransactionNumber" FROM ledger_transactions
       WHERE "ReferenceType"='CORRECTION' AND ("ReferenceId"=$1 OR "ReferenceNumber"=$2)
         AND "Status"='POSTED' AND "IsReversed"=FALSE
       LIMIT 1`,
      [payment.Id, PAYMENT_NUMBER],
    );
    if (otherCorrection.rows.length) {
      throw new Error(`Another correction exists for this payment: ${otherCorrection.rows[0].TransactionNumber}`);
    }
    if (locked.rows.length !== 1 || Math.abs(Number(locked.rows[0].AmountAllocated) - AMOUNT) > 0.001) {
      throw new Error('Active allocation does not match the expected correction amount');
    }

    await client.query(
      `UPDATE supplier_payment_allocations SET deleted_at=NOW() WHERE "Id"=$1`,
      [locked.rows[0].Id],
    );
    await client.query(
      `UPDATE supplier_payments
       SET "AllocatedAmount" = GREATEST(0, COALESCE("AllocatedAmount",0) - $2),
           "UpdatedAt" = NOW()
       WHERE "Id"=$1`,
      [payment.Id, AMOUNT],
    );

    const journal = await AccountingCore.createJournalEntry(
      {
        entryDate: new Date().toISOString().slice(0, 10),
        description,
        referenceType: 'CORRECTION',
        referenceId: payment.Id,
        referenceNumber: PAYMENT_NUMBER,
        userId: SYSTEM_USER,
        idempotencyKey: `AP-ACCULIFE-${payment.Id}-${creditNote.Id}`,
        source: 'SYSTEM_CORRECTION',
        lines: [
          {
            accountCode: '2100',
            description: `Undo ${PAYMENT_NUMBER} allocation to ${SCN_NUMBER}`,
            debitAmount: 0,
            creditAmount: AMOUNT,
            entityType: 'SUPPLIER',
            entityId: payment.supplier_id,
          },
          {
            accountCode: bankLine.AccountCode,
            description: `Restore bank for reversed ${PAYMENT_NUMBER}→${SCN_NUMBER} allocation`,
            debitAmount: AMOUNT,
            creditAmount: 0,
          },
        ],
      },
      pool,
      client,
    );

    await client.query('COMMIT');
    console.log('Posted', journal.transactionNumber);

    const after = await pool.query(
      `SELECT COALESCE(SUM(le."CreditAmount"-le."DebitAmount"),0)::float8 AS gl
       FROM ledger_entries le
       JOIN ledger_transactions lt ON lt."Id"=le."TransactionId"
       JOIN accounts a ON a."Id"=le."AccountId"
       WHERE a."AccountCode"='2100' AND le."EntityId"::uuid=$1::uuid AND ${NET}`,
      [payment.supplier_id],
    );
    console.log('ACCULIFE GL 2100 after:', fmt(after.rows[0].gl));
    }
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
} catch (e) {
  console.error('ERR', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
  if (accountingPool) await accountingPool.end();
}
