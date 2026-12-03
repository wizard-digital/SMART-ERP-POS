/**
 * Feature flag: internal_issue_engine_enabled on system_settings.
 * Default false. Effective Store Issue access = restaurant OR this flag.
 */

import type { Pool, PoolClient } from 'pg';
import { tableHasColumn } from '../../db/schemaColumnCache.js';
import { isRestaurantModeEnabled } from '../restaurant/restaurantSettings.js';

export type DbConn = Pool | PoolClient;

export async function isInternalIssueEngineFlagOn(conn: DbConn): Promise<boolean> {
  const hasFlagColumn = await tableHasColumn(conn, 'system_settings', 'internal_issue_engine_enabled');
  if (!hasFlagColumn) {
    return false;
  }

  const result = await conn.query<{ enabled: boolean }>(
    `SELECT COALESCE(internal_issue_engine_enabled, false) AS enabled
     FROM system_settings
     LIMIT 1`,
  );

  return result.rows[0]?.enabled ?? false;
}

/**
 * Effective Store Issue tenant access (restaurant legacy path OR opt-in engine).
 * Does not check schema presence — callers still assert tables exist.
 */
export async function isStoreIssueTenantAccessEnabled(conn: DbConn): Promise<boolean> {
  if (await isRestaurantModeEnabled(conn)) return true;
  return isInternalIssueEngineFlagOn(conn);
}
