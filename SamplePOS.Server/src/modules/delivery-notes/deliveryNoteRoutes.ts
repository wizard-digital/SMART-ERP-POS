// Delivery Note Routes
// API endpoints for wholesale delivery notes

import { Router } from 'express';
import { deliveryNoteController } from './deliveryNoteController.js';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { DELIVERY_NOTE_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import { pool as globalPool } from '../../db/pool.js';

const router = Router();

// Attach pool
router.use((req, _res, next) => {
  req.pool = req.tenantPool || globalPool;
  next();
});

// All routes require authentication
router.use(authenticate);
const requireDeliveryNoteRead = requireAnyPermission([...DELIVERY_NOTE_READ_PERMISSIONS]);

// Fulfillment status (specific path — must come before /:id)
router.get('/quotation/:id/fulfillment', requireDeliveryNoteRead, deliveryNoteController.fulfillment);

// DN by number (specific path — must come before /:id)
router.get('/number/:dnNumber', requireDeliveryNoteRead, deliveryNoteController.getByNumber);

// CRUD
router.post('/', requirePermission('sales.create'), deliveryNoteController.create);
router.get('/', requireDeliveryNoteRead, deliveryNoteController.list);
router.get('/:id', requireDeliveryNoteRead, deliveryNoteController.getById);
router.delete('/:id', requirePermission('delivery.delete'), deliveryNoteController.remove);

// Posting (stock movement) — SAP: Post Goods Issue (PGI)
router.post('/:id/post', requirePermission('sales.create'), deliveryNoteController.post);

// Pick confirmation — SAP: Pick Confirm
router.post('/:id/pick', requirePermission('sales.create'), deliveryNoteController.pick);

// Pick list data (FEFO-suggested batches for warehouse)
router.get('/:id/pick-list', requireDeliveryNoteRead, deliveryNoteController.pickList);

// Invoice from DN (wholesale invoicing)
router.post('/:id/invoice', requirePermission('sales.create'), deliveryNoteController.createInvoice);

// PDF export — use the centralized DocumentRenderer:
//   GET /api/documents/DELIVERY_NOTE/:id

export default router;
