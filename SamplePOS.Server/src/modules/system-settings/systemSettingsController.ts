import { Request, Response } from 'express';
import { systemSettingsService } from './systemSettingsService.js';
import { pool as globalPool } from '../../db/pool.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { TENANT_CAPABILITY_CATALOG } from '../../../../shared/capabilities/tenantCapabilityCatalog.js';
import { planHasSetting } from '../platform/planFeatureService.js';
import { INVENTORY_POLICY_SETTING_KEYS, OPERATIONAL_SETTING_KEYS, pickSettings } from '../../../../shared/types/systemSettings.js';

/** Capability settings that may only turn ON when the plan includes setting.<id>. */
function assertPlanAllowsCapabilityEnables(
  plan: string | undefined,
  updates: Record<string, unknown>,
): void {
  const slug = String(plan || 'FREE');
  for (const def of TENANT_CAPABILITY_CATALOG) {
    if (!def.settingsKey || def.lifecycle !== 'live') continue;
    if (updates[def.settingsKey] !== true) continue;
    if (!planHasSetting(slug, def.id)) {
      const err = new Error(
        `Plan '${slug}' does not include setting '${def.label}'. Contact your platform administrator.`,
      ) as Error & { statusCode?: number };
      err.statusCode = 403;
      throw err;
    }
  }
}

export const systemSettingsController = {
    /**
     * GET /api/system-settings
     * Get system settings
     */
    getSettings: asyncHandler(async (req, res) => {
        const pool = req.tenantPool || globalPool;
        const settings = await systemSettingsService.getSettings(pool);
        res.json({ success: true, data: settings });
    }),

    /**
     * GET /api/system-settings/operational
     * Tenant modes every signed-in user needs to render their screens.
     */
    getOperationalSettings: asyncHandler(async (req, res) => {
        const settings = await systemSettingsService.getSettings(req.tenantPool || globalPool);
        res.json({ success: true, data: pickSettings(settings, OPERATIONAL_SETTING_KEYS) });
    }),

    /**
     * GET /api/system-settings/inventory-policy
     */
    getInventoryPolicySettings: asyncHandler(async (req, res) => {
        const settings = await systemSettingsService.getSettings(req.tenantPool || globalPool);
        res.json({ success: true, data: pickSettings(settings, INVENTORY_POLICY_SETTING_KEYS) });
    }),

    /**
     * PATCH /api/system-settings
     * Update system settings
     */
    updateSettings: asyncHandler(async (req, res) => {
        const pool = req.tenantPool || globalPool;
        const userId = req.user?.id;
        const updates = req.body;
        assertPlanAllowsCapabilityEnables(req.tenant?.plan, updates);

        const result = await systemSettingsService.updateSettings(
            pool,
            updates,
            userId
        );

        res.json({
            success: true,
            data: result.settings,
            meta: result.multistoreBootstrap
                ? { multistoreBootstrap: result.multistoreBootstrap }
                : undefined,
            message: 'System settings updated successfully',
        });
    }),

    /**
     * GET /api/system-settings/tax
     * Get tax configuration
     */
    getTaxConfig: asyncHandler(async (req, res) => {
        const pool = req.tenantPool || globalPool;
        const taxConfig = await systemSettingsService.getTaxConfig(pool);
        res.json({ success: true, data: taxConfig });
    }),

    /**
     * GET /api/system-settings/printing/receipt
     * Get receipt printing configuration
     */
    getReceiptPrintConfig: asyncHandler(async (req, res) => {
        const pool = req.tenantPool || globalPool;
        const config = await systemSettingsService.getReceiptPrintConfig(pool);
        res.json({ success: true, data: config });
    }),

    /**
     * POST /api/system-settings/printing/receipt-qr
     * Authenticated cashiers/FOH — PNG data URL for thermal HTML QR.
     */
    generateReceiptQr: asyncHandler(async (req, res) => {
        const text = String(req.body?.text || '').trim();
        if (!text || text.length > 1024) {
            res.status(400).json({ success: false, error: { message: 'Invalid QR payload' } });
            return;
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const QRCode = await import('qrcode');
        const dataUrl = await QRCode.toDataURL(text, {
            errorCorrectionLevel: 'M',
            margin: 1,
            width: 160,
            color: { dark: '#000000', light: '#ffffff' },
        });
        res.json({ success: true, data: { dataUrl } });
    }),

    /**
     * GET /api/system-settings/printing/invoice
     * Get invoice printing configuration
     */
    getInvoicePrintConfig: asyncHandler(async (req, res) => {
        const pool = req.tenantPool || globalPool;
        const config = await systemSettingsService.getInvoicePrintConfig(pool);
        res.json({ success: true, data: config });
    }),
};
