/**
 * Sales Departments service — CRUD, hierarchy guards, attribution helpers.
 */

import type { Pool, PoolClient } from 'pg';
import { ValidationError, NotFoundError, ConflictError } from '../../middleware/errorHandler.js';
import { logAction } from '../audit/auditService.js';
import { UnitOfWork } from '../../db/unitOfWork.js';
import type { AuditContext } from '../../../../shared/types/audit.js';
import {
  assertMandatoryAttribution,
  resolveSaleLineAttribution,
  type AttributionPolicy,
  type LineAttributionInput,
  type LineAttributionResult,
  type SalesDepartmentRef,
} from '../../../../shared/domain/salesDepartmentAttributionSsot.js';
import {
  salesDepartmentRepository,
  type SalesDepartment,
} from './salesDepartmentRepository.js';
import { assertSalesDepartmentAssignable } from './salesDepartmentAssignment.js';

function toRef(d: SalesDepartment): SalesDepartmentRef {
  return {
    id: d.id,
    code: d.code,
    name: d.name,
    isActive: d.isActive,
    archivedAt: d.archivedAt,
  };
}

type RemovalVerb = 'archive' | 'deactivate' | 'delete';

async function assertNoActiveChildren(
  client: PoolClient,
  id: string,
  verb: RemovalVerb
): Promise<void> {
  const children = await salesDepartmentRepository.countChildDepartments(client, id);
  if (children > 0) {
    throw new ValidationError(
      `Cannot ${verb} a Sales Department that still has active child departments`
    );
  }
}

/** Single rule for archive, deactivate and delete: a configured default must be changed first. */
async function assertNotConfiguredDefault(
  client: PoolClient,
  dept: SalesDepartment,
  verb: RemovalVerb
): Promise<void> {
  const refs = await salesDepartmentRepository.countDefaultReferences(client, dept.id);
  const defaultFor = [
    refs.registers > 0 ? `${refs.registers} register${refs.registers === 1 ? '' : 's'}` : null,
    refs.products > 0 ? `${refs.products} product${refs.products === 1 ? '' : 's'}` : null,
    refs.categories > 0
      ? `${refs.categories} categor${refs.categories === 1 ? 'y' : 'ies'}`
      : null,
    refs.stations > 0 ? `${refs.stations} kitchen station${refs.stations === 1 ? '' : 's'}` : null,
  ].filter((s): s is string => s !== null);
  const usedAs = [
    refs.fallback > 0 ? 'the fallback department in the attribution policy' : null,
    defaultFor.length > 0 ? `the default for ${defaultFor.join(', ')}` : null,
  ].filter((s): s is string => s !== null);
  if (usedAs.length > 0) {
    throw new ValidationError(
      `Cannot ${verb} ${dept.code} — ${dept.name}: it is still ${usedAs.join(' and ')}. Change that first.`
    );
  }
}

