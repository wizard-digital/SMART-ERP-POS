// Reports Routes - Express router for reports endpoints
// Updated: 2025-11-09 to support 5 new sales analysis reports

import { Router } from 'express';
import { Pool } from 'pg';
import { reportsController } from './reportsController.js';
import { cnDnReportsController } from './cnDnReportController.js';
import { taxComplianceReportController } from './taxComplianceReportController.js';
import { liquidityMovementsReportController } from './liquidityMovementsReportController.js';
import { inventoryReportsController } from './inventory/inventoryReportsController.js';
import { authenticate } from '../../middleware/auth.js';
import { requirePermission } from '../../rbac/middleware.js';
import { requireAnyReportView, requireGeneratedReport, requireReportPath } from './reportAccess.js';
import { requireReport } from '../../middleware/requireFeature.js';
import { asyncHandler } from '../../middleware/errorHandler.js';
import { demandForecastService } from './demandForecastService.js';
import { demandForecastRepository } from './demandForecastRepository.js';
import { getBusinessDate } from '../../utils/dateRange.js';

export function createReportsRouter(pool: Pool) {
  const router = Router();

  // Apply authentication to all routes
  router.use(authenticate);

  // Helper: resolve tenant pool (if multi-tenant) or fall back to factory pool
  const p = (req: import('express').Request) => (req.tenantPool || pool) as Pool;

  router.get(
    '/system-settings',
    requireAnyReportView,
    asyncHandler(async (req, res) => reportsController.getSystemSettings(req, res, p(req)))
  );
  router.post(
    '/generate',
    requireGeneratedReport,
    asyncHandler(async (req, res) => reportsController.generateReport(req, res, p(req)))
  );
  router.get(
    '/types',
    requireAnyReportView,
    asyncHandler(async (req, res) => reportsController.getReportTypes(req, res))
  );

  // Inventory Reports
  router.get(
    '/product-categories',
    requireAnyReportView,
    asyncHandler(async (req, res) => reportsController.getProductCategories(req, res, p(req)))
  );
  router.get(
    '/inventory-valuation',
    requireReportPath('/inventory-valuation'),
    asyncHandler(async (req, res) => reportsController.getInventoryValuation(req, res, p(req)))
  );

  // ── SAP/Odoo-style inventory reports (refactored: one responsibility each) ──
  // Valuation = finance truth (cost_layers only)
  router.get(
    '/inventory/valuation',
    requireReportPath('/inventory/valuation'),
    requireReport('/reports/inventory/valuation'),
    asyncHandler(async (req, res) => inventoryReportsController.getValuation(req, res, p(req)))
  );
  // Reconciliation = accounting control (subledger vs GL 1300)
  router.get(
    '/inventory/reconciliation',
    requireReportPath('/inventory/reconciliation'),
    requireReport('/reports/inventory/reconciliation'),
    asyncHandler(async (req, res) =>
      inventoryReportsController.getReconciliation(req, res, p(req))
    )
  );
  // Analytics = operations insight (ABC, velocity, dead stock)
  router.get(
    '/inventory/analytics',
    requireReportPath('/inventory/analytics'),
    requireReport('/reports/inventory/analytics'),
    asyncHandler(async (req, res) => inventoryReportsController.getAnalytics(req, res, p(req)))
  );
  // Margins = commercial insight (cost vs price)
  router.get(
    '/inventory/margins',
    requireReportPath('/inventory/margins'),
    requireReport('/reports/inventory/margins'),
    asyncHandler(async (req, res) => inventoryReportsController.getMargins(req, res, p(req)))
  );
  // Store issue audit = posted GI + reverse list (who / why / reverse rate)
  router.get(
    '/inventory/store-issues',
    requireReportPath('/inventory/store-issues'),
    requireReport('/reports/inventory/store-issues'),
    asyncHandler(async (req, res) => inventoryReportsController.getStoreIssues(req, res, p(req)))
  );
  // Partner transfer movements = outbound dispatches + inbound posted receipts
  router.get(
    '/inventory/partner-transfers',
    requireReportPath('/inventory/partner-transfers'),
    requireReport('/reports/inventory/partner-transfers'),
    asyncHandler(async (req, res) => inventoryReportsController.getPartnerTransfers(req, res, p(req)))
  );

  router.get(
    '/inventory-adjustments',
    requireReportPath('/inventory-adjustments'),
    asyncHandler(async (req, res) => reportsController.getInventoryAdjustments(req, res, p(req)))
  );
  router.get(
    '/low-stock',
    requireReportPath('/low-stock'),
    asyncHandler(async (req, res) => reportsController.getLowStock(req, res, p(req)))
  );
  router.get(
    '/expiring-items',
    requireReportPath('/expiring-items'),
    asyncHandler(async (req, res) => reportsController.getExpiringItems(req, res, p(req)))
  );

  // Sales Reports
  router.get(
    '/sales',
    requireReportPath('/sales'),
    asyncHandler(async (req, res) => reportsController.getSalesReport(req, res, p(req)))
  );
  router.get(
    '/best-selling',
    requireReportPath('/best-selling'),
    asyncHandler(async (req, res) => reportsController.getBestSelling(req, res, p(req)))
  );
  router.get(
    '/profit-loss',
    requireReportPath('/profit-loss'),
    asyncHandler(async (req, res) => reportsController.getProfitLoss(req, res, p(req)))
  );

  // Supplier Reports
  router.get(
    '/supplier-cost',
    requireReportPath('/supplier-cost'),
    asyncHandler(async (req, res) => reportsController.getSupplierCostAnalysis(req, res, p(req)))
  );
  router.get(
    '/goods-received',
    requireReportPath('/goods-received'),
    asyncHandler(async (req, res) => reportsController.getGoodsReceived(req, res, p(req)))
  );

  // Payment Reports
  router.get(
    '/payments',
    requireReportPath('/payments'),
    asyncHandler(async (req, res) => reportsController.getPaymentReport(req, res, p(req)))
  );
  router.get(
    '/customer-payments',
    requireReportPath('/customer-payments'),
    asyncHandler(async (req, res) => reportsController.getCustomerPayments(req, res, p(req)))
  );

  // Audit Reports
  router.get(
    '/deleted-items',
    requireReportPath('/deleted-items'),
    asyncHandler(async (req, res) => reportsController.getDeletedItems(req, res, p(req)))
  );

  // Void & Refund Reports
  router.get(
    '/void-sales',
    requireReportPath('/void-sales'),
    asyncHandler(async (req, res) => reportsController.getVoidSalesReport(req, res, p(req)))
  );
  router.get(
    '/refunds',
    requireReportPath('/refunds'),
    asyncHandler(async (req, res) => reportsController.getRefundReport(req, res, p(req)))
  );

  // Enhanced Reports
  router.get(
    '/purchase-order-summary',
    requireReportPath('/purchase-order-summary'),
    asyncHandler(async (req, res) => reportsController.getPurchaseOrderSummary(req, res, p(req)))
  );
  router.get(
    '/stock-movement-analysis',
    requireReportPath('/stock-movement-analysis'),
    asyncHandler(async (req, res) => reportsController.getStockMovementAnalysis(req, res, p(req)))
  );
  router.get(
    '/customer-account-statement',
    requireReportPath('/customer-account-statement'),
    asyncHandler(async (req, res) =>
      reportsController.getCustomerAccountStatement(req, res, p(req))
    )
  );
  router.get(
    '/profit-margin',
    requireReportPath('/profit-margin'),
    asyncHandler(async (req, res) => reportsController.getProfitMarginByProduct(req, res, p(req)))
  );
  router.get(
    '/daily-cash-flow',
    requireReportPath('/daily-cash-flow'),
    asyncHandler(async (req, res) => reportsController.getDailyCashFlow(req, res, p(req)))
  );
  router.get(
    '/supplier-payment-status',
    requireReportPath('/supplier-payment-status'),
    asyncHandler(async (req, res) => reportsController.getSupplierPaymentStatus(req, res, p(req)))
  );
  router.get(
    '/top-customers',
    requireReportPath('/top-customers'),
    asyncHandler(async (req, res) => reportsController.getTopCustomers(req, res, p(req)))
  );
  router.get(
    '/customer-aging',
    requireReportPath('/customer-aging'),
    asyncHandler(async (req, res) => reportsController.getCustomerAging(req, res, p(req)))
  );
  router.get(
    '/stock-aging',
    requireReportPath('/stock-aging'),
    asyncHandler(async (req, res) => reportsController.getStockAging(req, res, p(req)))
  );
  router.get(
    '/waste-damage',
    requireReportPath('/waste-damage'),
    asyncHandler(async (req, res) => reportsController.getWasteDamage(req, res, p(req)))
  );
  router.get(
    '/reorder-recommendations',
    requireReportPath('/reorder-recommendations'),
    asyncHandler(async (req, res) => reportsController.getReorderRecommendations(req, res, p(req)))
  );
  router.get(
    '/reorder-dashboard',
    requireReportPath('/reorder-dashboard'),
    asyncHandler(async (req, res) => reportsController.getReorderDashboard(req, res, p(req)))
  );
  router.post(
    '/reorder-dashboard/pdf',
    requireReportPath('/reorder-dashboard/pdf'),
    asyncHandler(async (req, res) => reportsController.exportReorderDashboardPdf(req, res, p(req)))
  );
  router.post(
    '/reorder-dashboard/csv',
    requireReportPath('/reorder-dashboard/csv'),
    asyncHandler(async (req, res) => reportsController.exportReorderDashboardCsv(req, res, p(req)))
  );
  router.get(
    '/business-position',
    requireReportPath('/business-position'),
    asyncHandler(async (req, res) => reportsController.getBusinessPositionReport(req, res, p(req)))
  );

  // Sales Analysis Reports
  router.get(
    '/sales-by-category',
    requireReportPath('/sales-by-category'),
    asyncHandler(async (req, res) => reportsController.getSalesByCategory(req, res, p(req)))
  );
  router.get(
    '/sales-by-department',
    requireReportPath('/sales-by-department'),
    asyncHandler(async (req, res) => reportsController.getSalesByDepartment(req, res, p(req)))
  );
  router.get(
    '/department-category-matrix',
    requireReportPath('/department-category-matrix'),
    asyncHandler(async (req, res) =>
      reportsController.getDepartmentCategoryMatrix(req, res, p(req))
    )
  );
  router.get(
    '/department-profitability',
    requireReportPath('/department-profitability'),
    asyncHandler(async (req, res) =>
      reportsController.getDepartmentProfitability(req, res, p(req))
    )
  );
  router.get(
    '/sales-by-kitchen-station',
    requireReportPath('/sales-by-kitchen-station'),
    asyncHandler(async (req, res) =>
      reportsController.getSalesByKitchenStation(req, res, p(req))
    )
  );
  router.get(
    '/sales-by-service-channel',
    requireReportPath('/sales-by-service-channel'),
    asyncHandler(async (req, res) =>
      reportsController.getSalesByServiceChannel(req, res, p(req))
    )
  );
  router.get(
    '/sales-by-payment-method',
    requireReportPath('/sales-by-payment-method'),
    asyncHandler(async (req, res) => reportsController.getSalesByPaymentMethod(req, res, p(req)))
  );
  router.get(
    '/hourly-sales-analysis',
    requireReportPath('/hourly-sales-analysis'),
    asyncHandler(async (req, res) => reportsController.getHourlySalesAnalysis(req, res, p(req)))
  );
  router.get(
    '/sales-comparison',
    requireReportPath('/sales-comparison'),
    asyncHandler(async (req, res) => reportsController.getSalesComparison(req, res, p(req)))
  );
  router.get(
    '/customer-purchase-history',
    requireReportPath('/customer-purchase-history'),
    asyncHandler(async (req, res) => reportsController.getCustomerPurchaseHistory(req, res, p(req)))
  );

  // Additional Sales Reports
  router.get(
    '/sales-summary-by-date',
    requireReportPath('/sales-summary-by-date'),
    asyncHandler(async (req, res) =>
      reportsController.getSalesSummaryByDateReport(req, res, p(req))
    )
  );
  router.get(
    '/sales-details',
    requireReportPath('/sales-details'),
    asyncHandler(async (req, res) => reportsController.getSalesDetailsReport(req, res, p(req)))
  );
  router.get(
    '/sales-by-cashier',
    requireReportPath('/sales-by-cashier'),
    asyncHandler(async (req, res) => reportsController.getSalesByCashierReport(req, res, p(req)))
  );

  // Cash Register Session Reports
  router.get(
    '/cash-register/session/:sessionId',
    requireReportPath('/cash-register/session/:sessionId'),
    asyncHandler(async (req, res) =>
      reportsController.getCashRegisterSessionSummary(req, res, p(req))
    )
  );
  router.get(
    '/cash-register/movement-breakdown',
    requireReportPath('/cash-register/movement-breakdown'),
    asyncHandler(async (req, res) =>
      reportsController.getCashRegisterMovementBreakdown(req, res, p(req))
    )
  );
  router.get(
    '/cash-register/session-history',
    requireReportPath('/cash-register/session-history'),
    asyncHandler(async (req, res) =>
      reportsController.getCashRegisterSessionHistory(req, res, p(req))
    )
  );

  // Delivery Notes, Quotations, Journal Entries, Bank Transactions Reports
  router.get(
    '/delivery-notes',
    requireReportPath('/delivery-notes'),
    asyncHandler(async (req, res) => reportsController.getDeliveryNoteReport(req, res, p(req)))
  );
  router.get(
    '/quotations',
    requireReportPath('/quotations'),
    asyncHandler(async (req, res) => reportsController.getQuotationReport(req, res, p(req)))
  );
  router.get(
    '/manual-journal-entries',
    requireReportPath('/manual-journal-entries'),
    asyncHandler(async (req, res) => reportsController.getManualJournalEntryReport(req, res, p(req)))
  );
  router.get(
    '/bank-transactions',
    requireReportPath('/bank-transactions'),
    asyncHandler(async (req, res) => reportsController.getBankTransactionReport(req, res, p(req)))
  );

  // ── Demand Forecasting (Self-Learning Engine) ────────
  // Manual trigger: run daily demand stats refresh now (admin/manager only)
  router.post(
    '/demand-forecast/refresh-daily',
    requirePermission('admin.update'),
    asyncHandler(async (req, res) => {
      const result = await demandForecastService.runDailyUpdate(p(req));
      res.json({ success: true, data: result });
    })
  );

  // Manual trigger: run monthly seasonality refresh now (admin/manager only)
  router.post(
    '/demand-forecast/refresh-monthly',
    requirePermission('admin.update'),
    asyncHandler(async (req, res) => {
      const result = await demandForecastService.runMonthlyUpdate(p(req));
      res.json({ success: true, data: result });
    })
  );

  // Get learned demand stats for a specific product
  router.get(
    '/demand-forecast/product/:productId',
    requireReportPath('/demand-forecast/product/:productId'),
    asyncHandler(async (req, res) => {
      const stats = await demandForecastRepository.getStatsForProduct(p(req), req.params.productId);
      const currentMonth = parseInt(getBusinessDate().slice(5, 7), 10);
      const seasonality = await demandForecastRepository.getSeasonalityForMonth(
        p(req),
        currentMonth
      );
      res.json({
        success: true,
        data: {
          demandStats: stats,
          seasonalIndex: seasonality.get(req.params.productId) ?? null,
          currentMonth,
        },
      });
    })
  );

  // Get forecast run history
  router.get(
    '/demand-forecast/runs',
    requireReportPath('/demand-forecast/runs'),
    asyncHandler(async (req, res) => {
      const limit = parseInt(String(req.query.limit || '20'), 10);
      const runs = await demandForecastRepository.getRecentRuns(p(req), limit);
      res.json({ success: true, data: runs });
    })
  );

  // ── Credit/Debit Note Reports ────────────────────────────────────
  router.get(
    '/sales-returns',
    requireReportPath('/sales-returns'),
    asyncHandler(async (req, res) => cnDnReportsController.getSalesReturns(req, res, p(req)))
  );
  router.get(
    '/purchase-returns',
    requireReportPath('/purchase-returns'),
    asyncHandler(async (req, res) => cnDnReportsController.getPurchaseReturns(req, res, p(req)))
  );
  router.get(
    '/ar-ledger',
    requireReportPath('/ar-ledger'),
    asyncHandler(async (req, res) => cnDnReportsController.getArLedger(req, res, p(req)))
  );
  router.get(
    '/ap-ledger',
    requireReportPath('/ap-ledger'),
    asyncHandler(async (req, res) => cnDnReportsController.getApLedger(req, res, p(req)))
  );
  router.get(
    '/note-register',
    requireReportPath('/note-register'),
    asyncHandler(async (req, res) => cnDnReportsController.getNoteRegister(req, res, p(req)))
  );
  router.get(
    '/tax-reversal',
    requireReportPath('/tax-reversal'),
    asyncHandler(async (req, res) => cnDnReportsController.getTaxReversal(req, res, p(req)))
  );

  // Tax compliance (SSOT: withholding-tax/whtReportService)
  router.get(
    '/tax-compliance/summary',
    requireReportPath('/tax-compliance/summary'),
    asyncHandler(async (req, res) => taxComplianceReportController.getSummary(req, res, p(req)))
  );
  router.get(
    '/tax-compliance/register',
    requireReportPath('/tax-compliance/register'),
    asyncHandler(async (req, res) => taxComplianceReportController.getRegister(req, res, p(req)))
  );
  router.get(
    '/tax-compliance/liability',
    requireReportPath('/tax-compliance/liability'),
    asyncHandler(async (req, res) => taxComplianceReportController.getLiability(req, res, p(req)))
  );

  // Liquidity movements (Banking & Liquidity SSOT — posted ledger)
  router.get(
    '/liquidity-movements',
    requireReportPath('/liquidity-movements'),
    asyncHandler(async (req, res) =>
      liquidityMovementsReportController.getMovements(req, res, p(req)),
    ),
  );
  router.get(
    '/liquidity-movements/balances',
    requireReportPath('/liquidity-movements/balances'),
    asyncHandler(async (req, res) =>
      liquidityMovementsReportController.getBalances(req, res, p(req)),
    ),
  );
  router.get(
    '/liquidity-movements/columns',
    requireReportPath('/liquidity-movements/columns'),
    asyncHandler(async (req, res) => liquidityMovementsReportController.getColumns(req, res)),
  );

  router.get(
    '/invoice-adjustments/:invoiceId',
    requireReportPath('/invoice-adjustments/:invoiceId'),
    asyncHandler(async (req, res) => cnDnReportsController.getInvoiceAdjustments(req, res, p(req)))
  );
  router.get(
    '/supplier-statement/:supplierId',
    requireReportPath('/supplier-statement/:supplierId'),
    asyncHandler(async (req, res) => cnDnReportsController.getSupplierStatement(req, res, p(req)))
  );
  router.get(
    '/supplier-aging',
    requireReportPath('/supplier-aging'),
    asyncHandler(async (req, res) => cnDnReportsController.getSupplierAging(req, res, p(req)))
  );

  // Orders Reports
  router.get(
    '/orders-report',
    requireReportPath('/orders-report'),
    requireReport('report.orders'),
    asyncHandler(async (req, res) => reportsController.getOrdersReport(req, res, p(req)))
  );
  router.get(
    '/cancelled-orders',
    requireReportPath('/cancelled-orders'),
    requireReport('report.cancelled_orders_report'),
    asyncHandler(async (req, res) => reportsController.getCancelledOrdersReport(req, res, p(req)))
  );

  // Category Intelligence
  router.get(
    '/category-intelligence',
    requireReportPath('/category-intelligence'),
    requireReport('/reports/category-intelligence'),
    asyncHandler(async (req, res) => reportsController.getCategoryIntelligenceReport(req, res, p(req)))
  );

  return router;
}
