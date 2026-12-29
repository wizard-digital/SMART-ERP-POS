/**
 * Asset Accounting Routes
 * 
 * Fixed asset management, depreciation, and disposal.
 */

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import { ACCOUNTING_READ_PERMISSIONS } from '@shared/authorization/accessGroups.js';
import { asyncHandler, ValidationError } from '../../middleware/errorHandler.js';
import * as assetService from './assetService.js';
import * as cutoverCorrectionService from './cutoverCorrectionService.js';

const router = Router();
const requireAccountingRead = requireAnyPermission([...ACCOUNTING_READ_PERMISSIONS]);

// =========================================
// ASSET CATEGORIES
// =========================================

router.get('/categories', authenticate, requireAccountingRead, asyncHandler(async (req, res) => {
  const categories = await assetService.getAssetCategories(req.tenantPool);
  res.json({ success: true, data: categories });
}));

router.post('/categories', authenticate, requirePermission('accounting.manage'), asyncHandler(async (req, res) => {
  const { code, name, usefulLifeMonths, depreciationMethod, depreciationRate,
    assetAccountCode, depreciationAccountCode, accumDepreciationAccountCode } = req.body;
  if (!code || !name || !usefulLifeMonths) {
    throw new ValidationError('code, name, and usefulLifeMonths are required');
  }
  const category = await assetService.createAssetCategory({
    code,
    name,
    usefulLifeMonths,
    depreciationMethod: depreciationMethod || 'STRAIGHT_LINE',
    depreciationRate: depreciationRate || null,
    assetAccountCode: assetAccountCode || '1500',
    depreciationAccountCode: depreciationAccountCode || '6500',
    accumDepreciationAccountCode: accumDepreciationAccountCode || '1550',
  }, req.tenantPool);
  res.status(201).json({ success: true, data: category });
}));

// =========================================
// FIXED ASSETS
// =========================================

router.get('/', authenticate, requireAccountingRead, asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
  const status = req.query.status as string | undefined;
  const categoryId = req.query.categoryId as string | undefined;

  const result = await assetService.getFixedAssets({ page, limit, status, categoryId }, req.tenantPool);
  res.json({
    success: true,
    data: result.data,
    pagination: { page, limit, total: result.total, totalPages: Math.ceil(result.total / limit) },
  });
}));

router.get('/summary', authenticate, requireAccountingRead, asyncHandler(async (req, res) => {
  const summary = await assetService.getAssetRegisterSummary(req.tenantPool);
  res.json({ success: true, data: summary });
}));

router.get('/:id', authenticate, requireAccountingRead, asyncHandler(async (req, res) => {
  const asset = await assetService.getFixedAssetById(req.params.id, req.tenantPool);
  res.json({ success: true, data: asset });
}));

router.post('/', authenticate, requirePermission('accounting.manage'), asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const { name, categoryId, acquisitionDate, acquisitionCost, mode } = req.body;
  if (!name || !categoryId || !acquisitionDate || !acquisitionCost) {
    throw new ValidationError('name, categoryId, acquisitionDate, and acquisitionCost are required');
  }
  if (!mode || !['PURCHASE', 'OPENING'].includes(mode)) {
    throw new ValidationError('mode is required: PURCHASE (new asset bought now) or OPENING (pre-ERP asset)');
  }
  if (mode === 'PURCHASE' && !req.body.paymentMethod) {
    throw new ValidationError('paymentMethod is required for PURCHASE mode (CASH, BANK, or AP)');
  }
  if (mode === 'OPENING' && req.body.paymentMethod) {
    throw new ValidationError('paymentMethod must not be provided for OPENING mode. Opening assets credit Opening Balance Equity, not Cash or Payables.');
  }
  const asset = await assetService.acquireAsset({
    ...req.body,
    mode,
    userId,
  }, req.tenantPool);
  res.status(201).json({ success: true, data: asset });
}));

// =========================================
// DEPRECIATION
// =========================================

router.get('/:id/depreciation', authenticate, requireAccountingRead, asyncHandler(async (req, res) => {
  const schedule = await assetService.getDepreciationSchedule(req.params.id, req.tenantPool);
  res.json({ success: true, data: schedule });
}));

router.post('/depreciation/run', authenticate, requirePermission('accounting.manage'), asyncHandler(async (req, res) => {
  const { year, month } = req.body;
  if (!year || !month) throw new ValidationError('year and month required');
  const userId = req.user!.id;
  const result = await assetService.runMonthlyDepreciation(year, month, userId, req.tenantPool);
  res.json({ success: true, data: result });
}));

// =========================================
// DISPOSAL
// =========================================

router.post('/:id/dispose', authenticate, requirePermission('accounting.manage'), asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const { disposalDate, disposalAmount } = req.body;
  if (!disposalDate) throw new ValidationError('disposalDate required');
  const asset = await assetService.disposeAsset(
    { assetId: req.params.id, disposalDate, disposalAmount: disposalAmount || 0, userId },
    req.tenantPool
  );
  res.json({ success: true, data: asset });
}));

// =========================================
// CUTOVER CORRECTIONS (Rule 2)
// Detect and correct pre-ERP assets that wrongly credited Cash or AP.
// =========================================

/**
 * POST /assets/cutover-corrections/preview
 * Dry-run: returns a list of candidates that WOULD be corrected — no DB writes.
 * Body: { cutoverDate: 'YYYY-MM-DD' }
 */
router.post('/cutover-corrections/preview', authenticate, requirePermission('accounting.manage'), asyncHandler(async (req, res) => {
  const { cutoverDate } = req.body;
  if (!cutoverDate || !/^\d{4}-\d{2}-\d{2}$/.test(cutoverDate)) {
    throw new ValidationError('cutoverDate is required and must be YYYY-MM-DD');
  }
  const summary = await cutoverCorrectionService.applyCutoverAssetCorrections(
    cutoverDate,
    req.user!.id,
    true,   // dryRun
    req.tenantPool
  );
  res.json({ success: true, data: summary });
}));

/**
 * POST /assets/cutover-corrections/apply
 * Live run: posts correction journals for all eligible pre-ERP assets.
 * Body: { cutoverDate: 'YYYY-MM-DD' }
 * This action is idempotent — re-running will skip already-corrected assets.
 */
router.post('/cutover-corrections/apply', authenticate, requirePermission('accounting.manage'), asyncHandler(async (req, res) => {
  const { cutoverDate } = req.body;
  if (!cutoverDate || !/^\d{4}-\d{2}-\d{2}$/.test(cutoverDate)) {
    throw new ValidationError('cutoverDate is required and must be YYYY-MM-DD');
  }
  const summary = await cutoverCorrectionService.applyCutoverAssetCorrections(
    cutoverDate,
    req.user!.id,
    false,  // live
    req.tenantPool
  );
  res.json({ success: true, data: summary });
}));

export const assetRoutes = router;
