/**
 * Sales Departments master — tenant DB repository.
 * No hardcoded business-type department names.
 */

import type { Pool, PoolClient } from 'pg';

export interface SalesDepartmentRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  parent_id: string | null;
  manager_user_id: string | null;
  is_active: boolean;
  archived_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
  default_cash_register_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SalesDepartment {
  id: string;
  code: string;
  name: string;
  description: string | null;
  parentId: string | null;
  managerUserId: string | null;
  isActive: boolean;
  archivedAt: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  defaultCashRegisterId: string | null;
  createdAt: string;
  updatedAt: string;
}

function normalize(row: SalesDepartmentRow): SalesDepartment {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    parentId: row.parent_id,
    managerUserId: row.manager_user_id,
    isActive: row.is_active,
    archivedAt: row.archived_at,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    defaultCashRegisterId: row.default_cash_register_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_COLS = `
  id, code, name, description, parent_id, manager_user_id,
  is_active, archived_at, effective_from, effective_to,
  default_cash_register_id, created_at, updated_at
`;

export const salesDepartmentRepository = {
  async list(
    pool: Pool | PoolClient,
    opts?: { includeArchived?: boolean; activeOnly?: boolean }
  ): Promise<SalesDepartment[]> {
    const clauses: string[] = [];
    if (!opts?.includeArchived) clauses.push('archived_at IS NULL');
    if (opts?.activeOnly) clauses.push('is_active = TRUE');
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await pool.query<SalesDepartmentRow>(
      `SELECT ${SELECT_COLS} FROM sales_departments ${where} ORDER BY code`
    );
    return result.rows.map(normalize);
  },

  async getById(pool: Pool | PoolClient, id: string): Promise<SalesDepartment | null> {
    const result = await pool.query<SalesDepartmentRow>(
      `SELECT ${SELECT_COLS} FROM sales_departments WHERE id = $1`,
      [id]
    );
    return result.rows[0] ? normalize(result.rows[0]) : null;
  },

  /** Row lock held until commit; serialises archive/deactivate/delete against default assignment. */
  async lockForRemoval(client: PoolClient, id: string): Promise<SalesDepartment | null> {
    const result = await client.query<SalesDepartmentRow>(
      `SELECT ${SELECT_COLS} FROM sales_departments WHERE id = $1 FOR UPDATE`,
      [id]
    );
    return result.rows[0] ? normalize(result.rows[0]) : null;
  },

  /**
   * True when the department is not archived (and active, unless requireActive is false).
   * Holds a share lock until commit so a concurrent archive waits and then sees this reference.
   */
  async lockAssignable(
    client: PoolClient,
    id: string,
    opts: { requireActive?: boolean } = {}
  ): Promise<boolean> {
    const activeClause = opts.requireActive === false ? '' : 'AND is_active = TRUE';
    const result = await client.query(
      `SELECT 1 FROM sales_departments
       WHERE id = $1 AND archived_at IS NULL ${activeClause}
       FOR SHARE`,
      [id]
    );
    return (result.rowCount ?? 0) > 0;
  },

  async getByCode(pool: Pool | PoolClient, code: string): Promise<SalesDepartment | null> {
    const result = await pool.query<SalesDepartmentRow>(
      `SELECT ${SELECT_COLS} FROM sales_departments WHERE lower(code) = lower($1)`,
      [code]
    );
    return result.rows[0] ? normalize(result.rows[0]) : null;
  },

  async create(
    pool: Pool | PoolClient,
    data: {
      code: string;
      name: string;
      description?: string | null;
      parentId?: string | null;
      managerUserId?: string | null;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      defaultCashRegisterId?: string | null;
    }
  ): Promise<SalesDepartment> {
    const result = await pool.query<SalesDepartmentRow>(
      `INSERT INTO sales_departments (
         code, name, description, parent_id, manager_user_id,
         effective_from, effective_to, default_cash_register_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${SELECT_COLS}`,
      [
        data.code.trim().toUpperCase(),
        data.name.trim(),
        data.description ?? null,
        data.parentId ?? null,
        data.managerUserId ?? null,
        data.effectiveFrom ?? null,
        data.effectiveTo ?? null,
        data.defaultCashRegisterId ?? null,
      ]
    );
    return normalize(result.rows[0]!);
  },

  async update(
    pool: Pool | PoolClient,
    id: string,
    data: {
      name?: string;
      description?: string | null;
      parentId?: string | null;
      managerUserId?: string | null;
      isActive?: boolean;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      defaultCashRegisterId?: string | null;
    }
  ): Promise<SalesDepartment | null> {
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [];
    let i = 1;

    if (data.name !== undefined) {
      sets.push(`name = $${i++}`);
      params.push(data.name.trim());
    }
    if (data.description !== undefined) {
      sets.push(`description = $${i++}`);
      params.push(data.description);
    }
    if (data.parentId !== undefined) {
      sets.push(`parent_id = $${i++}`);
      params.push(data.parentId);
    }
    if (data.managerUserId !== undefined) {
      sets.push(`manager_user_id = $${i++}`);
      params.push(data.managerUserId);
    }
    if (data.isActive !== undefined) {
      sets.push(`is_active = $${i++}`);
      params.push(data.isActive);
    }
    if (data.effectiveFrom !== undefined) {
      sets.push(`effective_from = $${i++}`);
      params.push(data.effectiveFrom);
    }
    if (data.effectiveTo !== undefined) {
      sets.push(`effective_to = $${i++}`);
      params.push(data.effectiveTo);
    }
    if (data.defaultCashRegisterId !== undefined) {
      sets.push(`default_cash_register_id = $${i++}`);
      params.push(data.defaultCashRegisterId);
    }

    params.push(id);
    const result = await pool.query<SalesDepartmentRow>(
      `UPDATE sales_departments SET ${sets.join(', ')} WHERE id = $${i} AND archived_at IS NULL
       RETURNING ${SELECT_COLS}`,
      params
    );
    return result.rows[0] ? normalize(result.rows[0]) : null;
  },

  async archive(pool: Pool | PoolClient, id: string): Promise<SalesDepartment | null> {
    const result = await pool.query<SalesDepartmentRow>(
      `UPDATE sales_departments
       SET is_active = FALSE, archived_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND archived_at IS NULL
       RETURNING ${SELECT_COLS}`,
      [id]
    );
    return result.rows[0] ? normalize(result.rows[0]) : null;
  },

  async countSaleItemReferences(pool: Pool | PoolClient, id: string): Promise<number> {
    const result = await pool.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM sale_items WHERE sales_department_id = $1`,
      [id]
    );
    return parseInt(result.rows[0]?.c || '0', 10);
  },

  /** Where this department is still configured as an attribution default. */
  async countDefaultReferences(
    pool: Pool | PoolClient,
    id: string
  ): Promise<{
    fallback: number;
    products: number;
    categories: number;
    registers: number;
    stations: number;
  }> {
    const tables = await pool.query<{ registers: string | null; stations: string | null }>(
      `SELECT to_regclass('public.cash_registers')::text AS registers,
              to_regclass('public.restaurant_stations')::text AS stations`
    );
    const count = async (sql: string): Promise<number> => {
      const r = await pool.query<{ c: string }>(sql, [id]);
      return parseInt(r.rows[0]?.c || '0', 10);
    };
    // cash_registers / restaurant_stations are optional per tenant (migration 666 guards them).
    return {
      fallback: await count(
        `SELECT COUNT(*)::text AS c FROM system_settings WHERE sales_department_fallback_id = $1`
      ),
      products: await count(
        `SELECT COUNT(*)::text AS c FROM products WHERE default_sales_department_id = $1`
      ),
      categories: await count(
        `SELECT COUNT(*)::text AS c FROM product_categories WHERE default_sales_department_id = $1`
      ),
      registers: tables.rows[0]?.registers
        ? await count(
            `SELECT COUNT(*)::text AS c FROM cash_registers WHERE default_sales_department_id = $1`
          )
        : 0,
      stations: tables.rows[0]?.stations
        ? await count(
            `SELECT COUNT(*)::text AS c FROM restaurant_stations WHERE default_sales_department_id = $1`
          )
        : 0,
    };
  },

  async countChildDepartments(pool: Pool | PoolClient, id: string): Promise<number> {
    const result = await pool.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM sales_departments WHERE parent_id = $1 AND archived_at IS NULL`,
      [id]
    );
    return parseInt(result.rows[0]?.c || '0', 10);
  },

  /** Returns true if assigning parentId to id would create a cycle. */
  async wouldCreateCycle(
    pool: Pool | PoolClient,
    id: string,
    parentId: string
  ): Promise<boolean> {
    if (id === parentId) return true;
    const result = await pool.query<{ id: string }>(
      `WITH RECURSIVE ancestors AS (
         SELECT id, parent_id FROM sales_departments WHERE id = $1
         UNION ALL
         SELECT d.id, d.parent_id
         FROM sales_departments d
         JOIN ancestors a ON d.id = a.parent_id
       )
       SELECT id FROM ancestors WHERE id = $2
       LIMIT 1`,
      [parentId, id]
    );
    return result.rows.length > 0;
  },

  async getPolicy(pool: Pool | PoolClient): Promise<{
    reportingEnabled: boolean;
    stationMappingEnabled: boolean;
    mandatoryAttribution: boolean;
    fallbackDepartmentId: string | null;
  }> {
    const result = await pool.query<{
      sales_department_reporting_enabled: boolean;
      sales_department_station_mapping_enabled: boolean;
      sales_department_mandatory_attribution: boolean;
      sales_department_fallback_id: string | null;
    }>(
      `SELECT
         COALESCE(sales_department_reporting_enabled, FALSE) AS sales_department_reporting_enabled,
         COALESCE(sales_department_station_mapping_enabled, FALSE) AS sales_department_station_mapping_enabled,
         COALESCE(sales_department_mandatory_attribution, FALSE) AS sales_department_mandatory_attribution,
         sales_department_fallback_id
       FROM system_settings
       LIMIT 1`
    );
    const row = result.rows[0];
    return {
      reportingEnabled: row?.sales_department_reporting_enabled ?? false,
      stationMappingEnabled: row?.sales_department_station_mapping_enabled ?? false,
      mandatoryAttribution: row?.sales_department_mandatory_attribution ?? false,
      fallbackDepartmentId: row?.sales_department_fallback_id ?? null,
    };
  },

  async updatePolicy(
    pool: Pool | PoolClient,
    data: {
      reportingEnabled?: boolean;
      stationMappingEnabled?: boolean;
      mandatoryAttribution?: boolean;
      fallbackDepartmentId?: string | null;
    }
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (data.reportingEnabled !== undefined) {
      sets.push(`sales_department_reporting_enabled = $${i++}`);
      params.push(data.reportingEnabled);
    }
    if (data.stationMappingEnabled !== undefined) {
      sets.push(`sales_department_station_mapping_enabled = $${i++}`);
      params.push(data.stationMappingEnabled);
    }
    if (data.mandatoryAttribution !== undefined) {
      sets.push(`sales_department_mandatory_attribution = $${i++}`);
      params.push(data.mandatoryAttribution);
    }
    if (data.fallbackDepartmentId !== undefined) {
      sets.push(`sales_department_fallback_id = $${i++}`);
      params.push(data.fallbackDepartmentId);
    }
    if (sets.length === 0) return;
    await pool.query(`UPDATE system_settings SET ${sets.join(', ')}`, params);
  },
};
