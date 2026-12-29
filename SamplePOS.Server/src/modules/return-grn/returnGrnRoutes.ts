/**
 * Return GRN Routes
 * 
 * API routes for Return Goods Receipt Notes.
 * Base path: /api/return-grn
 */

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { PURCHASING_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import { returnGrnController } from './returnGrnController.js';

export const returnGrnRoutes = Router();

// List return GRNs
returnGrnRoutes.get(
    '/',
    authenticate,
    requireAnyPermission([...PURCHASING_READ_PERMISSIONS]),
    returnGrnController.list,
);

// Get returnable items for a GRN (must come before /:id)
returnGrnRoutes.get(
    '/grn/:id/returnable',
    authenticate,
    requireAnyPermission([...PURCHASING_READ_PERMISSIONS]),
    returnGrnController.getReturnableItems,
);

// Get return GRNs linked to a specific GRN (must come before /:id)
returnGrnRoutes.get(
    '/grn/:id',
    authenticate,
    requireAnyPermission([...PURCHASING_READ_PERMISSIONS]),
    returnGrnController.getByGrnId,
);

// Get a single return GRN
returnGrnRoutes.get(
    '/:id',
    authenticate,
    requireAnyPermission([...PURCHASING_READ_PERMISSIONS]),
    returnGrnController.getById,
);

// Create a return GRN (DRAFT)
returnGrnRoutes.post(
    '/',
    authenticate,
    requirePermission('inventory.create'),
    returnGrnController.create,
);

// Post a return GRN (DRAFT → POSTED)
returnGrnRoutes.post(
    '/:id/post',
    authenticate,
    requirePermission('inventory.create'),
    returnGrnController.post,
);

// Create a Supplier Credit Note from a POSTED Return GRN
// This is the ONLY way a Return GRN reduces AP.
returnGrnRoutes.post(
    '/:id/credit-note',
    authenticate,
    requirePermission('suppliers.create'),
    returnGrnController.createCreditNote,
);
