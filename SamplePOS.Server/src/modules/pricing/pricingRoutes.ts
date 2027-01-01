/**
 * Pricing Engine Routes — HTTP endpoint wiring
 *
 * ARCHITECTURE: Routes layer — maps HTTP verbs to controller handlers
 */

import { Router } from 'express';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission, requireAnyPermission } from '../../rbac/middleware.js';
import {
  CATEGORY_CREATE_PERMISSIONS,
  CATEGORY_LOOKUP_PERMISSIONS,
  PRICE_CALCULATION_PERMISSIONS,
  PRICE_GROUP_LOOKUP_PERMISSIONS,
  PRICING_READ_PERMISSIONS,
} from '@shared/authorization/accessGroups.js';
import {
    getPrice,
    getBulkPrices,
    listCustomerGroups,
    listCategories,
    getCategoryById,
    createCategory,
    updateCategory,
    mergeCategory,
    listPriceRules,
    getPriceRuleById,
    createPriceRule,
    updatePriceRule,
    deletePriceRule,
    listPriceGroups,
    createPriceGroup,
    updatePriceGroup,
    deletePriceGroup,
    getMultiPriceEnabled,
    listSellingPriceLists,
    createSellingPriceList,
    updateSellingPriceList,
    listSellingPriceListItems,
    upsertSellingPriceListItem,
    deleteSellingPriceListItem,
    listSellingPriceListExclusions,
    addSellingPriceListExclusion,
    deleteSellingPriceListExclusion,
} from './pricingController.js';

const requirePricingRead = requireAnyPermission([...PRICING_READ_PERMISSIONS]);
const requirePricingManage = requirePermission('pricing.manage');
const requirePriceCalculation = requireAnyPermission([...PRICE_CALCULATION_PERMISSIONS]);
const requirePriceGroupLookup = requireAnyPermission([...PRICE_GROUP_LOOKUP_PERMISSIONS]);
const requireCategoryLookup = requireAnyPermission([...CATEGORY_LOOKUP_PERMISSIONS]);
const requireCategoryCreate = requireAnyPermission([...CATEGORY_CREATE_PERMISSIONS]);

const router = Router();

// ── Price Calculation ──
router.get('/price', authenticate, requirePriceCalculation, getPrice);
router.post('/price/bulk', authenticate, requirePriceCalculation, getBulkPrices);

// Cashier-safe flag + active lists for POS. Flag-off returns enabled:false / [].
router.get('/multi-price/enabled', authenticate, requirePriceCalculation, getMultiPriceEnabled);
router.get('/price-lists', authenticate, requirePriceCalculation, listSellingPriceLists);
router.post('/price-lists', authenticate, requirePricingManage, createSellingPriceList);
router.put('/price-lists/:id', authenticate, requirePricingManage, updateSellingPriceList);
router.get('/price-lists/:id/items', authenticate, requirePricingRead, listSellingPriceListItems);
router.put('/price-lists/:id/items', authenticate, requirePricingManage, upsertSellingPriceListItem);
router.delete('/price-list-items/:id', authenticate, requirePricingManage, deleteSellingPriceListItem);
router.get('/price-lists/:id/exclusions', authenticate, requirePricingRead, listSellingPriceListExclusions);
router.put('/price-lists/:id/exclusions', authenticate, requirePricingManage, addSellingPriceListExclusion);
router.delete('/price-list-exclusions/:id', authenticate, requirePricingManage, deleteSellingPriceListExclusion);

// ── Customer Groups (read-only for dropdowns) ──
router.get('/customer-groups', authenticate, requirePricingRead, listCustomerGroups);

// ── Product Categories ──
router.get('/categories', authenticate, requireCategoryLookup, listCategories);
router.get('/categories/:id', authenticate, requireCategoryLookup, getCategoryById);
router.post('/categories', authenticate, requireCategoryCreate, createCategory);
router.put('/categories/:id', authenticate, requirePricingManage, updateCategory);
router.post('/categories/:id/merge', authenticate, requirePricingManage, mergeCategory);

// ── Price Rules ──
router.get('/rules', authenticate, requirePricingRead, listPriceRules);
router.get('/rules/:id', authenticate, requirePricingRead, getPriceRuleById);
router.post('/rules', authenticate, requirePricingManage, createPriceRule);
router.put('/rules/:id', authenticate, requirePricingManage, updatePriceRule);
router.delete('/rules/:id', authenticate, requirePricingManage, deletePriceRule);

// ── Price Groups ──
router.get('/price-groups', authenticate, requirePriceGroupLookup, listPriceGroups);
router.post('/price-groups', authenticate, requirePricingManage, createPriceGroup);
router.put('/price-groups/:id', authenticate, requirePricingManage, updatePriceGroup);
router.delete('/price-groups/:id', authenticate, requirePricingManage, deletePriceGroup);

export const pricingEngineRoutes = router;
