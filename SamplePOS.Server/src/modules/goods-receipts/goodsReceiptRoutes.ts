import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { pool as globalPool } from '../../db/pool.js';
import { goodsReceiptService } from './goodsReceiptService.js';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { PURCHASING_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import { asyncHandler, ValidationError } from '../../middleware/errorHandler.js';
import { EnterpriseListQueryFields } from '../../../../shared/zod/enterpriseListQuery.js';
import logger from '../../utils/logger.js';
import { isZodError } from '../../utils/isZodError.js';

// Validation schemas
const GRItemSchema = z.object({
  poItemId: z.string().uuid().optional().nullable(),
  productId: z.string().uuid('Product ID must be a valid UUID'),
  productName: z.string().min(1, 'Product name is required'),
  orderedQuantity: z.number().nonnegative('Ordered quantity must be non-negative'),
  receivedQuantity: z.number().nonnegative('Received quantity must be non-negative'),
  unitCost: z.number().nonnegative('Unit cost must be non-negative'),
  uomId: z.string().uuid().optional().nullable(),
  batchNumber: z.string().optional().nullable(),
  isBonus: z.boolean().optional().default(false),
  bonusQuantity: z.number().nonnegative('Bonus quantity must be non-negative').optional(),
  expiryDate: z
    .string()
    .optional()
    .nullable(),
  targetStoreLocationId: z.string().uuid().optional().nullable(),
});

const CreateGRSchema = z
  .object({
    purchaseOrderId: z
      .string()
      .uuid('Purchase Order ID must be a valid UUID')
      .optional()
      .nullable(),
    supplierId: z.string().uuid('Supplier ID must be a valid UUID').optional().nullable(),
    receiptDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
    notes: z.string().optional().nullable(),
    receivedBy: z.string().uuid('Received By (user ID) must be a valid UUID'),
    source: z.enum(['PURCHASE_ORDER', 'MANUAL', 'OPENING_BALANCE']).optional(),
    items: z.array(GRItemSchema).min(1, 'Goods receipt must have at least one item'),
  })
  .refine(
    (data) => {
      // Must have purchaseOrderId for PO-based GR
      // For manual GR, must have supplierId (backend handles this)
      // At minimum, purchaseOrderId should be provided
      return !!data.purchaseOrderId || !!data.supplierId;
    },
    {
      message: 'Either purchaseOrderId or supplierId must be provided',
    }
  );

const ListGRsQuerySchema = z.object({
  page: z
    .string()
    .optional()
    .transform((val) => (val ? parseInt(val) : 1)),
  limit: z
    .string()
    .optional()
    .transform((val) => (val ? parseInt(val) : 50)),
  status: z.enum(['DRAFT', 'COMPLETED', 'CANCELLED']).optional(),
  purchaseOrderId: z.string().uuid().optional(),
  search: z.string().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  billingStatus: z.enum(['TO_INVOICE', 'INVOICED', 'REVERSED']).optional(),
  ...EnterpriseListQueryFields,
});

const UpdateGRItemSchema = z
  .object({
    receivedQuantity: z.number().nonnegative().optional(),
    unitCost: z.number().nonnegative().optional(),
    batchNumber: z.string().nullable().optional(),
    isBonus: z.boolean().optional(),
    bonusQuantity: z.number().nonnegative('Bonus quantity must be non-negative').optional(),
    uomId: z.string().uuid().nullable().optional(),
    expiryDate: z
      .string()
      .nullable()
      .optional(),
    targetStoreLocationId: z.string().uuid().nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update',
  });

const BatchUpdateGRItemsSchema = z.object({
  items: z.array(z.object({
    itemId: z.string().uuid(),
    receivedQuantity: z.number().nonnegative().optional(),
    unitCost: z.number().nonnegative().optional(),
    batchNumber: z.string().nullable().optional(),
    isBonus: z.boolean().optional(),
    bonusQuantity: z.number().nonnegative('Bonus quantity must be non-negative').optional(),
    uomId: z.string().uuid().nullable().optional(),
    expiryDate: z.string().nullable().optional(),
    targetStoreLocationId: z.string().uuid().nullable().optional(),
  })).min(1, 'At least one item must be provided'),
});

const UuidParamSchema = z.object({
  id: z.string().uuid(),
});

const AddGRItemSchema = z.object({
  productId: z.string().uuid('Product ID must be a valid UUID'),
  productName: z.string().min(1, 'Product name is required'),
  receivedQuantity: z.number().positive('Received quantity must be positive'),
  unitCost: z.number().nonnegative('Unit cost must be non-negative'),
  batchNumber: z.string().optional().nullable(),
  expiryDate: z.string().optional().nullable(),
  targetStoreLocationId: z.string().uuid().optional().nullable(),
});

const ReverseUninvoicedSchema = z.object({
  reason: z.string().min(1, 'Reason is required').max(500),
});

export const goodsReceiptController = {
  /**
   * Create goods receipt
   */
  async createGR(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    logger.debug('GR CREATE incoming request', {
      purchaseOrderId: req.body.purchaseOrderId,
      supplierId: req.body.supplierId,
      receivedBy: req.body.receivedBy,
      receiptDate: req.body.receiptDate,
      itemCount: req.body.items?.length ?? 0,
      firstItem: req.body.items?.[0] ?? null,
    });

    const validatedData = CreateGRSchema.parse(req.body);
    logger.debug('GR CREATE validation passed');

    const result = await goodsReceiptService.createGR(pool, validatedData);

    // Log audit trail
    try {
      const auditContext = req.auditContext || {
        userId: req.user?.id || '00000000-0000-0000-0000-000000000000',
        userName: req.user?.fullName,
        userRole: req.user?.role,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      };

      if (!result.reusedExistingDraft) {
        const { logGoodsReceiptCreated } = await import('../audit/auditService.js');
        await logGoodsReceiptCreated(
          pool,
          result.gr.id,
          result.gr.grNumber,
          {
            itemCount: result.items?.length || 0,
            totalAmount: 0, // totalAmount is not on GR header — computed from items if needed
            supplierId: result.gr.supplierId,
            purchaseOrderId: result.gr.purchaseOrderId,
            source: result.manualPO ? 'MANUAL' : 'PURCHASE_ORDER',
          },
          auditContext
        );
      }

      const responseMessage = result.reusedExistingDraft
        ? `Opened existing draft ${result.gr.grNumber} — this purchase order already has a draft goods receipt.`
        : result.manualPO
          ? `Manual goods receipt created successfully. Auto-generated PO ${result.manualPO.poNumber} for tracking.`
          : `Goods receipt ${result.gr.grNumber} created successfully`;

      res.status(result.reusedExistingDraft ? 200 : 201).json({
        success: true,
        data: result,
        message: responseMessage,
      });
    } catch (error: unknown) {
      if (isZodError(error)) {
        logger.warn('GR CREATE validation failed', {
          errorCount: error.errors.length,
          errors: error.errors.map((err) => ({
            path: err.path.join(' → ') || 'root',
            code: err.code,
            message: err.message,
          })),
        });

        res.status(400).json({
          success: false,
          error: 'Validation failed',
          details: error.errors,
        });
        return;
      }

      console.error('❌ [GR CREATE] Unexpected Error:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create goods receipt',
      });
    }
  },

  /**
   * Get GR by ID
   */
  async getGRById(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id } = UuidParamSchema.parse(req.params);
    const result = await goodsReceiptService.getGRById(pool, id);

    res.json({
      success: true,
      data: result,
    });
  },

  /**
   * List goods receipts
   */
  async listGRs(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const query = ListGRsQuerySchema.parse(req.query);
    const result = await goodsReceiptService.listGRs(pool, query.page, query.limit, {
      status: query.status,
      purchaseOrderId: query.purchaseOrderId,
      search: query.search,
      startDate: query.startDate,
      endDate: query.endDate,
      billingStatus: query.billingStatus,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
    });

    res.json({
      success: true,
      data: result.grs,
      pagination: {
        page: query.page,
        limit: query.limit,
        total: result.total,
        totalPages: Math.ceil(result.total / query.limit),
      },
    });
  },

  /**
   * Finalize goods receipt
   */
  async finalizeGR(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id } = UuidParamSchema.parse(req.params);
    const result = await goodsReceiptService.finalizeGR(pool, id);

    // Log audit trail for finalization
    try {
      const auditContext = req.auditContext || {
        userId: req.user?.id || '00000000-0000-0000-0000-000000000000',
        userName: req.user?.fullName,
        userRole: req.user?.role,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      };

      const { logGoodsReceiptFinalized } = await import('../audit/auditService.js');
      await logGoodsReceiptFinalized(
        pool,
        result.gr.id,
        result.gr.grNumber,
        {
          itemCount: result.items?.length || 0,
          totalAmount: 0, // totalAmount is not on GR header — computed from items if needed
          batchesCreated: result.items?.length || 0, // Each item creates a batch
          hasAlerts: result.hasAlerts,
        },
        auditContext
      );

      // Build response with cost price change alerts
      const response: Record<string, unknown> = {
        success: true,
        data: result,
        message: `Goods receipt ${result.gr.grNumber} completed successfully`,
        warnings: result.warnings,
      };

      // Add alerts if cost prices changed
      if (result.hasAlerts && result.costPriceChangeAlerts) {
        response.alerts = result.costPriceChangeAlerts.map((alert) => ({
          type: 'COST_PRICE_CHANGE',
          severity: Math.abs(alert.changePercentage) > 10 ? 'HIGH' : 'MEDIUM',
          productId: alert.productId,
          productName: alert.productName,
          message: `Cost price changed from ${alert.previousCost.toFixed(2)} to ${alert.newCost.toFixed(2)} (${alert.changePercentage > 0 ? '+' : ''}${alert.changePercentage.toFixed(2)}%)`,
          details: {
            previousCost: alert.previousCost,
            newCost: alert.newCost,
            changeAmount: alert.changeAmount,
            changePercentage: alert.changePercentage,
            batchNumber: alert.batchNumber,
          },
        }));

        response.alertSummary = result.alertSummary;
      }

      res.json(response);
    } catch (error: unknown) {
      console.error('Error finalizing goods receipt:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to complete goods receipt',
      });
    }
  },

  /**
   * Cancel a DRAFT goods receipt (no inventory/GL impact)
   */
  async cancelGR(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id } = UuidParamSchema.parse(req.params);
    const gr = await goodsReceiptService.cancelGR(pool, id);

    res.json({
      success: true,
      data: gr,
      message: 'Goods receipt cancelled',
    });
  },

  /**
   * Hydrate GR items from its Purchase Order (DRAFT only)
   */
  async hydrateFromPO(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id } = UuidParamSchema.parse(req.params);
    const result = await goodsReceiptService.hydrateFromPO(pool, id);

    const added = 'addedCount' in result ? result.addedCount : 0;
    res.json({
      success: true,
      data: result,
      message:
        added > 0
          ? `Added ${added} line(s) from purchase order`
          : 'Goods receipt already includes all purchase order lines',
    });
  },

  /**
   * Update a GR item (DRAFT only)
   */
  async updateGRItem(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id: grId, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(req.params);
    const payload = UpdateGRItemSchema.parse(req.body);
    const updated = await goodsReceiptService.updateGRItem(pool, grId, itemId, {
      receivedQuantity: payload.receivedQuantity,
      unitCost: payload.unitCost,
      batchNumber: payload.batchNumber ?? undefined,
      isBonus: payload.isBonus,
      bonusQuantity: payload.bonusQuantity,
      uomId: payload.uomId ?? undefined,
      expiryDate: payload.expiryDate ?? undefined,
      targetStoreLocationId: payload.targetStoreLocationId ?? undefined,
    });

    res.json({ success: true, data: updated, message: 'Goods receipt item updated' });
  },

  /**
   * Batch update multiple GR items in a single transaction (DRAFT only)
   */
  async batchUpdateGRItems(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id: grId } = UuidParamSchema.parse(req.params);
    const { items } = BatchUpdateGRItemsSchema.parse(req.body);
    const results = await goodsReceiptService.batchUpdateGRItems(pool, grId, items);
    res.json({ success: true, data: results, message: `${results.length} item(s) updated` });
  },

  /**
   * Add item to a DRAFT goods receipt
   */
  async addGRItem(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id: grId } = UuidParamSchema.parse(req.params);
    const payload = AddGRItemSchema.parse(req.body);
    const item = await goodsReceiptService.addGRItem(pool, grId, payload);

    res.status(201).json({
      success: true,
      data: item,
      message: 'Item added to goods receipt',
    });
  },

  /**
   * Remove item from a DRAFT goods receipt
   */
  async removeGRItem(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id: grId, itemId } = z.object({ id: z.string().uuid(), itemId: z.string().uuid() }).parse(req.params);
    await goodsReceiptService.removeGRItem(pool, grId, itemId);

    res.json({
      success: true,
      message: 'Item removed from goods receipt',
    });
  },

  async getReverseUninvoicedEligibility(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id } = UuidParamSchema.parse(req.params);
    const eligibility = await goodsReceiptService.getReverseUninvoicedEligibility(pool, id);
    res.json({ success: true, data: eligibility });
  },

  async reverseUninvoicedReceipt(req: Request, res: Response): Promise<void> {
    const pool = req.tenantPool || globalPool;
    const { id } = UuidParamSchema.parse(req.params);
    const { reason } = ReverseUninvoicedSchema.parse(req.body);
    const userId = req.user?.id;
    if (!userId) throw new ValidationError('Authentication required');

    const result = await goodsReceiptService.reverseUninvoicedReceipt(pool, id, {
      reason,
      userId,
    });

    res.json({
      success: true,
      data: result,
      message: `Receipt reversed via ${result.returnGrn.returnGrnNumber}`,
    });
  },
};

