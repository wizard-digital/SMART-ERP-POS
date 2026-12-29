/**
 * Store Issue to Expense routes — shared by inventory and kitchen mounts.
 *
 * Mounts:
 *   /api/store-issues          requireFeature('inventory')  — inventory-only tenants
 *   /api/kitchen-production/issues  requireFeature('pos')   — restaurant legacy path
 *
 * Same storeIssueService (5150) — no parallel stock mover.
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { getAuthorizationService, requireAnyPermission } from '../../rbac/middleware.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { INTERNAL_SUPPLY_ISSUE_PERMISSIONS } from '@shared/domain/internalSupplyWorkbenchSsot.js';
import { storeIssueService } from './storeIssueService.js';
import { kitchenDb } from './kitchenDb.js';
import {
  isInternalIssueEngineFlagOn,
  isStoreIssueTenantAccessEnabled,
} from './internalIssueSettings.js';
import { isRestaurantModeEnabled } from '../restaurant/restaurantSettings.js';
import {
  STORE_ISSUE_REVERSE_REASON_MAX,
  STORE_ISSUE_REVERSE_REASON_MIN,
} from '../../../../shared/store-issue/index.js';

const router = Router();
router.use(authenticate);

const ISSUE_READ = INTERNAL_SUPPLY_ISSUE_PERMISSIONS;
const ISSUE_CREATE = ['kitchen.production.create', 'inventory.adjust'] as const;
const ISSUE_POST = ['kitchen.production.post', 'inventory.adjust'] as const;
const ISSUE_REVERSE = ['kitchen.production.reverse'] as const;

const IssueLineSchema = z.object({
  productId: z.string().uuid(),
  requestedQtyBase: z.number().positive(),
  issuedQtyBase: z.number().nonnegative(),
  sortOrder: z.number().int().optional(),
  notes: z.string().max(500).nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  uomName: z.string().max(64).nullable().optional(),
  conversionFactor: z.number().positive().max(1_000_000).optional(),
});

const IssueDraftSchema = z.object({
  issueDate: z.string().optional(),
  storeLocationId: z.string().uuid().nullable().optional(),
  issuedTo: z.enum(['KITCHEN', 'BAR', 'HOUSEKEEPING', 'OTHER']).optional(),
  requestedByName: z.string().max(120).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  lines: z.array(IssueLineSchema).min(1),
});

router.get(
  '/enabled',
  asyncHandler(async (req: Request, res: Response) => {
    const conn = kitchenDb(req);
    const restaurantOn = await isRestaurantModeEnabled(conn);
    const internalIssueOn = await isInternalIssueEngineFlagOn(conn);
    const enabled = await storeIssueService.isEnabled(conn);
    res.json({
      success: true,
      data: {
        enabled,
        restaurantOn,
        internalIssueOn,
        access: await isStoreIssueTenantAccessEnabled(conn),
      },
    });
  }),
);

router.get(
  '/stock-products',
  requireAnyPermission([...ISSUE_READ]),
  asyncHandler(async (req: Request, res: Response) => {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const data = await storeIssueService.listStockProducts(kitchenDb(req), { search, limit });
    res.json({ success: true, data });
  }),
);

router.get(
  '/availability',
  requireAnyPermission([...ISSUE_READ]),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = z.string().uuid().parse(req.query.productId);
    const storeLocationId = req.query.storeLocationId
      ? z.string().uuid().parse(req.query.storeLocationId)
      : null;
    const data = await storeIssueService.previewAvailability(
      kitchenDb(req),
      productId,
      storeLocationId,
    );
    res.json({ success: true, data });
  }),
);

router.get(
  '/',
  requireAnyPermission([...ISSUE_READ]),
  asyncHandler(async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const data = await storeIssueService.list(kitchenDb(req), { status, limit });
    res.json({ success: true, data });
  }),
);

router.post(
  '/',
  requireAnyPermission([...ISSUE_CREATE]),
  asyncHandler(async (req: Request, res: Response) => {
    const body = IssueDraftSchema.parse(req.body);
    const data = await storeIssueService.createDraft(kitchenDb(req), body, req.user!.id);
    res.status(201).json({ success: true, data });
  }),
);

router.post(
  '/post-now',
  requireAnyPermission([...ISSUE_POST]),
  asyncHandler(async (req: Request, res: Response) => {
    const body = IssueDraftSchema.parse(req.body);
    const data = await storeIssueService.postNow(kitchenDb(req), body, req.user!.id);
    res.status(201).json({ success: true, data });
  }),
);

router.get(
  '/:id',
  requireAnyPermission([...ISSUE_READ]),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await storeIssueService.getById(kitchenDb(req), req.params.id);
    res.json({ success: true, data });
  }),
);

router.patch(
  '/:id',
  requireAnyPermission([...ISSUE_CREATE]),
  asyncHandler(async (req: Request, res: Response) => {
    const body = IssueDraftSchema.partial()
      .extend({
        lines: z.array(IssueLineSchema).min(1).optional(),
      })
      .parse(req.body);
    const data = await storeIssueService.updateDraft(kitchenDb(req), req.params.id, body);
    res.json({ success: true, data });
  }),
);

router.post(
  '/:id/post',
  requireAnyPermission([...ISSUE_POST]),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await storeIssueService.post(kitchenDb(req), req.params.id, req.user!.id);
    res.json({ success: true, data });
  }),
);

router.post(
  '/:id/cancel',
  requireAnyPermission([...ISSUE_CREATE]),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await storeIssueService.cancelDraft(kitchenDb(req), req.params.id);
    res.json({ success: true, data });
  }),
);

const ReverseIssueSchema = z.object({
  reason: z.string().trim().min(STORE_ISSUE_REVERSE_REASON_MIN).max(STORE_ISSUE_REVERSE_REASON_MAX),
});

router.post(
  '/:id/reverse',
  requireAnyPermission([...ISSUE_REVERSE]),
  asyncHandler(async (req: Request, res: Response) => {
    const { reason } = ReverseIssueSchema.parse(req.body ?? {});
    const authz = getAuthorizationService(req);
    const subject = authz.subjectFromUser(req.user);
    const canOverrideFourEyes = subject
      ? await authz.hasPermission(subject, 'inventory.approve')
      : false;
    const data = await storeIssueService.reverse(kitchenDb(req), req.params.id, req.user!.id, {
      reason,
      canOverrideFourEyes,
    });
    res.json({ success: true, data });
  }),
);

export const storeIssueRoutes = router;
