/**
 * REAL Postgres: account-source postconditions follow PostingGovernanceService —
 * an empty AllowedSources list is unrestricted, a non-empty list must name the source.
 * Regression: 597 reported false drift (and was re-applied on every tenant check) when 2200 was unrestricted.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/system/migrationPostconditions.allowedSources.realpg.test.ts --forceExit
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScratchFromTemplate, type TemplateScratch } from '../../test/realPgTemplate.js';
import { verifyMigrationPostcondition } from './migrationPostconditions.js';

const FILE_597 = '597_deposit_application_posting_source.sql';
let db: TemplateScratch | null = null;

beforeAll(async () => {
  db = await createScratchFromTemplate();
  if (!db) {
    // eslint-disable-next-line no-console
    console.warn('\n*** migrationPostconditions.allowedSources.realpg: SKIPPED — local template missing. ***\n');
  }
});

afterAll(async () => {
  await db?.drop();
}, 120000);

const maybe = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!db) return;
    await fn();
  });

const setSources = (code: string, sources: string[]) =>
  db!.pool.query(`UPDATE accounts SET "AllowedSources" = $2::text[] WHERE "AccountCode" = $1`, [code, sources]);

describe('597 postcondition vs AllowedSources semantics', () => {
  maybe('unrestricted 2200 (empty list) is not drift; a restricted list without the source is; 597 heals it', async () => {
    await setSources('1200', ['PAYMENT_RECEIPT', 'DEPOSIT_APPLICATION']);

    await setSources('2200', []);
    expect(await verifyMigrationPostcondition(db!.pool, FILE_597)).toBe(true);

    await setSources('2200', ['PAYMENT_RECEIPT']);
    expect(await verifyMigrationPostcondition(db!.pool, FILE_597)).toBe(false);

    const sqlDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../shared/sql');
    const sql597 = readFileSync(path.join(sqlDir, FILE_597), 'utf8');
    await db!.pool.query(sql597);
    expect(await verifyMigrationPostcondition(db!.pool, FILE_597)).toBe(true);

    // Idempotent: re-running never duplicates the source.
    await db!.pool.query(sql597);
    const { rows } = await db!.pool.query<{ n: number }>(
      `SELECT array_length(array_positions("AllowedSources", 'DEPOSIT_APPLICATION'), 1) AS n
         FROM accounts WHERE "AccountCode" = '2200'`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  maybe('restricted 1200 without DEPOSIT_APPLICATION is drift even when 2200 is unrestricted', async () => {
    await setSources('2200', []);
    await setSources('1200', ['PAYMENT_RECEIPT']);
    expect(await verifyMigrationPostcondition(db!.pool, FILE_597)).toBe(false);
  });
});
