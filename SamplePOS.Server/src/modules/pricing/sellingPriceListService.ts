/**
 * Commercial selling price list maintenance and sale-list resolution.
 */

import type { Pool, PoolClient } from 'pg';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../middleware/errorHandler.js';
import * as repo from './sellingPriceListRepository.js';
import { getMultiPriceSettings } from './multiPriceSettings.js';
import { isValidPriceListDiscountPercent } from './priceListDefaultRule.js';

export interface PriceResolutionOptions {
  priceListId?: string | null;
}

export interface ResolvedSalePriceList {
  enabled: boolean;
  missingPolicy: 'FALLBACK_RETAIL' | 'STRICT';
  list: ReturnType<typeof repo.normalisePriceList> | null;
  retailListId: string | null;
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_').slice(0, 40);
}

export async function listPriceLists(pool: Pool | PoolClient, isActive?: boolean) {
  const rows = await repo.listSellingPriceLists(pool, isActive);
  return rows.map(repo.normalisePriceList);
}

export async function createPriceList(
  pool: Pool | PoolClient,
  data: { code: string; name: string; description?: string | null },
) {
  const settings = await getMultiPriceSettings(pool);
  if (!settings.enabled) {
    throw new ValidationError('Multi-price lists are disabled for this tenant');
  }
  const code = normalizeCode(data.code);
  if (!code) throw new ValidationError('Price list code is required');
  if (code === 'RETAIL') throw new ValidationError('Retail is the catalog selling price and cannot be recreated');
  try {
    const row = await repo.createSellingPriceList(pool, {
      code,
      name: data.name.trim(),
      description: data.description ?? null,
    });
    return repo.normalisePriceList(row);
  } catch (err) {
    const pg = err as { code?: string };
    if (pg.code === '23505') throw new ConflictError(`Price list code "${code}" already exists`);
    throw err;
  }
}

export async function updatePriceList(
  pool: Pool | PoolClient,
  id: string,
  data: {
    name?: string;
    description?: string | null;
    isActive?: boolean;
    defaultMethod?: 'NONE' | 'DISCOUNT_PERCENT';
    adjustmentValue?: number | null;
    roundingPolicy?: 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN';
    missingPricePolicy?: 'FALLBACK_RETAIL' | 'STRICT' | null;
  },
) {
  const existing = await repo.getSellingPriceListById(pool, id);
  if (!existing) throw new NotFoundError(`Price list ${id}`);
  if (existing.is_retail && data.isActive === false) {
    throw new ValidationError('Retail cannot be deactivated');
  }
  if (existing.is_retail && (
    data.defaultMethod !== undefined
    || data.adjustmentValue !== undefined
    || data.roundingPolicy !== undefined
    || data.missingPricePolicy !== undefined
  )) {
    throw new ValidationError('Retail uses the product catalog selling price and has no list rule');
  }
  if (data.adjustmentValue != null && !isValidPriceListDiscountPercent(data.adjustmentValue)) {
    throw new ValidationError('Discount percent must be between 0 and 99.99, with at most 2 decimal places');
  }
  if (data.defaultMethod === 'DISCOUNT_PERCENT') {
    const percent = data.adjustmentValue ?? (
      existing.adjustment_value != null ? Number(existing.adjustment_value) : null
    );
    if (percent == null || !isValidPriceListDiscountPercent(percent)) {
      throw new ValidationError('Discount percent must be between 0 and 99.99, with at most 2 decimal places');
    }
  }
  const row = await repo.updateSellingPriceList(pool, id, data);
  if (!row) throw new NotFoundError(`Price list ${id}`);
  return repo.normalisePriceList(row);
}

export async function listPriceListExclusions(pool: Pool | PoolClient, priceListId: string) {
  const list = await repo.getSellingPriceListById(pool, priceListId);
  if (!list) throw new NotFoundError(`Price list ${priceListId}`);
  if (list.is_retail) {
    throw new ValidationError('Retail has no automatic list rule to exclude');
  }
  const rows = await repo.listPriceListExclusions(pool, priceListId);
  return rows.map(repo.normalisePriceListExclusion);
}