export const salesDepartmentService = {
  assertAssignable: assertSalesDepartmentAssignable,

  async list(
    pool: Pool,
    opts?: { includeArchived?: boolean; activeOnly?: boolean }
  ): Promise<SalesDepartment[]> {
    return salesDepartmentRepository.list(pool, opts);
  },

  async getById(pool: Pool, id: string): Promise<SalesDepartment> {
    const row = await salesDepartmentRepository.getById(pool, id);
    if (!row) throw new NotFoundError('Sales Department');
    return row;
  },

  async getHierarchy(pool: Pool): Promise<Array<SalesDepartment & { children: SalesDepartment[] }>> {
    const all = await salesDepartmentRepository.list(pool, { includeArchived: false });
    const map = new Map<string, SalesDepartment & { children: SalesDepartment[] }>();
    const roots: Array<SalesDepartment & { children: SalesDepartment[] }> = [];
    for (const d of all) map.set(d.id, { ...d, children: [] });
    for (const d of all) {
      const node = map.get(d.id)!;
      if (d.parentId && map.has(d.parentId)) {
        map.get(d.parentId)!.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return roots;
  },

  async create(
    pool: Pool,
    data: {
      code: string;
      name: string;
      description?: string | null;
      parentId?: string | null;
      managerUserId?: string | null;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
      defaultCashRegisterId?: string | null;
    },
    audit?: AuditContext
  ): Promise<SalesDepartment> {
    if (!data.code?.trim() || !data.name?.trim()) {
      throw new ValidationError('code and name are required');
    }
    const existing = await salesDepartmentRepository.getByCode(pool, data.code.trim());
    if (existing) throw new ConflictError(`Sales Department code already exists: ${data.code}`);

    const created = await UnitOfWork.run(pool, async (client) => {
      if (
        data.parentId &&
        !(await salesDepartmentRepository.lockAssignable(client, data.parentId, {
          requireActive: false,
        }))
      ) {
        throw new ValidationError('Parent Sales Department not found or archived');
      }
      return salesDepartmentRepository.create(client, data);
    });
    if (audit) {
      await logAction(
        pool,
        {
          entityType: 'SALES_DEPARTMENT',
          entityId: created.id,
          action: 'CREATE',
          actionDetails: `Sales Department created: ${created.code} — ${created.name}`,
          severity: 'INFO',
          category: 'MASTER_DATA',
          tags: ['sales-department', 'create'],
        },
        audit
      );
    }
    return created;
  },

  async update(
    pool: Pool,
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
    },
    audit?: AuditContext
  ): Promise<SalesDepartment> {
    const updated = await UnitOfWork.run(pool, async (client) => {
      const existing = await salesDepartmentRepository.lockForRemoval(client, id);
      if (!existing || existing.archivedAt) throw new NotFoundError('Sales Department');

      if (data.parentId !== undefined && data.parentId !== null) {
        if (await salesDepartmentRepository.wouldCreateCycle(client, id, data.parentId)) {
          throw new ValidationError('Circular Sales Department hierarchy is not allowed');
        }
        if (
          !(await salesDepartmentRepository.lockAssignable(client, data.parentId, {
            requireActive: false,
          }))
        ) {
          throw new ValidationError('Parent Sales Department not found or archived');
        }
      }

      if (data.isActive === false && existing.isActive) {
        await assertNotConfiguredDefault(client, existing, 'deactivate');
      }

      const row = await salesDepartmentRepository.update(client, id, data);
      if (!row) throw new NotFoundError('Sales Department');
      return row;
    });

    if (audit) {
      await logAction(
        pool,
        {
          entityType: 'SALES_DEPARTMENT',
          entityId: id,
          action: 'UPDATE',
          actionDetails: `Sales Department updated: ${updated.code}`,
          severity: 'INFO',
          category: 'MASTER_DATA',
          tags: ['sales-department', 'update'],
        },
        audit
      );
    }
    return updated;
  },

  async archive(pool: Pool, id: string, audit?: AuditContext): Promise<SalesDepartment> {
    const archived = await UnitOfWork.run(pool, async (client) => {
      const existing = await salesDepartmentRepository.lockForRemoval(client, id);
      if (!existing || existing.archivedAt) throw new NotFoundError('Sales Department');
      await assertNoActiveChildren(client, id, 'archive');
      await assertNotConfiguredDefault(client, existing, 'archive');
      const row = await salesDepartmentRepository.archive(client, id);
      if (!row) throw new NotFoundError('Sales Department');
      return row;
    });

    if (audit) {
      await logAction(
        pool,
        {
          entityType: 'SALES_DEPARTMENT',
          entityId: id,
          action: 'DELETE',
          actionDetails: `Sales Department archived: ${archived.code} (historical references retained)`,
          severity: 'WARNING',
          category: 'MASTER_DATA',
          tags: ['sales-department', 'archive'],
        },
        audit
      );
    }
    return archived;
  },

  /**
   * Hard delete only when never referenced by sale lines and no children.
   * Prefer archive for operational use.
   */
  async deleteIfUnused(pool: Pool, id: string, audit?: AuditContext): Promise<void> {
    const existing = await UnitOfWork.run(pool, async (client) => {
      const dept = await salesDepartmentRepository.lockForRemoval(client, id);
      if (!dept) throw new NotFoundError('Sales Department');

      const refs = await salesDepartmentRepository.countSaleItemReferences(client, id);
      if (refs > 0) {
        throw new ConflictError(
          `Cannot delete Sales Department referenced by ${refs} sale line(s). Archive instead.`
        );
      }
      await assertNoActiveChildren(client, id, 'delete');
      // FKs are ON DELETE SET NULL: deleting would silently clear every default that points here.
      await assertNotConfiguredDefault(client, dept, 'delete');

      await client.query(`DELETE FROM sales_departments WHERE id = $1`, [id]);
      return dept;
    });
    if (audit) {
      await logAction(
        pool,
        {
          entityType: 'SALES_DEPARTMENT',
          entityId: id,
          action: 'DELETE',
          actionDetails: `Sales Department deleted: ${existing.code}`,
          severity: 'WARNING',
          category: 'MASTER_DATA',
          tags: ['sales-department', 'delete'],
        },
        audit
      );
    }
  },

  async getPolicy(pool: Pool) {
    return salesDepartmentRepository.getPolicy(pool);
  },

  async updatePolicy(
    pool: Pool,
    data: {
      reportingEnabled?: boolean;
      stationMappingEnabled?: boolean;
      mandatoryAttribution?: boolean;
      fallbackDepartmentId?: string | null;
    },
    audit?: AuditContext
  ) {
    await UnitOfWork.run(pool, async (client) => {
      const current = await salesDepartmentRepository.getPolicy(client);
      await salesDepartmentService.assertAssignable(client, data.fallbackDepartmentId, {
        label: 'Fallback Sales Department',
        currentId: current.fallbackDepartmentId,
      });
      await salesDepartmentRepository.updatePolicy(client, data);
    });
    if (audit) {
      await logAction(
        pool,
        {
          entityType: 'SALES_DEPARTMENT',
          // audit_log.entity_id is UUID; the policy is a singleton, so identify it by number.
          entityNumber: 'SALES_DEPARTMENT_POLICY',
          action: 'UPDATE',
          actionDetails: `Sales Department policy updated: ${JSON.stringify(data)}`,
          severity: 'INFO',
          category: 'CONFIGURATION',
          tags: ['sales-department', 'policy'],
        },
        audit
      );
    }
    return salesDepartmentRepository.getPolicy(pool);
  },

  /**
   * Resolve attribution for createSale lines.
   * Loads departments + policy once; resolves defaults from product/category/register/station.
   */
  async resolveLinesForSale(
    pool: Pool | PoolClient,
    lines: Array<{
      productId?: string | null;
      kitchenStation?: string | null;
      explicitDepartmentId?: string | null;
      preserved?: LineAttributionInput['preserved'];
    }>,
    opts: { cashRegisterSessionId?: string | null }
  ): Promise<LineAttributionResult[]> {
    const [departments, policyRow] = await Promise.all([
      salesDepartmentRepository.list(pool, { includeArchived: true }),
      salesDepartmentRepository.getPolicy(pool as Pool),
    ]);
    const byId = new Map(departments.map((d) => [d.id, toRef(d)]));
    const policy: AttributionPolicy = {
      stationMappingEnabled: policyRow.stationMappingEnabled,
      mandatoryAttribution: policyRow.mandatoryAttribution,
      fallbackDepartmentId: policyRow.fallbackDepartmentId,
    };

    // Register default via session → register
    let registerDefaultId: string | null = null;
    if (opts.cashRegisterSessionId) {
      const reg = await pool.query<{ default_sales_department_id: string | null }>(
        `SELECT r.default_sales_department_id
         FROM cash_register_sessions s
         JOIN cash_registers r ON r.id = s.register_id
         WHERE s.id = $1`,
        [opts.cashRegisterSessionId]
      );
      registerDefaultId = reg.rows[0]?.default_sales_department_id ?? null;
    }

    const productIds = [
      ...new Set(
        lines
          .map((l) => l.productId)
          .filter((id): id is string => !!id && !id.startsWith('custom_'))
      ),
    ];

    const productDefaults = new Map<
      string,
      {
        defaultSalesDepartmentId: string | null;
        categoryId: string | null;
        categoryName: string | null;
        categoryDefaultSalesDepartmentId: string | null;
        kitchenStation: string | null;
      }
    >();

    if (productIds.length > 0) {
      const pr = await pool.query<{
        id: string;
        default_sales_department_id: string | null;
        category_id: string | null;
        category: string | null;
        kitchen_station: string | null;
        cat_default: string | null;
        cat_name: string | null;
      }>(
        `SELECT p.id,
                p.default_sales_department_id,
                p.category_id,
                p.category,
                p.kitchen_station,
                pc.default_sales_department_id AS cat_default,
                pc.name AS cat_name
         FROM products p
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE p.id = ANY($1::uuid[])`,
        [productIds]
      );
      for (const row of pr.rows) {
        productDefaults.set(row.id, {
          defaultSalesDepartmentId: row.default_sales_department_id,
          categoryId: row.category_id,
          categoryName: row.cat_name || row.category || null,
          categoryDefaultSalesDepartmentId: row.cat_default,
          kitchenStation: row.kitchen_station,
        });
      }
    }

    // Station defaults (only fetched when policy enables — still load codes for mapping)
    const stationDefaults = new Map<string, string | null>();
    if (policy.stationMappingEnabled) {
      const stations = await pool.query<{ code: string; default_sales_department_id: string | null }>(
        `SELECT code, default_sales_department_id FROM restaurant_stations WHERE is_active = TRUE`
      );
      for (const s of stations.rows) {
        stationDefaults.set(String(s.code).toUpperCase(), s.default_sales_department_id);
      }
    }

    const results: LineAttributionResult[] = lines.map((line) => {
      const pd = line.productId ? productDefaults.get(line.productId) : undefined;
      const stationCode = (line.kitchenStation || pd?.kitchenStation || '').toUpperCase() || null;
      const input: LineAttributionInput = {
        explicitDepartmentId: line.explicitDepartmentId,
        preserved: line.preserved,
        productDefaultDepartmentId: pd?.defaultSalesDepartmentId,
        categoryDefaultDepartmentId: pd?.categoryDefaultSalesDepartmentId,
        registerDefaultDepartmentId: registerDefaultId,
        stationDefaultDepartmentId: stationCode
          ? stationDefaults.get(stationCode) ?? null
          : null,
        productCategoryId: pd?.categoryId,
        productCategoryName: pd?.categoryName,
      };
      return resolveSaleLineAttribution(input, byId, policy);
    });

    assertMandatoryAttribution(results, policy);
    return results;
  },

  async listCorrectionsForSaleItem(
    pool: Pool | PoolClient,
    saleItemId: string
  ): Promise<
    Array<{
      id: string;
      saleItemId: string;
      oldSalesDepartmentId: string | null;
      oldSalesDepartmentCode: string | null;
      oldSalesDepartmentName: string | null;
      oldAttributionSource: string | null;
      newSalesDepartmentId: string | null;
      newSalesDepartmentCode: string | null;
      newSalesDepartmentName: string | null;
      newAttributionSource: string;
      reason: string;
      correctedBy: string;
      correctedByName: string | null;
      correctedAt: string;
    }>
  > {
    const result = await pool.query<{
      id: string;
      sale_item_id: string;
      old_sales_department_id: string | null;
      old_sales_department_code: string | null;
      old_sales_department_name: string | null;
      old_attribution_source: string | null;
      new_sales_department_id: string | null;
      new_sales_department_code: string | null;
      new_sales_department_name: string | null;
      new_attribution_source: string;
      reason: string;
      corrected_by: string;
      corrected_by_name: string | null;
      corrected_at: string;
    }>(
      `SELECT c.id, c.sale_item_id,
              c.old_sales_department_id, c.old_sales_department_code,
              c.old_sales_department_name, c.old_attribution_source,
              c.new_sales_department_id, c.new_sales_department_code,
              c.new_sales_department_name, c.new_attribution_source,
              c.reason, c.corrected_by, u.full_name AS corrected_by_name,
              c.corrected_at::text
       FROM sales_department_attribution_corrections c
       LEFT JOIN users u ON u.id = c.corrected_by
       WHERE c.sale_item_id = $1
       ORDER BY c.corrected_at DESC`,
      [saleItemId]
    );
    return result.rows.map((r) => ({
      id: r.id,
      saleItemId: r.sale_item_id,
      oldSalesDepartmentId: r.old_sales_department_id,
      oldSalesDepartmentCode: r.old_sales_department_code,
      oldSalesDepartmentName: r.old_sales_department_name,
      oldAttributionSource: r.old_attribution_source,
      newSalesDepartmentId: r.new_sales_department_id,
      newSalesDepartmentCode: r.new_sales_department_code,
      newSalesDepartmentName: r.new_sales_department_name,
      newAttributionSource: r.new_attribution_source,
      reason: r.reason,
      correctedBy: r.corrected_by,
      correctedByName: r.corrected_by_name,
      correctedAt: r.corrected_at,
    }));
  },

  async correctSaleItemAttribution(
    pool: Pool,
    saleItemId: string,
    newDepartmentId: string,
    reason: string,
    userId: string,
    audit?: AuditContext
  ): Promise<void> {
    if (!reason?.trim()) throw new ValidationError('Correction reason is required');
    const dept = await salesDepartmentRepository.getById(pool, newDepartmentId);
    if (!dept) throw new NotFoundError('Sales Department');

    const item = await pool.query<{
      id: string;
      sales_department_id: string | null;
      sales_department_code: string | null;
      sales_department_name: string | null;
      sales_department_attribution_source: string | null;
    }>(
      `SELECT id, sales_department_id, sales_department_code, sales_department_name,
              sales_department_attribution_source
       FROM sale_items WHERE id = $1`,
      [saleItemId]
    );
    if (!item.rows[0]) throw new NotFoundError('Sale item');
    const old = item.rows[0];

    await pool.query(
      `INSERT INTO sales_department_attribution_corrections (
         sale_item_id,
         old_sales_department_id, old_sales_department_code, old_sales_department_name, old_attribution_source,
         new_sales_department_id, new_sales_department_code, new_sales_department_name, new_attribution_source,
         reason, corrected_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'EXPLICIT',$9,$10)`,
      [
        saleItemId,
        old.sales_department_id,
        old.sales_department_code,
        old.sales_department_name,
        old.sales_department_attribution_source,
        dept.id,
        dept.code,
        dept.name,
        reason.trim(),
        userId,
      ]
    );

    await pool.query(
      `UPDATE sale_items SET
         sales_department_id = $1,
         sales_department_code = $2,
         sales_department_name = $3,
         sales_department_attribution_source = 'EXPLICIT'
       WHERE id = $4`,
      [dept.id, dept.code, dept.name, saleItemId]
    );

    if (audit) {
      await logAction(
        pool,
        {
          entityType: 'SALE',
          entityId: saleItemId,
          action: 'UPDATE',
          actionDetails: `Sales Department attribution corrected: ${old.sales_department_code || 'UNASSIGNED'} → ${dept.code}. Reason: ${reason}`,
          severity: 'WARNING',
          category: 'FINANCIAL',
          tags: ['sales-department', 'correction'],
        },
        audit
      );
    }
  },
};
