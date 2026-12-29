// Invoice Settings Routes

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { INVOICE_SETTINGS_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import * as invoiceSettingsController from './invoiceSettingsController.js';

export const invoiceSettingsRoutes = Router();

// Get invoice settings - needed to print receipts and invoices
invoiceSettingsRoutes.get('/', authenticate, requireAnyPermission([...INVOICE_SETTINGS_READ_PERMISSIONS]), invoiceSettingsController.getInvoiceSettings);

// Update invoice settings - ADMIN only
invoiceSettingsRoutes.put(
  '/',
  authenticate,
  requirePermission('admin.update'),
  invoiceSettingsController.updateInvoiceSettings
);
