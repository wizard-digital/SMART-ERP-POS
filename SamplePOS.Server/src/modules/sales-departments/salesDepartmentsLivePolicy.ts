/**
 * Live evidence suites assert attribution outcomes that depend on the tenant's
 * Sales Department policy (fallback, station mapping, mandatory attribution).
 * Operators may have changed those settings, so suites run against the column
 * defaults and put the operator's values back afterwards.
 */

import type pg from 'pg';

type PolicyRow = {
  fallback: string | null;
  station: boolean | null;
  mandatory: boolean | null;
};

export async function useDefaultSalesDepartmentPolicy(pool: pg.Pool): Promise<() => Promise<void>> {
  const prior = await pool.query<PolicyRow>(
    `SELECT sales_department_fallback_id AS fallback,
            sales_department_station_mapping_enabled AS station,
            sales_department_mandatory_attribution AS mandatory
       FROM system_settings LIMIT 1`
  );
  const row = prior.rows[0];
  if (!row) return async () => {};
  await pool.query(
    `UPDATE system_settings SET
       sales_department_fallback_id = NULL,
       sales_department_station_mapping_enabled = FALSE,
       sales_department_mandatory_attribution = FALSE`
  );
  return async () => {
    await pool.query(
      `UPDATE system_settings SET
         sales_department_fallback_id = $1,
         sales_department_station_mapping_enabled = $2,
         sales_department_mandatory_attribution = $3`,
      [row.fallback, row.station, row.mandatory]
    );
  };
}

export async function stationMappingColumnDefault(pool: pg.Pool): Promise<string | null> {
  const r = await pool.query<{ d: string | null }>(
    `SELECT column_default AS d FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'system_settings'
        AND column_name = 'sales_department_station_mapping_enabled'`
  );
  return r.rows[0]?.d ?? null;
}
