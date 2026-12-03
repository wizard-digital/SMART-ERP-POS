/**
 * Requisition engine API — flag + status only (SSOT).
 *
 * Integrity: documents ARE store_transfers (REQUEST mode). All create / approve /
 * dispatch / receive / cancel writes go through /api/inventory/store-transfers
 * (Internal Supply desk). This mount must not grow a second write surface.
 */

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { pool as globalPool } from '../../db/pool.js';
import {
  isRequisitionEngineFlagOn,
} from './requisitionSettings.js';
import { isMultistoreEnabled } from '../inventory/warehouse/multistoreSettings.js';
import { REQUISITION_FULFILLMENT_ENGINE } from '../../../../shared/requisition/index.js';
import type { Request } from 'express';

export const requisitionRoutes = Router();
requisitionRoutes.use(authenticate);

function poolOf(req: Request) {
  return req.tenantPool || globalPool;
}

requisitionRoutes.get(
  '/enabled',
  asyncHandler(async (req, res) => {
    const conn = poolOf(req);
    const flagOn = await isRequisitionEngineFlagOn(conn);
    const multistoreOn = await isMultistoreEnabled(conn);
    const enabled = flagOn && multistoreOn;
    res.json({
      success: true,
      data: {
        enabled,
        flagOn,
        multistoreOn,
        fulfillment: REQUISITION_FULFILLMENT_ENGINE,
        writeSurface: 'inventory/store-transfers',
      },
    });
  }),
);

requisitionRoutes.get(
  '/status',
  asyncHandler(async (_req, res) => {
    res.json({
      success: true,
      data: {
        engine: 'requisition',
        phase: 'H',
        fulfillmentEngine: REQUISITION_FULFILLMENT_ENGINE,
        writeSurface: 'inventory/store-transfers',
        message:
          'Requisitions are REQUEST-mode store transfers (Internal Supply desk). Writes use store-transfers only; this API is flag/status SSOT.',
      },
    });
  }),
);

