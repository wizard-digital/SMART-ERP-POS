// Products Service - Business Logic Layer
// Orchestrates repository calls and contains business rules

import Decimal from 'decimal.js';
import { Pool } from 'pg';
import type pg from 'pg';
import { pool as globalPool } from '../../db/pool.js';
import { UnitOfWork } from '../../db/unitOfWork.js';
import * as productRepository from './productRepository.js';
import * as uomRepository from './uomRepository.js';
import { ProductWithUom } from './ProductWithUom.js';
import type { Product, CreateProduct, UpdateProduct } from '../../../../shared/zod/product.js';
import { PricingBusinessRules, InventoryBusinessRules } from '../../middleware/businessRules.js';
import logger from '../../utils/logger.js';
import type { BulkImportProductRow, BulkUpsertResult } from './productRepository.js';
import type { DuplicateStrategy } from '../../../../shared/zod/importSchemas.js';
import * as pricingService from '../../services/pricingService.js';
import { bootstrapProductUomsFromCreateInput, validateProductPurchaseUomIntegrity, checkProductPurchaseUomIntegrity, assertPurchaseUomConfiguredInProductUoms } from './uomService.js';
import { normalizeProductSaveForType } from '../../../../shared/utils/productTypeRules.js';
import { assertSalesDepartmentAssignable } from '../sales-departments/salesDepartmentAssignment.js';

// Server-side limit cap — safe with lightweight flat query (no json_agg/GROUP BY).
// 1800 products + batch UOM = ~25ms total. Cap at 5000 for safety.
const MAX_LIST_LIMIT = 5000;

export async function getAllProducts(
  page: number = 1,
  limit: number = 50,
  includeUoms: boolean = false,
  dbPool?: pg.Pool,
  search?: string
): Promise<{
  data: Product[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}> {
  const safePage = Math.max(1, page);
  const safeLimit = Math.min(Math.max(1, limit), MAX_LIST_LIMIT);
  const offset = (safePage - 1) * safeLimit;

  // Two-tier query (SAP/Odoo approach):
  // 1. Lightweight flat query — no json_agg, no GROUP BY
  // 2. Batch UOM fetch for the page's products (single query)
  const [products, total] = await Promise.all([
    productRepository.findProductsForListView(safeLimit, offset, dbPool, search),
    productRepository.countProducts(dbPool, search),
  ]);

  // Attach UOMs via a single batch query (not N+1)
  if (includeUoms && products.length > 0) {
    const productIds = products.map(p => p.id).filter(Boolean) as string[];
    const uomMap = await productRepository.findProductUomsBatch(productIds, dbPool);
    for (const product of products) {
      if (product.id) {
        (product as Record<string, unknown>).productUoms = uomMap.get(product.id) || [];
      }
    }
  }

  return {
    data: products,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
    },
  };
}

export async function getProductById(id: string, dbPool?: pg.Pool): Promise<Product> {
  const product = await productRepository.findProductById(id, dbPool);

  if (!product) {
    throw new Error(`Product with ID ${id} not found`);
  }

  return product;
}

/**
 * Get product with UoM details and conversion methods
 * Use this when you need UoM-aware operations
 */
export async function getProductWithUom(id: string, dbPool?: pg.Pool): Promise<ProductWithUom> {
  const product = await productRepository.findProductById(id, dbPool);

  if (!product) {
    throw new Error(`Product with ID ${id} not found`);
  }

  // Fetch UoMs for this product
  const uoms = await uomRepository.listProductUoms(id, dbPool);

  return new ProductWithUom(product, uoms);
}

/**
 * Convert quantity for a product between UoMs
 * Helper endpoint for client-side conversions
 */
export async function convertQuantity(
  productId: string,
  quantity: number,
  fromUomId: string,
  toUomId: string,
  dbPool?: pg.Pool
): Promise<{ quantity: string; fromUom: string; toUom: string }> {
  const productWithUom = await getProductWithUom(productId, dbPool);

  const convertedQty = productWithUom.convertBetweenUoms(quantity, fromUomId, toUomId);

  const fromUom = productWithUom.findUomById(fromUomId);
  const toUom = productWithUom.findUomById(toUomId);

  return {
    quantity: convertedQty.toString(),
    fromUom: fromUom?.uomName || 'Unknown',
    toUom: toUom?.uomName || 'Unknown',
  };
}

