import express from 'express';
import { systemSettingsController } from './systemSettingsController.js';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { INVENTORY_POLICY_READ_PERMISSIONS, INVOICE_SETTINGS_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// GET /api/system-settings - Get all settings
router.get('/', requirePermission('system.read'), systemSettingsController.getSettings);

// PATCH /api/system-settings - Update settings (admin only)
router.patch('/', requirePermission('admin.update'), systemSettingsController.updateSettings);

// GET /api/system-settings/operational - tenant modes for any signed-in user
router.get('/operational', systemSettingsController.getOperationalSettings);

// GET /api/system-settings/inventory-policy - transfer, expiry, and quarantine policy
router.get('/inventory-policy', requireAnyPermission([...INVENTORY_POLICY_READ_PERMISSIONS]), systemSettingsController.getInventoryPolicySettings);

// GET /api/system-settings/tax - Get tax configuration
router.get('/tax', requirePermission('system.read'), systemSettingsController.getTaxConfig);

// GET /api/system-settings/printing/receipt - Get receipt print config
// Authenticated POS/cashiers need autoPrint without system.read (same class as invoice settings GET).
router.get('/printing/receipt', requireAnyPermission([...INVOICE_SETTINGS_READ_PERMISSIONS]), systemSettingsController.getReceiptPrintConfig);

// POST /api/system-settings/printing/receipt-qr — verification QR image for thermal HTML
router.post('/printing/receipt-qr', requireAnyPermission([...INVOICE_SETTINGS_READ_PERMISSIONS]), systemSettingsController.generateReceiptQr);

// GET /api/system-settings/printing/invoice - Get invoice print config
router.get('/printing/invoice', requirePermission('system.read'), systemSettingsController.getInvoicePrintConfig);

export const systemSettingsRoutes = router;
