// Product History Controller - HTTP handling and validation
// Query `type` SSOT: shared/zod/product-history ProductHistoryTypeEnum

import type { Request, Response } from 'express';
import { z } from 'zod';
import { ProductHistoryTypeEnum } from '../../../../shared/zod/product-history.js';
import { productHistoryService } from './productHistoryService.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { pool as globalPool } from '../../db/pool.js';
import { shouldRestrictSalesToOwnUser } from '@shared/authorization/salesPolicy.js';

/** HTTP query parser — type enum must stay aligned with ProductHistoryTypeEnum. */
export const ProductHistoryHttpQuerySchema = z
  .object({
    page: z
      .string()
      .optional()
      .transform((v) => (v ? parseInt(v, 10) : 1)),
    limit: z
      .string()
      .optional()
      .transform((v) => (v ? Math.min(parseInt(v, 10), 200) : 100)),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    type: ProductHistoryTypeEnum.optional(),
  })
  .strict();

export const getProductHistory = asyncHandler(async (req: Request, res: Response) => {
  const pool = req.tenantPool || globalPool;
  const { id } = req.params;
  const q = ProductHistoryHttpQuerySchema.parse(req.query);

  const permissions = req.authContext?.permissions;
  const ownSalesOnlyUserId =
    permissions && shouldRestrictSalesToOwnUser(permissions) && req.user?.id
      ? req.user.id
      : undefined;

  const result = await productHistoryService.getProductHistory(
    id,
    {
      page: q.page,
      limit: q.limit,
      startDate: q.startDate,
      endDate: q.endDate,
      type: q.type,
      ownSalesOnlyUserId,
    },
    pool
  );

  res.json({
    success: true,
    data: result.items,
    summary: result.summary,
    pagination: result.pagination,
  });
});