/**
 * Create a new product with validation and transaction safety
 * @param data - Product creation data (validated by Zod schema)
 * @returns Created product with generated product_number
 * @throws Error if SKU already exists or validation fails
 *
 * Business Rules:
 * - BR-PRC-001: Cost price must be non-negative
 * - BR-PRC-002: Selling price must be non-negative
 * - BR-INV-005: Reorder level must be non-negative
 * - Selling price should be >= cost price (warning logged if violated)
 *
 * Transaction: Wraps product creation and UoM setup in atomic transaction
 */
export async function createProduct(data: CreateProduct, dbPool?: pg.Pool | pg.PoolClient): Promise<Product> {
  // A PoolClient joins the caller's transaction (UnitOfWork.runOrJoin) — used by workflows
  // that must create the product atomically with their own document (cross-tenant import).
  const pool = dbPool || globalPool;
  // Business rule: Check if SKU already exists
  const existing = await productRepository.findProductBySku(data.sku, pool as pg.Pool);
  if (existing) {
    throw new Error(`Product with SKU ${data.sku} already exists`);
  }

  // BR-PRC-001: Validate cost price (if provided)
  if (data.costPrice !== undefined && data.costPrice !== null) {
    const costDecimal = new Decimal(data.costPrice);
    PricingBusinessRules.validateCost(costDecimal.toNumber());
    logger.info('BR-PRC-001: Cost price validation passed', {
      sku: data.sku,
      cost: costDecimal.toString(),
    });
  }

  // BR-PRC-002: Validate selling price (if provided)
  if (data.sellingPrice !== undefined && data.sellingPrice !== null) {
    const sellingDecimal = new Decimal(data.sellingPrice);
    PricingBusinessRules.validateSellingPrice(sellingDecimal.toNumber());
    logger.info('BR-PRC-002: Selling price validation passed', {
      sku: data.sku,
      sellingPrice: sellingDecimal.toString(),
    });
  }

  // Business rule: Validate pricing relationship (selling >= cost)
  if (data.sellingPrice && data.costPrice) {
    const sellingDecimal = new Decimal(data.sellingPrice);
    const costDecimal = new Decimal(data.costPrice);

    if (sellingDecimal.lessThan(costDecimal)) {
      logger.warn('Warning: Selling price is lower than cost price', {
        sku: data.sku,
        sellingPrice: sellingDecimal.toString(),
        costPrice: costDecimal.toString(),
      });
    }
  }

  // BR-INV-005: Validate reorder level (if provided)
  if (data.reorderLevel !== undefined && data.reorderLevel !== null) {
    const maxStock = ((data as Record<string, unknown>).maxStock as number) || null;
    InventoryBusinessRules.validateReorderLevel(data.reorderLevel, maxStock);
    logger.info('BR-INV-005: Reorder level validation passed', {
      sku: data.sku,
      reorderLevel: data.reorderLevel,
      maxStock,
    });
  }

  // Purchase-pack factor belongs in product_uoms only; legacy products.conversion_factor stays 1.
  const purchaseConversionFactor = data.conversionFactor ?? 1;

  // Use Decimal for bank-grade precision; service type clears inventory fields
  const normalized = normalizeProductSaveForType(data);
  const productData = {
    ...normalized,
    conversionFactor: 1,
    costPrice: normalized.costPrice ? new Decimal(normalized.costPrice).toNumber() : normalized.costPrice,
    sellingPrice: normalized.sellingPrice ? new Decimal(normalized.sellingPrice).toNumber() : normalized.sellingPrice,
  };

  // Transaction: Create product atomically (or join the caller's transaction)
  return UnitOfWork.runOrJoin(pool, async (client) => {
    await assertSalesDepartmentAssignable(client, productData.defaultSalesDepartmentId);
    const product = await productRepository.createProduct(productData, client as unknown as pg.Pool);
    if (!product.id) {
      throw new Error('Product create did not return an id');
    }

    await bootstrapProductUomsFromCreateInput(
      product.id,
      {
        unitOfMeasure: data.unitOfMeasure,
        conversionFactor: purchaseConversionFactor,
        purchaseUomId: data.purchaseUomId,
      },
      client,
    );

    const postBootstrapUoms = await uomRepository.listProductUoms(product.id, client as unknown as pg.Pool);
    if (postBootstrapUoms.length === 0) {
      throw new Error(
        `Product "${product.sku}" was created without a base unit of measure. MUoM bootstrap failed.`,
      );
    }

    if (data.purchaseUomId) {
      await validateProductPurchaseUomIntegrity(product.id, client);
    }

    logger.info('Product created successfully (transaction committed)', {
      productId: product.id,
      sku: product.sku,
    });

    return product;
  });
}

