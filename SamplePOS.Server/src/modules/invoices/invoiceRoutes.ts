import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { CUSTOMER_INVOICE_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import { invoiceController } from './invoiceController.js';

export const invoiceRoutes = Router();

const requireInvoiceRead = requireAnyPermission([...CUSTOMER_INVOICE_READ_PERMISSIONS]);

// List / Get
invoiceRoutes.get('/', authenticate, requireInvoiceRead, invoiceController.listInvoices);
invoiceRoutes.get('/:id', authenticate, requireInvoiceRead, invoiceController.getInvoice);
invoiceRoutes.get('/:id/export.pdf', authenticate, requireInvoiceRead, (req, res) =>
  res.redirect(307, `/api/documents/INVOICE/${req.params.id}`)
);

// Create invoice - requires accounting.create permission
invoiceRoutes.post('/', authenticate, requirePermission('accounting.create'), invoiceController.createInvoice);

// Payments - record & list - requires sales.create permission
// Standard methods (CASH/CARD/MOBILE/BANK) route through AR SSOT via invoiceService.addPayment.
invoiceRoutes.post(
  '/:id/payments',
  authenticate,
  requirePermission('sales.create'),
  invoiceController.addPayment
);
invoiceRoutes.get('/:id/payments', authenticate, requireInvoiceRead, invoiceController.listPayments);
