/**
 * Tenant history profile from system_settings (visibility mask only).
 */

import type { Pool, PoolClient } from 'pg';
import { tableHasColumn } from '../../db/schemaColumnCache.js';
import {
  DEFAULT_HISTORY_PROFILE,
  normalizeHistoryFamilies,
  normalizeHistoryProfileId,
  resolveHistoryProfile,
  type HistoryFamilyId,
  type HistoryProfileId,
  type ResolvedHistoryProfile,
} from '../../../../shared/inventory/historyProfileSsot.js';

export type DbConn = Pool | PoolClient;

export async function getHistoryProfileSettings(conn: DbConn): Promise<{
  profile: HistoryProfileId;
  families: HistoryFamilyId[] | null;
}> {
  const hasProfile = await tableHasColumn(conn, 'system_settings', 'history_profile');
  if (!hasProfile) {
    return { profile: DEFAULT_HISTORY_PROFILE, families: null };
  }

  const hasFamilies = await tableHasColumn(conn, 'system_settings', 'history_families');
  const result = await conn.query<{
    history_profile: string | null;
    history_families: string[] | null;
  }>(
    hasFamilies
      ? `SELECT history_profile, history_families FROM system_settings LIMIT 1`
      : `SELECT history_profile, NULL::text[] AS history_families FROM system_settings LIMIT 1`,
  );

  const row = result.rows[0];
  return {
    profile: normalizeHistoryProfileId(row?.history_profile),
    families: normalizeHistoryFamilies(row?.history_families),
  };
}

export async function resolveTenantHistoryProfile(conn: DbConn): Promise<ResolvedHistoryProfile> {
  const { profile, families } = await getHistoryProfileSettings(conn);
  return resolveHistoryProfile(profile, families);
}