export async function updateProduct(
  id: string,
  data: UpdateProduct,
  dbPool?: pg.Pool
): Promise<Product> {
  const pool = dbPool || globalPool;
  // Check product exists
  const existing = await productRepository.findProductById(id, pool);
  if (!existing) {
    throw new Error(`Product with ID ${id} not found`);
  }

  // Business rule: Check SKU uniqueness if being updated
  if (data.sku && data.sku !== existing.sku) {
    const skuExists = await productRepository.findProductBySku(data.sku, pool);
    if (skuExists) {
      throw new Error(`Product with SKU ${data.sku} already exists`);
    }
  }

  // BR-PRC-001: Validate cost price (if provided)
  if (data.costPrice !== undefined && data.costPrice !== null) {
    const costDecimal = new Decimal(data.costPrice);
    PricingBusinessRules.validateCost(costDecimal.toNumber());
    logger.info('BR-PRC-001: Cost price validation passed', {
      productId: id,
      cost: costDecimal.toString(),
    });
  }

  // BR-PRC-002: Validate selling price (if provided)
  if (data.sellingPrice !== undefined && data.sellingPrice !== null) {
    const sellingDecimal = new Decimal(data.sellingPrice);
    PricingBusinessRules.validateSellingPrice(sellingDecimal.toNumber());
    logger.info('BR-PRC-002: Selling price validation passed', {
      productId: id,
      sellingPrice: sellingDecimal.toString(),
    });
  }

  // Business rule: Validate pricing relationship
  const finalCost = data.costPrice ?? existing.costPrice;
  const finalSellingPrice = data.sellingPrice ?? existing.sellingPrice;

  if (finalCost && finalSellingPrice) {
    const sellingDecimal = new Decimal(finalSellingPrice);
    const costDecimal = new Decimal(finalCost);

    if (sellingDecimal.lessThan(costDecimal)) {
      logger.warn('Warning: Selling price is lower than cost price', {
        productId: id,
        sellingPrice: sellingDecimal.toString(),
        costPrice: costDecimal.toString(),
      });
    }
  }

  // BR-INV-005: Validate reorder level (if provided)
  if (data.reorderLevel !== undefined && data.reorderLevel !== null) {
    const maxStock =
      ((data as Record<string, unknown>).maxStock as number) ||
      ((existing as Record<string, unknown>).maxStock as number) ||
      null;
    InventoryBusinessRules.validateReorderLevel(data.reorderLevel, maxStock);
    logger.info('BR-INV-005: Reorder level validation passed', {
      productId: id,
      reorderLevel: data.reorderLevel,
      maxStock,
    });
  }

  // Use Decimal for bank-grade precision; service type clears inventory fields
  const normalized = normalizeProductSaveForType(data);
  const updateData = {
    ...normalized,
    costPrice: normalized.costPrice ? new Decimal(normalized.costPrice).toNumber() : normalized.costPrice,
    sellingPrice: normalized.sellingPrice ? new Decimal(normalized.sellingPrice).toNumber() : normalized.sellingPrice,
  };

  // Transaction: Update product atomically
  const saved = await UnitOfWork.run(pool, async (client) => {
    await assertSalesDepartmentAssignable(client, updateData.defaultSalesDepartmentId, {
      currentId: (existing as { defaultSalesDepartmentId?: string | null }).defaultSalesDepartmentId,
    });
    const updated = await productRepository.updateProduct(id, updateData, client as unknown as pg.Pool);

    if (!updated) {
      throw new Error(`Failed to update product with ID ${id}`);
    }

    const purchaseUomAfterSave =
      data.purchaseUomId !== undefined
        ? data.purchaseUomId || null
        : (existing.purchaseUomId as string | null | undefined) ?? null;

    if (purchaseUomAfterSave) {
      await assertPurchaseUomConfiguredInProductUoms(id, purchaseUomAfterSave, client);
      await validateProductPurchaseUomIntegrity(id, client);
    }

    logger.info('Product updated successfully (transaction committed)', { productId: id });

    return updated;
  });

  // SAP MAP / Odoo auto-price principle:
  // When cost_price is explicitly changed by the user, and the user did NOT also
  // set a new selling_price in the same request, cascade through the pricing formula.
  // If auto_update_price=true and pricing_formula is set, selling_price is recalculated.
  // If neither is set, onCostChange is a no-op (just logs).
  if (data.costPrice !== undefined && data.sellingPrice === undefined) {
    try {
      await pricingService.onCostChange(id, pool);
      // Re-fetch so caller receives the formula-computed selling_price
      const refreshed = await productRepository.findProductById(id, pool);
      if (refreshed) return refreshed;
    } catch (err) {
      logger.warn('Price cascade after manual cost edit failed (non-fatal)', { productId: id, err });
    }
  }

  return saved;
}

