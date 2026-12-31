// Product History Service - business logic aggregation

import Decimal from 'decimal.js';
import type pg from 'pg';
import { applyProductHistoryRunningBalances } from '../../../../shared/utils/productHistoryRunningBalance.js';
import { resolveHistoryProfile } from '../../../../shared/inventory/historyProfileSsot.js';
import { resolveTenantHistoryProfile } from '../inventory/historyProfileSettings.js';
import { productHistoryRepository } from './productHistoryRepository.js';
import * as productRepository from './productRepository.js';
import { toUtcRange, BUSINESS_TIMEZONE } from '../../utils/dateRange.js';
import type {
  ProductHistoryItem,
  ProductHistorySummary,
} from '../../../../shared/zod/product-history.js';

function toOptionalNum(v: unknown): number | undefined {
  if (v == null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export interface HistoryServiceFilters {
  startDate?: string;
  endDate?: string;
  type?: string;
  page?: number;
  limit?: number;
  /** When set, SALE cards and sale-value totals show only this cashier. */
  ownSalesOnlyUserId?: string;
}

export const productHistoryService = {
  async getProductHistory(
    productId: string,
    filters: HistoryServiceFilters = {},
    dbPool?: pg.Pool
  ): Promise<{
    items: ProductHistoryItem[];
    summary: ProductHistorySummary;
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const page = filters.page && filters.page > 0 ? filters.page : 1;
    const limit = filters.limit && filters.limit > 0 ? Math.min(filters.limit, 200) : 100;

    // Fetch product for costing method
    const product = await productRepository.findProductById(productId, dbPool);
    if (!product) {
      throw new Error(`Product ${productId} not found`);
    }

    const historyProfile = dbPool
      ? await resolveTenantHistoryProfile(dbPool)
      : resolveHistoryProfile('RETAIL');
    const salesOn = historyProfile.salesVisible;
    const purchasesOn = historyProfile.families.includes('purchases');
    const profileAllowed = new Set<string>(historyProfile.productHistoryTypes);
    if (!salesOn) profileAllowed.delete('SALE');
    if (!purchasesOn) profileAllowed.delete('GOODS_RECEIPT');

    // Fetch the FULL physical ledger (GR + SALE + stock_movements) without pre-filtering by
    // historyProfile, filters.type, startDate, or endDate so running Balance, Avg Cost, and
    // Current Valuation always reflect actual physical stock from genesis. Display masking
    // (historyProfile + filters.type + date range) is applied AFTER balance computation.
    const [grRows, saleRows, moveRows] = await Promise.all([
      productHistoryRepository.getGoodsReceiptEvents(productId, {}, dbPool),
      productHistoryRepository.getSaleEvents(productId, {}, dbPool),
      productHistoryRepository.getStockMovementEvents(productId, {}, dbPool),
    ]);

    // Normalize records to ProductHistoryItem
    const normalized: ProductHistoryItem[] = [];

    for (const r of grRows) {
      normalized.push({
        eventDate: r.event_date,
        type: 'GOODS_RECEIPT',
        quantityChange: new Decimal(r.quantity_change || r.received_quantity || 0).toNumber(),
        unitCost: toOptionalNum(r.unit_cost),
        totalCost: toOptionalNum(r.total_cost),
        batchNumber: r.batch_number ?? null,
        expiryDate: r.expiry_date ?? null,
        uomId: r.uom_id ?? undefined,
        uomName: r.uom_name ?? undefined,
        uomSymbol: r.uom_symbol ?? undefined,
        reference: {
          grId: r.gr_id,
          grNumber: r.gr_number,
          grStatus: r.gr_status ?? undefined,
          receivedDate: r.received_date ?? undefined,
          supplierDeliveryNote: r.supplier_delivery_note ?? undefined,
          poId: r.po_id ?? undefined,
          poNumber: r.po_number ?? undefined,
          supplierId: r.supplier_id ?? undefined,
          supplierName: r.supplier_name ?? undefined,
          receivedByName: r.received_by_name ?? undefined,
          orderedQuantity: toOptionalNum(r.ordered_quantity),
          poUnitPrice: toOptionalNum(r.po_unit_price),
          qtyVariance: toOptionalNum(r.qty_variance),
          costVariance: toOptionalNum(r.cost_variance),
          batchStatus: r.batch_status ?? undefined,
          batchRemainingQty: r.batch_remaining_qty != null ? new Decimal(r.batch_remaining_qty).toNumber() : undefined,
        },
      });
    }

    for (const r of saleRows) {
      normalized.push({
        eventDate: r.event_date,
        type: 'SALE',
        quantityChange: new Decimal(r.quantity_change || -r.quantity || 0).toNumber(),
        unitPrice: toOptionalNum(r.unit_price),
        lineTotal: toOptionalNum(r.line_total),
        unitCost: toOptionalNum(r.cost_price),
        batchNumber: r.batch_number ?? null,
        expiryDate: r.expiry_date ?? null,
        uomId: r.uom_id ?? undefined,
        uomName: r.uom_name ?? undefined,
        uomSymbol: r.uom_symbol ?? undefined,
        reference: {
          saleId: r.sale_id,
          saleNumber: r.sale_number,
          saleItemId: r.sale_item_id ?? undefined,
          saleStatus: r.sale_status ?? undefined,
          customerId: r.customer_id ?? undefined,
          customerName: r.customer_name ?? undefined,
          soldBy: r.sold_by ?? undefined,
          soldByName: r.sold_by_name ?? undefined,
          paymentMethod: r.payment_method ?? undefined,
          paymentReceived: toOptionalNum(r.payment_received),
          changeAmount: toOptionalNum(r.change_amount),
          totalAmount: toOptionalNum(r.total_amount),
          batchStatus: r.batch_status ?? undefined,
          batchRemainingQty: r.batch_remaining_qty != null ? new Decimal(r.batch_remaining_qty).toNumber() : undefined,
        },
      });
    }

    for (const r of moveRows) {
      normalized.push({
        eventDate: r.event_date,
        type: r.type,
        quantityChange: new Decimal(r.quantity_change || r.quantity || 0).toNumber(),
        unitCost: toOptionalNum(r.unit_cost),
        batchNumber: r.batch_number ?? null,
        expiryDate: r.expiry_date ?? null,
        uomId: r.uom_id ?? undefined,
        uomName: r.uom_name ?? undefined,
        uomSymbol: r.uom_symbol ?? undefined,
        reference: {
          movementId: r.movement_id,
          referenceType: r.reference_type ?? undefined,
          referenceId: r.reference_id ?? undefined,
          notes: r.notes ?? undefined,
          actorName: r.actor_name ?? undefined,
        },
      } as unknown as ProductHistoryItem);
    }

    // Sort full physical ledger desc by date (UI newest-first). Balances use original-index
    // SSOT — never date|type|qty keys (collides on multi-line same-second sales).
    normalized.sort((a, b) => new Date(b.eventDate).getTime() - new Date(a.eventDate).getTime());

    // Compute running balances & current valuation over the FULL physical ledger BEFORE
    // applying display masks (historyProfile / type / startDate / endDate) so masked views
    // never distort Balance, Avg Cost, or Current Valuation.
    const balanced = applyProductHistoryRunningBalances(normalized, {
      fallbackUnitCost:
        product.costPrice != null ? Number(product.costPrice) : undefined,
    });
    const fullWithBalanceDesc = balanced.items as ProductHistoryItem[];
    let withBalanceDesc = fullWithBalanceDesc.filter((x) => profileAllowed.has(String(x.type)));
    if (filters.type) {
      withBalanceDesc = withBalanceDesc.filter((x) => x.type === filters.type);
    }
    if (filters.startDate) {
      const startMs = new Date(
        toUtcRange(filters.startDate, filters.startDate, BUSINESS_TIMEZONE).startUtc,
      ).getTime();
      withBalanceDesc = withBalanceDesc.filter((x) => new Date(x.eventDate).getTime() >= startMs);
    }
    if (filters.endDate) {
      const endMs = new Date(
        toUtcRange(filters.endDate, filters.endDate, BUSINESS_TIMEZONE).endUtc,
      ).getTime();
      withBalanceDesc = withBalanceDesc.filter((x) => new Date(x.eventDate).getTime() < endMs);
    }
    const summary: ProductHistorySummary = { ...balanced.summary };
    if (filters.ownSalesOnlyUserId) {
      withBalanceDesc = withBalanceDesc.filter((item) => {
        if (item.type !== 'SALE') return true;
        return item.reference?.soldBy === filters.ownSalesOnlyUserId;
      });
      let ownOutValue = 0;
      for (const item of fullWithBalanceDesc) {
        if (
          item.type === 'SALE' &&
          item.reference?.soldBy === filters.ownSalesOnlyUserId &&
          item.lineTotal != null
        ) {
          ownOutValue += Number(item.lineTotal) || 0;
        }
      }
      summary.totalOutValue = Math.round((ownOutValue + Number.EPSILON) * 100) / 100;
    }

    const total = withBalanceDesc.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const start = (page - 1) * limit;
    const items = withBalanceDesc.slice(start, start + limit);

    return {
      items,
      summary,
      pagination: { page, limit, total, totalPages },
    };
  },
};