export async function addPriceListExclusion(
  pool: Pool | PoolClient,
  priceListId: string,
  productId: string,
) {
  const settings = await getMultiPriceSettings(pool);
  if (!settings.enabled) {
    throw new ValidationError('Multi-price lists are disabled for this tenant');
  }
  const list = await repo.getSellingPriceListById(pool, priceListId);
  if (!list) throw new NotFoundError(`Price list ${priceListId}`);
  if (list.is_retail) {
    throw new ValidationError('Retail has no automatic list rule to exclude');
  }
  const row = await repo.upsertPriceListExclusion(pool, priceListId, productId);
  return repo.normalisePriceListExclusion(row);
}

export async function deletePriceListExclusion(pool: Pool | PoolClient, exclusionId: string) {
  const ok = await repo.deletePriceListExclusion(pool, exclusionId);
  if (!ok) throw new NotFoundError(`Price list exclusion ${exclusionId}`);
}

export async function listPriceListItems(
  pool: Pool | PoolClient,
  priceListId: string,
  options?: { search?: string; page?: number; limit?: number },
) {
  const list = await repo.getSellingPriceListById(pool, priceListId);
  if (!list) throw new NotFoundError(`Price list ${priceListId}`);
  if (list.is_retail) {
    throw new ValidationError('Retail prices are maintained on the product selling price');
  }
  const page = options?.page ?? 1;
  const limit = options?.limit ?? 100;
  const { rows, total } = await repo.listSellingPriceListItems(pool, priceListId, {
    search: options?.search,
    limit,
    offset: (page - 1) * limit,
  });
  return {
    data: rows.map(repo.normalisePriceListItem),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 },
  };
}

export async function upsertPriceListItem(
  pool: Pool | PoolClient,
  priceListId: string,
  data: { productId: string; uomId?: string | null; unitPrice: number },
) {
  const settings = await getMultiPriceSettings(pool);
  if (!settings.enabled) {
    throw new ValidationError('Multi-price lists are disabled for this tenant');
  }
  const list = await repo.getSellingPriceListById(pool, priceListId);
  if (!list) throw new NotFoundError(`Price list ${priceListId}`);
  if (list.is_retail) {
    throw new ValidationError('Retail prices are maintained on the product selling price');
  }
  if (!Number.isFinite(data.unitPrice) || data.unitPrice < 0) {
    throw new ValidationError('Unit price must be zero or greater');
  }
  if (data.uomId) {
    const owns = await repo.productUomBelongsToProduct(pool, data.productId, data.uomId);
    if (!owns) throw new ValidationError('Unit of measure does not belong to this product');
  }
  const row = await repo.upsertSellingPriceListItem(pool, {
    priceListId,
    productId: data.productId,
    uomId: data.uomId ?? null,
    unitPrice: data.unitPrice,
  });
  return repo.normalisePriceListItem(row);
}

export async function deletePriceListItem(pool: Pool | PoolClient, itemId: string) {
  const ok = await repo.deleteSellingPriceListItem(pool, itemId);
  if (!ok) throw new NotFoundError(`Price list item ${itemId}`);
}

export async function resolveSalePriceList(
  pool: Pool | PoolClient,
  customerId: string | undefined,
  requestedPriceListId?: string | null,
): Promise<ResolvedSalePriceList> {
  const settings = await getMultiPriceSettings(pool);
  const retail = await repo.getRetailPriceList(pool);
  if (!settings.enabled) {
    return {
      enabled: false,
      missingPolicy: settings.missingPolicy,
      list: retail ? repo.normalisePriceList(retail) : null,
      retailListId: retail?.id ?? null,
    };
  }

  let listId = requestedPriceListId || null;
  if (!listId && customerId) {
    listId = await repo.getCustomerDefaultPriceListId(pool, customerId);
  }

  let list = listId ? await repo.getSellingPriceListById(pool, listId) : retail;
  if (list && !list.is_active) list = retail;
  if (!list) list = retail;

  const normalised = list ? repo.normalisePriceList(list) : null;
  const missingPolicy = normalised?.missingPricePolicy ?? settings.missingPolicy;

  return {
    enabled: true,
    missingPolicy,
    list: normalised,
    retailListId: retail?.id ?? null,
  };
}