export async function deleteProduct(id: string, dbPool?: pg.Pool): Promise<void> {
  const product = await productRepository.findProductById(id, dbPool);
  if (!product) {
    throw new Error(`Product with ID ${id} not found`);
  }

  const success = await productRepository.deleteProduct(id, dbPool);
  if (!success) {
    throw new Error(`Failed to delete product with ID ${id}`);
  }
}

/**
 * Procurement search with honest purchase UoM resolution for PO lines.
 * Invalid purchase_uom_id is flagged; effectivePurchaseUomId falls back to base (null).
 */
export async function procurementSearchForPo(
  query: string,
  supplierId: string | null,
  limit: number = 20,
  dbPool?: pg.Pool,
): Promise<productRepository.ProcurementSearchResult[]> {
  const pool = dbPool || globalPool;
  const rows = await productRepository.procurementSearch(query, supplierId, limit, pool);

  return Promise.all(
    rows.map(async (row) => {
      const integrity = await checkProductPurchaseUomIntegrity(row.id, pool);
      const purchaseConfigured = Boolean(row.purchaseUomId && row.purchaseUomId !== integrity.baseUomId);
      const purchaseUomIncomplete = purchaseConfigured && !integrity.valid;

      return {
        ...row,
        baseUomId: integrity.baseUomId,
        purchaseUomIncomplete,
        effectivePurchaseUomId: integrity.valid ? integrity.effectivePoUomId : null,
      };
    }),
  );
}

// ── Bulk Import (Opening Inventory) ─────────────────────────────────────

/**
 * Bulk create/update product master data for opening inventory import.
 * Handles product + product_valuation + product_inventory + product_uoms.
 * Does NOT create inventory (batches, movements, cost layers, GL) — those
 * flow through goodsReceiptService.createOpeningBalanceGRN() per ERP pattern.
 *
 * @param client - Transaction client (caller manages tx boundary)
 * @param rows - Validated product rows from CSV
 * @param duplicateStrategy - SKIP | UPDATE | FAIL
 */
export async function bulkImportProducts(
  client: pg.PoolClient,
  rows: BulkImportProductRow[],
  duplicateStrategy: DuplicateStrategy
): Promise<BulkUpsertResult> {
  if (rows.length === 0) return { inserted: 0, skipped: 0, skuToProductId: new Map() };

  logger.info('Bulk importing products (master data only)', {
    count: rows.length,
    duplicateStrategy,
  });

  const result = await productRepository.bulkUpsertForImport(client, rows, duplicateStrategy);

  for (const productId of result.skuToProductId.values()) {
    const uomRows = await uomRepository.listProductUoms(productId, client as unknown as pg.Pool);
    if (uomRows.length === 0) {
      throw new Error(
        `Product ${productId} has no product_uoms after import — MUoM bootstrap failed`,
      );
    }
    const ctx = await uomRepository.getProductPurchaseUomContext(productId, client);
    if (ctx?.purchaseUomId && ctx.baseUomId && ctx.purchaseUomId !== ctx.baseUomId) {
      await validateProductPurchaseUomIntegrity(productId, client);
    }
  }

  logger.info('Product master data import complete', {
    inserted: result.inserted,
    skipped: result.skipped,
    totalMapped: result.skuToProductId.size,
  });

  return result;
}
