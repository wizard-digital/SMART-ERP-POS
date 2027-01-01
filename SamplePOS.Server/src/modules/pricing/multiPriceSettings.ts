/**
 * Feature flag: multi_price_enabled on system_settings.
 * Default false — missing column or query failure keeps legacy retail pricing.
 */

import type { Pool, PoolClient } from 'pg';
import { tableHasColumn } from '../../db/schemaColumnCache.js';

export type DbConn = Pool | PoolClient;
export type MultiPriceMissingPolicy = 'FALLBACK_RETAIL' | 'STRICT';

export interface MultiPriceSettings {
  enabled: boolean;
  missingPolicy: MultiPriceMissingPolicy;
}

export async function getMultiPriceSettings(conn: DbConn): Promise<MultiPriceSettings> {
  try {
    const hasFlag = await tableHasColumn(conn, 'system_settings', 'multi_price_enabled');
    if (!hasFlag) {
      return { enabled: false, missingPolicy: 'FALLBACK_RETAIL' };
    }

    const hasPolicy = await tableHasColumn(conn, 'system_settings', 'multi_price_missing_policy');
    const result = await conn.query<{
      enabled: boolean;
      missing_policy: string | null;
    }>(
      hasPolicy
        ? `SELECT COALESCE(multi_price_enabled, false) AS enabled,
                  COALESCE(multi_price_missing_policy, 'FALLBACK_RETAIL') AS missing_policy
           FROM system_settings
           LIMIT 1`
        : `SELECT COALESCE(multi_price_enabled, false) AS enabled,
                  'FALLBACK_RETAIL'::text AS missing_policy
           FROM system_settings
           LIMIT 1`,
    );

    const row = result.rows[0];
    const policy = row?.missing_policy === 'STRICT' ? 'STRICT' : 'FALLBACK_RETAIL';
    return {
      enabled: row?.enabled === true,
      missingPolicy: policy,
    };
  } catch {
    return { enabled: false, missingPolicy: 'FALLBACK_RETAIL' };
  }
}

export async function isMultiPriceEnabled(conn: DbConn): Promise<boolean> {
  const settings = await getMultiPriceSettings(conn);
  return settings.enabled;
}
