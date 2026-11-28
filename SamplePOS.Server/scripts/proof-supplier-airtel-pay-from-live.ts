/**
 * LIVE measured proof: Airtel/MoMo supplier pay-from must NOT credit Centenary 1031.
 *
 * Measures against rehearsal_henber (or PROOF_DATABASE_URL):
 *   - defaultCreditAccountForMethod(AIRTEL) → 1040
 *   - Live bank_accounts: pickDefault / accountsFor filter exclude 1031
 *   - resolveSupplierPaymentCreditAccount rejects AIRTEL + Centenary book
 *
 * Usage:
 *   cd SamplePOS.Server && npx tsx scripts/proof-supplier-airtel-pay-from-live.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import {
  defaultCreditAccountForMethod,
  paymentMethodIsMobileMoney,
  resolveSupplierPaymentCreditAccount,
} from '../src/modules/supplier-payments/supplierPaymentPayFrom';
import {
  accountsForSupplierPaymentMethod,
  methodNeedsPayFromAccount,
  pickDefaultPayFromAccount,
} from '../../samplepos.client/src/utils/supplierPaymentPayFrom';
import type { BankAccount } from '../../shared/types/banking';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(serverRoot, '..');

function loadEnv(): void {
  for (const rel of ['.env', '.env.local']) {
    const p = path.join(serverRoot, rel);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
  }
}

loadEnv();

const TENANT_LABEL = process.env.PROOF_TENANT || 'henber';
const DEFAULT_URL = `postgresql://postgres:password@localhost:5432/rehearsal_${TENANT_LABEL}`;
const connectionString = (
  process.env.PROOF_DATABASE_URL ||
  process.env.HENBER_DATABASE_URL ||
  DEFAULT_URL
).split('?')[0];

type Gate = { id: string; pass: boolean; detail: string; evidence?: unknown };
const gates: Gate[] = [];

function gate(id: string, pass: boolean, detail: string, evidence?: unknown): void {
  gates.push({ id, pass, detail, evidence });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
}

async function main() {
  const pool = new pg.Pool({ connectionString, max: 4 });
  const client = await pool.connect();
  try {
    const dbName = (await client.query<{ current_database: string }>('SELECT current_database()'))
      .rows[0]?.current_database;

    // --- Server SSOT defaults ---
    const airtelDefault = defaultCreditAccountForMethod('AIRTEL_MONEY');
    const momoDefault = defaultCreditAccountForMethod('MOBILE_MONEY');
    const bankDefault = defaultCreditAccountForMethod('BANK_TRANSFER');
    gate(
      'G1_SERVER_AIRTEL_DEFAULT_1040',
      airtelDefault === '1040',
      `defaultCreditAccountForMethod(AIRTEL_MONEY)=${airtelDefault}`,
    );
    gate(
      'G2_SERVER_MOMO_DEFAULT_1040',
      momoDefault === '1040',
      `defaultCreditAccountForMethod(MOBILE_MONEY)=${momoDefault}`,
    );
    gate(
      'G3_SERVER_BANK_DEFAULT_103x',
      bankDefault === '1030' || String(bankDefault).startsWith('103'),
      `defaultCreditAccountForMethod(BANK_TRANSFER)=${bankDefault}`,
    );
    gate(
      'G4_AIRTEL_IS_MOBILE_MONEY_METHOD',
      paymentMethodIsMobileMoney('AIRTEL_MONEY') === true,
      `paymentMethodIsMobileMoney(AIRTEL_MONEY)=true`,
    );

    // --- Live liquidity books (same join shape as resolveSupplierPaymentCreditAccount) ---
    const booksQ = await client.query<{
      id: string;
      name: string;
      bank_name: string | null;
      gl_account_code: string;
      system_account_tag: string | null;
      is_default: boolean;
    }>(
      `SELECT ba.id::text AS id, ba.name, ba.bank_name,
              a."AccountCode" AS gl_account_code,
              a."SystemAccountTag" AS system_account_tag,
              COALESCE(ba.is_default, false) AS is_default
         FROM bank_accounts ba
         JOIN accounts a ON a."Id" = ba.gl_account_id
        WHERE ba.is_active = TRUE
        ORDER BY ba.name`,
    );

    const liveBooks: BankAccount[] = booksQ.rows.map((r) => ({
      id: r.id,
      name: r.name,
      accountNumber: null,
      bankName: r.bank_name,
      currency: 'UGX',
      isActive: true,
      isDefault: r.is_default,
      currentBalance: 0,
      glAccountCode: r.gl_account_code,
      glSystemAccountTag: r.system_account_tag,
      transferEligible: true,
    })) as BankAccount[];

    const centenary = booksQ.rows.find(
      (r) =>
        r.gl_account_code === '1031' ||
        /centenary/i.test(r.name) ||
        /centenary/i.test(r.bank_name || ''),
    );
    const momoBook = booksQ.rows.find(
      (r) =>
        r.gl_account_code === '1040' ||
        r.gl_account_code.startsWith('104') ||
        String(r.system_account_tag || '').toUpperCase() === 'MOBILE_MONEY',
    );

    gate(
      'G5_HENBER_HAS_MOMO_BOOK',
      Boolean(momoBook),
      momoBook
        ? `momo id=${momoBook.id} gl=${momoBook.gl_account_code} name=${momoBook.name}`
        : 'no 104x / MOBILE_MONEY bank_accounts row',
      { momoBook },
    );
    gate(
      'G6_HENBER_HAS_CENTENARY_OR_1031',
      Boolean(centenary),
      centenary
        ? `centenary id=${centenary.id} gl=${centenary.gl_account_code} name=${centenary.name}`
        : 'no Centenary/1031 book — G7-G9 still assert family rules',
      { centenary },
    );

    // --- Client SSOT filter / default against LIVE books ---
    const airtelEligible = accountsForSupplierPaymentMethod(liveBooks, 'AIRTEL_MONEY');
    const airtelDefaultId = pickDefaultPayFromAccount(liveBooks, 'AIRTEL_MONEY');
    const airtelCodes = airtelEligible.map((b) => b.glAccountCode);
    const airtelNever1031 = !airtelCodes.includes('1031') && !airtelEligible.some((b) => b.id === centenary?.id);

    gate(
      'G7_CLIENT_AIRTEL_FILTER_EXCLUDES_1031',
      airtelNever1031 && airtelEligible.every((b) => String(b.glAccountCode || '').startsWith('104') || String(b.glSystemAccountTag || '').toUpperCase() === 'MOBILE_MONEY'),
      `airtelEligibleCodes=${JSON.stringify(airtelCodes)} defaultId=${airtelDefaultId}`,
      { airtelEligible: airtelEligible.map((b) => ({ id: b.id, code: b.glAccountCode, name: b.name })) },
    );

    gate(
      'G8_CLIENT_AIRTEL_DEFAULT_IS_MOMO_NOT_CENTENARY',
      Boolean(airtelDefaultId) &&
        airtelDefaultId !== centenary?.id &&
        airtelEligible.some((b) => b.id === airtelDefaultId),
      `pickDefaultPayFromAccount(AIRTEL)=${airtelDefaultId}; centenaryId=${centenary?.id ?? 'n/a'}`,
    );

    gate(
      'G9_CLIENT_METHOD_NEEDS_PAY_FROM',
      methodNeedsPayFromAccount('AIRTEL_MONEY') === true &&
        methodNeedsPayFromAccount('MOBILE_MONEY') === true &&
        methodNeedsPayFromAccount('CASH') === false,
      `AIRTEL/MOMO require pay-from; CASH does not`,
    );

    // --- Server reject: AIRTEL + Centenary book must throw ---
    if (centenary) {
      let rejected = false;
      let rejectMsg = '';
      try {
        await resolveSupplierPaymentCreditAccount(client, {
          paymentMethod: 'AIRTEL_MONEY',
          bankAccountId: centenary.id,
        });
      } catch (e: unknown) {
        rejected = true;
        rejectMsg = e instanceof Error ? e.message : String(e);
      }
      gate(
        'G10_SERVER_REJECTS_AIRTEL_PLUS_CENTENARY',
        rejected && /Mobile Money|104/i.test(rejectMsg),
        rejected
          ? `rejected as expected: ${rejectMsg.slice(0, 180)}`
          : 'FAIL: resolve accepted AIRTEL + Centenary (would debit wrong GL)',
        { rejectMsg },
      );
    } else {
      gate(
        'G10_SERVER_REJECTS_AIRTEL_PLUS_CENTENARY',
        true,
        'skipped — no Centenary/1031 book on this DB',
      );
    }

    // --- Server accept: AIRTEL + MoMo book credits 104x ---
    if (momoBook) {
      const resolved = await resolveSupplierPaymentCreditAccount(client, {
        paymentMethod: 'AIRTEL_MONEY',
        bankAccountId: momoBook.id,
      });
      gate(
        'G11_SERVER_AIRTEL_PLUS_MOMO_CREDITS_104x',
        resolved.creditAccountCode === momoBook.gl_account_code &&
          (resolved.creditAccountCode === '1040' ||
            resolved.creditAccountCode.startsWith('104')),
        `credit=${resolved.creditAccountCode} book=${resolved.bankAccountName}`,
        resolved,
      );
    } else {
      gate('G11_SERVER_AIRTEL_PLUS_MOMO_CREDITS_104x', false, 'no MoMo book to resolve');
    }

    const failed = gates.filter((g) => !g.pass);
    const proof = {
      proofId: 'SUPPLIER_AIRTEL_PAY_FROM_LIVE',
      generatedAt: new Date().toISOString(),
      tenantLabel: TENANT_LABEL,
      database: dbName,
      connectionHost: connectionString.replace(/:[^:@/]+@/, ':***@'),
      measured: {
        airtelDefault,
        momoDefault,
        bankDefault,
        liveBookCount: liveBooks.length,
        centenary: centenary
          ? { id: centenary.id, gl: centenary.gl_account_code, name: centenary.name }
          : null,
        momoBook: momoBook
          ? { id: momoBook.id, gl: momoBook.gl_account_code, name: momoBook.name }
          : null,
        airtelEligibleCodes: airtelCodes,
        airtelDefaultId,
      },
      gates,
      verdict: failed.length === 0 ? 'PASS' : 'FAIL',
      failedGateIds: failed.map((g) => g.id),
      ssot: {
        server: 'SamplePOS.Server/src/modules/supplier-payments/supplierPaymentPayFrom.ts',
        client: 'samplepos.client/src/utils/supplierPaymentPayFrom.ts',
      },
    };

    const outJson = path.join(repoRoot, 'PROOF_SUPPLIER_AIRTEL_PAY_FROM_LIVE.json');
    const outMd = path.join(repoRoot, 'PROOF_SUPPLIER_AIRTEL_PAY_FROM_LIVE.md');
    fs.writeFileSync(outJson, JSON.stringify(proof, null, 2));
    fs.writeFileSync(
      outMd,
      [
        '# PROOF: Supplier Airtel Pay-From (LIVE measured)',
        '',
        `- Database: \`${dbName}\``,
        `- Airtel default GL: **${airtelDefault}**`,
        `- Centenary: **${centenary ? `${centenary.gl_account_code} ${centenary.name}` : 'n/a'}**`,
        `- Verdict: **${proof.verdict}**`,
        '',
        '## Gates (executed, not grepped)',
        ...gates.map((g) => `- ${g.pass ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
        '',
        '## SSOT',
        `- Server: \`${proof.ssot.server}\``,
        `- Client: \`${proof.ssot.client}\``,
      ].join('\n'),
    );

    console.log(`\nVerdict: ${proof.verdict} → ${outJson}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
