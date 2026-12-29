/**
 * Sales Departments API — universal tenant-owned revenue centers.
 */

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requireAnyPermission, requirePermission } from '../../rbac/middleware.js';
import {
  SALES_DEPARTMENT_ATTRIBUTION_PERMISSIONS,
  SALES_DEPARTMENT_LOOKUP_PERMISSIONS,
  SALES_DEPARTMENT_READ_PERMISSIONS,
} from '@shared/authorization/accessGroups.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { salesDepartmentService } from './salesDepartmentService.js';
import type { AuditContext } from '../../../../shared/types/audit.js';

const router = Router();

function auditFromReq(req: {
  user?: { id?: string; fullName?: string; email?: string; role?: string };
  sessionID?: string;
  ip?: string;
  headers?: Record<string, unknown>;
}): AuditContext {
  return {
    userId: req.user?.id || 'unknown',
    userName: req.user?.fullName || req.user?.email || 'unknown',
    userRole: req.user?.role || 'unknown',
    sessionId: req.sessionID,
    ipAddress: req.ip,
    userAgent: String(req.headers?.['user-agent'] || ''),
  };
}

router.get(
  '/',
  authenticate,
  requireAnyPermission([...SALES_DEPARTMENT_LOOKUP_PERMISSIONS]),
  asyncHandler(async (req, res) => {
    const includeArchived = req.query.includeArchived === 'true';
    const activeOnly = req.query.activeOnly === 'true';
    const data = await salesDepartmentService.list(req.tenantPool!, {
      includeArchived,
      activeOnly,
    });
    res.json({ success: true, data });
  })
);

router.get(
  '/hierarchy',
  authenticate,
  requireAnyPermission([...SALES_DEPARTMENT_READ_PERMISSIONS]),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.getHierarchy(req.tenantPool!);
    res.json({ success: true, data });
  })
);

/** Lean read model for stamping offline POS and restaurant sales. */
router.get(
  '/offline-snapshot',
  authenticate,
  requireAnyPermission([...SALES_DEPARTMENT_ATTRIBUTION_PERMISSIONS]),
  asyncHandler(async (req, res) => {
    const pool = req.tenantPool!;
    const [departments, policy] = await Promise.all([
      salesDepartmentService.list(pool, { includeArchived: false, activeOnly: false }),
      salesDepartmentService.getPolicy(pool),
    ]);
    res.json({
      success: true,
      data: {
        departments: departments.map((d) => ({
          id: d.id,
          code: d.code,
          name: d.name,
          isActive: d.isActive,
          archivedAt: d.archivedAt,
        })),
        policy: {
          stationMappingEnabled: policy.stationMappingEnabled,
          mandatoryAttribution: policy.mandatoryAttribution,
          fallbackDepartmentId: policy.fallbackDepartmentId,
        },
      },
    });
  })
);

router.get(
  '/policy',
  authenticate,
  requireAnyPermission([...SALES_DEPARTMENT_READ_PERMISSIONS]),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.getPolicy(req.tenantPool!);
    res.json({ success: true, data });
  })
);

router.put(
  '/policy',
  authenticate,
  requirePermission('sales_departments.manage'),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.updatePolicy(
      req.tenantPool!,
      {
        reportingEnabled: req.body.reportingEnabled,
        stationMappingEnabled: req.body.stationMappingEnabled,
        mandatoryAttribution: req.body.mandatoryAttribution,
        fallbackDepartmentId: req.body.fallbackDepartmentId,
      },
      auditFromReq(req)
    );
    res.json({ success: true, data });
  })
);

router.get(
  '/corrections',
  authenticate,
  requirePermission('sales_departments.correct'),
  asyncHandler(async (req, res) => {
    const saleItemId = String(req.query.saleItemId || '');
    if (!saleItemId) {
      res.status(400).json({ success: false, error: 'saleItemId is required' });
      return;
    }
    const data = await salesDepartmentService.listCorrectionsForSaleItem(
      req.tenantPool!,
      saleItemId
    );
    res.json({ success: true, data });
  })
);

router.post(
  '/corrections',
  authenticate,
  requirePermission('sales_departments.correct'),
  asyncHandler(async (req, res) => {
    await salesDepartmentService.correctSaleItemAttribution(
      req.tenantPool!,
      req.body.saleItemId,
      req.body.newDepartmentId,
      req.body.reason,
      req.user!.id,
      auditFromReq(req)
    );
    res.status(201).json({ success: true });
  })
);

router.get(
  '/:id',
  authenticate,
  requireAnyPermission([...SALES_DEPARTMENT_READ_PERMISSIONS]),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.getById(req.tenantPool!, req.params.id);
    res.json({ success: true, data });
  })
);

router.post(
  '/',
  authenticate,
  requirePermission('sales_departments.manage'),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.create(
      req.tenantPool!,
      {
        code: req.body.code,
        name: req.body.name,
        description: req.body.description,
        parentId: req.body.parentId,
        managerUserId: req.body.managerUserId,
        effectiveFrom: req.body.effectiveFrom,
        effectiveTo: req.body.effectiveTo,
        defaultCashRegisterId: req.body.defaultCashRegisterId,
      },
      auditFromReq(req)
    );
    res.status(201).json({ success: true, data });
  })
);

router.put(
  '/:id',
  authenticate,
  requirePermission('sales_departments.manage'),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.update(
      req.tenantPool!,
      req.params.id,
      {
        name: req.body.name,
        description: req.body.description,
        parentId: req.body.parentId,
        managerUserId: req.body.managerUserId,
        isActive: req.body.isActive,
        effectiveFrom: req.body.effectiveFrom,
        effectiveTo: req.body.effectiveTo,
        defaultCashRegisterId: req.body.defaultCashRegisterId,
      },
      auditFromReq(req)
    );
    res.json({ success: true, data });
  })
);

router.post(
  '/:id/archive',
  authenticate,
  requirePermission('sales_departments.manage'),
  asyncHandler(async (req, res) => {
    const data = await salesDepartmentService.archive(
      req.tenantPool!,
      req.params.id,
      auditFromReq(req)
    );
    res.json({ success: true, data });
  })
);

router.delete(
  '/:id',
  authenticate,
  requirePermission('sales_departments.manage'),
  asyncHandler(async (req, res) => {
    await salesDepartmentService.deleteIfUnused(
      req.tenantPool!,
      req.params.id,
      auditFromReq(req)
    );
    res.json({ success: true });
  })
);

export { router as salesDepartmentRoutes };
