// Customers Routes

import { Router } from 'express';
import * as customerController from './customerController.js';
import * as groupController from './customerGroupController.js';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import {
  CUSTOMER_DETAIL_PERMISSIONS,
  CUSTOMER_LOOKUP_PERMISSIONS,
} from '@shared/authorization/accessGroups.js';

const router = Router();

// All customer routes require authentication
router.use(authenticate);

const requireCustomerLookup = requireAnyPermission([...CUSTOMER_LOOKUP_PERMISSIONS]);
const requireCustomerDetail = requireAnyPermission([...CUSTOMER_DETAIL_PERMISSIONS]);
const requireCustomerExport = requireAnyPermission(['customers.export', 'accounting.export']);

// ── Customer Group routes (before /:id to avoid conflicts) ──
router.get('/groups', requireCustomerLookup, groupController.listGroups);
router.post('/groups', requirePermission('customers.create'), groupController.createGroup);
router.get('/groups/:id', requireCustomerLookup, groupController.getGroup);
router.put('/groups/:id', requirePermission('customers.update'), groupController.updateGroup);
router.delete('/groups/:id', requirePermission('customers.delete'), groupController.deleteGroup);
router.get('/groups/:id/customers', requireCustomerLookup, groupController.getGroupCustomers);
router.post('/groups/:id/assign', requirePermission('customers.update'), groupController.assignCustomer);
router.post('/groups/:id/unassign', requirePermission('customers.update'), groupController.unassignCustomer);
router.post('/groups/:id/bulk-assign', requirePermission('customers.update'), groupController.bulkAssignCustomers);
router.post(
  '/groups/:id/apply-default-price-group',
  requirePermission('customers.update'),
  groupController.applyDefaultPriceGroup,
);

// ── Customer routes ──
router.get(
  '/opening-balance/history',
  requirePermission('accounting.opening_balance'),
  customerController.getCustomerOpeningBalanceHistory,
);
router.get(
  '/opening-balance/summary',
  requirePermission('accounting.opening_balance'),
  customerController.getCustomerCutoverSummary,
);
router.post(
  '/opening-balance',
  requirePermission('accounting.opening_balance'),
  customerController.importCustomerOpeningBalance
);
router.post(
  '/opening-balance/replace',
  requirePermission('accounting.opening_balance'),
  customerController.replaceCustomerOpeningBalance
);
router.post(
  '/opening-balance/increase',
  requirePermission('accounting.opening_balance'),
  customerController.increaseCustomerOpeningBalance
);
router.post(
  '/opening-balance/cancel',
  requirePermission('accounting.opening_balance'),
  customerController.cancelCustomerOpeningBalance
);
router.get('/', requireCustomerLookup, customerController.getCustomers);
router.get('/center-stats', requireCustomerDetail, customerController.getCustomerCenterStats);
router.get('/search', requireCustomerLookup, customerController.searchCustomers);
router.get('/by-number/:customerNumber', requireCustomerLookup, customerController.getCustomerByNumber);
router.get('/:id', requireCustomerLookup, customerController.getCustomer);

// Customer transaction endpoints
router.get('/:id/sales', requireCustomerDetail, customerController.getCustomerSales);
router.get('/:id/transactions', requireCustomerDetail, customerController.getCustomerTransactions);
router.get('/:id/summary', requireCustomerDetail, customerController.getCustomerSummary);
router.get('/:id/smart-statement', requireCustomerDetail, customerController.getSmartCustomerStatement);
router.get('/:id/statement', requireCustomerDetail, customerController.getCustomerStatement);
router.get('/:id/statement/export.csv', requireCustomerExport, customerController.exportCustomerStatementCsv);
// PDF export — redirect to centralized DocumentRenderer
router.get('/:id/statement/export.pdf', requireCustomerExport, (req, res) => {
  const qs = new URLSearchParams();
  const start = (req.query.start as string | undefined) ?? (req.query.startDate as string | undefined);
  const end = (req.query.end as string | undefined) ?? (req.query.endDate as string | undefined);
  if (start) qs.set('startDate', start.slice(0, 10));
  if (end) qs.set('endDate', end.slice(0, 10));
  const query = qs.toString();
  res.redirect(307, `/api/documents/CUSTOMER_STATEMENT/${req.params.id}${query ? `?${query}` : ''}`);
});

// Create/Update/Delete - requires customer permissions
router.post('/', authenticate, requirePermission('customers.create'), customerController.createCustomer);
router.put('/:id', authenticate, requirePermission('customers.update'), customerController.updateCustomer);
router.patch(
  '/:id/active',
  authenticate,
  requirePermission('customers.update'),
  customerController.toggleCustomerActive
);
router.delete(
  '/:id',
  authenticate,
  requirePermission('customers.delete'),
  customerController.deleteCustomer
);

export const customerRoutes = router;