// Routes
export const goodsReceiptRoutes = Router();

// View routes - all authenticated users
goodsReceiptRoutes.get('/', authenticate, requireAnyPermission([...PURCHASING_READ_PERMISSIONS]), asyncHandler(goodsReceiptController.listGRs));
goodsReceiptRoutes.get('/:id', authenticate, requireAnyPermission([...PURCHASING_READ_PERMISSIONS]), asyncHandler(goodsReceiptController.getGRById));

// Create/finalize routes - requires purchasing permissions
goodsReceiptRoutes.post(
  '/',
  authenticate,
  requirePermission('purchasing.create'),
  asyncHandler(goodsReceiptController.createGR)
);
goodsReceiptRoutes.post(
  '/:id/finalize',
  authenticate,
  requirePermission('purchasing.post'),
  asyncHandler(goodsReceiptController.finalizeGR)
);
goodsReceiptRoutes.put(
  '/:id/items/:itemId',
  authenticate,
  requirePermission('purchasing.update'),
  asyncHandler(goodsReceiptController.updateGRItem)
);
goodsReceiptRoutes.put(
  '/:id/items',
  authenticate,
  requirePermission('purchasing.update'),
  asyncHandler(goodsReceiptController.batchUpdateGRItems)
);
goodsReceiptRoutes.post(
  '/:id/hydrate-from-po',
  authenticate,
  requirePermission('purchasing.create'),
  asyncHandler(goodsReceiptController.hydrateFromPO)
);
goodsReceiptRoutes.post(
  '/:id/cancel',
  authenticate,
  requirePermission('purchasing.update'),
  asyncHandler(goodsReceiptController.cancelGR)
);
goodsReceiptRoutes.get(
  '/:id/reverse-uninvoiced/eligibility',
  authenticate,
  requireAnyPermission([...PURCHASING_READ_PERMISSIONS]),
  asyncHandler(goodsReceiptController.getReverseUninvoicedEligibility)
);
goodsReceiptRoutes.post(
  '/:id/reverse-uninvoiced',
  authenticate,
  requirePermission('purchasing.post'),
  asyncHandler(goodsReceiptController.reverseUninvoicedReceipt)
);
goodsReceiptRoutes.post(
  '/:id/items',
  authenticate,
  requirePermission('purchasing.update'),
  asyncHandler(goodsReceiptController.addGRItem)
);
goodsReceiptRoutes.delete(
  '/:id/items/:itemId',
  authenticate,
  requirePermission('purchasing.update'),
  asyncHandler(goodsReceiptController.removeGRItem)
);
