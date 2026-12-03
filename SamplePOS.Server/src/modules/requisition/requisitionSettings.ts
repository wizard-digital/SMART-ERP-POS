/**
 * Feature flag: requisition_engine_enabled on system_settings.
 * Default false. Effective ON also requires Multistore (catalog + assert).
 */

import type { Pool, PoolClient } from 'pg';
import { tableHasColumn } from '../../db/schemaColumnCache.js';
import { isMultistoreEnabled } from '../inventory/warehouse/multistoreSettings.js';

export type DbConn = Pool | PoolClient;

export async function isRequisitionEngineFlagOn(conn: DbConn): Promise<boolean> {
  const hasFlagColumn = await tableHasColumn(conn, 'system_settings', 'requisition_engine_enabled');
  if (!hasFlagColumn) {
    return false;
  }

  const result = await conn.query<{ enabled: boolean }>(
    `SELECT COALESCE(requisition_engine_enabled, false) AS enabled
     FROM system_settings
     LIMIT 1`,
  );

  return result.rows[0]?.enabled ?? false;
}

/**
 * Effective engine: flag ON and Multistore ON.
 * Fulfillment remains store transfers — this gate only opens the requisition surface.
 */
export async function isRequisitionEngineEnabled(conn: DbConn): Promise<boolean> {
  if (!(await isRequisitionEngineFlagOn(conn))) {
    return false;
  }
  return isMultistoreEnabled(conn);
}
