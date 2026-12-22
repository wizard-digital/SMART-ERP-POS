/**
 * Serialises the Sales Department live evidence suites that borrow and restore
 * shared tenant rows (registers, products, categories, policy). Jest runs files
 * in parallel workers; without this one suite can create/delete a row another
 * suite is using as a fixture.
 */

import pg from 'pg';

const SALES_DEPARTMENT_LIVE_LOCK_KEY = 665_670_001;

export const SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS = 600_000;

export async function acquireSalesDepartmentLiveLock(url: string): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('SELECT pg_advisory_lock($1)', [SALES_DEPARTMENT_LIVE_LOCK_KEY]);
  return async () => {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [SALES_DEPARTMENT_LIVE_LOCK_KEY]);
    } finally {
      await client.end();
    }
  };
}
