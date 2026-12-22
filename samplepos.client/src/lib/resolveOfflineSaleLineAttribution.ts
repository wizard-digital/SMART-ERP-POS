/**
 * Resolve Sales Department stamps at offline finalize from local caches.
 * If department master is empty → UNRESOLVED_OFFLINE (sync must not invent).
 */

import {
  resolveSaleLineAttribution,
  type LineAttributionResult,
  type SalesDepartmentRef,
} from '@shared/domain/salesDepartmentAttributionSsot';
import { getCachedCatalog } from '../services/offlineCatalogService';
import {
  getCachedRestaurantMenu,
  getCachedRestaurantCategories,
  getCachedRestaurantStations,
} from './restaurantOfflineCache';
import {
  getCachedSalesDepartments,
  getCachedSalesDepartmentPolicy,
  getCachedRegisterDefaultSalesDepartmentId,
} from './salesDepartmentOfflineCache';

export type OfflineLineAttributionStamp = {
  salesDepartmentId: string | null;
  salesDepartmentCode: string | null;
  salesDepartmentName: string | null;
  salesDepartmentAttributionSource: LineAttributionResult['attributionSource'];
  productCategoryId: string | null;
  productCategoryName: string | null;
};

function unresolved(
  productCategoryId: string | null,
  productCategoryName: string | null,
): OfflineLineAttributionStamp {
  return {
    salesDepartmentId: null,
    salesDepartmentCode: null,
    salesDepartmentName: null,
    salesDepartmentAttributionSource: 'UNRESOLVED_OFFLINE',
    productCategoryId,
    productCategoryName,
  };
}

function stationDefaultForProduct(kitchenStation: string | null | undefined): string | null {
  const code = String(kitchenStation || '')
    .trim()
    .toUpperCase();
  if (!code) return null;
  const stations = getCachedRestaurantStations().filter((s) => s.isActive);
  const match = stations.find((s) => String(s.code).toUpperCase() === code);
  return match?.defaultSalesDepartmentId ?? null;
}

/**
 * Stamp one offline sale line from local product/category/register/station/policy caches.
 */
export function resolveOfflineSaleLineAttribution(opts: {
  productId: string;
  preserved?: {
    salesDepartmentId?: string | null;
    salesDepartmentCode?: string | null;
    salesDepartmentName?: string | null;
    attributionSource?: LineAttributionResult['attributionSource'] | null;
    productCategoryId?: string | null;
    productCategoryName?: string | null;
  } | null;
  explicitDepartmentId?: string | null;
  kitchenStation?: string | null;
}): OfflineLineAttributionStamp {
  const departments = getCachedSalesDepartments();
  const catalog = getCachedCatalog().find((p) => p.id === opts.productId);
  const menu = getCachedRestaurantMenu().find((p) => p.id === opts.productId);

  const categoryId = catalog?.categoryId ?? menu?.categoryId ?? null;
  const categoryName =
    catalog?.category ?? menu?.categoryName ?? opts.preserved?.productCategoryName ?? null;

  let categoryDefault =
    catalog?.categoryDefaultSalesDepartmentId ??
    menu?.categoryDefaultSalesDepartmentId ??
    null;
  if (!categoryDefault && categoryId) {
    categoryDefault =
      getCachedRestaurantCategories().find((c) => c.id === categoryId)
        ?.defaultSalesDepartmentId ?? null;
  }

  const productDefault =
    catalog?.defaultSalesDepartmentId ?? menu?.defaultSalesDepartmentId ?? null;
  const kitchenStation =
    opts.kitchenStation ?? catalog?.kitchenStation ?? menu?.kitchenStation ?? null;

  if (departments.length === 0) {
    return unresolved(categoryId, categoryName);
  }

  const byId = new Map<string, SalesDepartmentRef>(
    departments.map((d) => [
      d.id,
      {
        id: d.id,
        code: d.code,
        name: d.name,
        isActive: d.isActive !== false,
        archivedAt: d.archivedAt ?? null,
      },
    ]),
  );

  const result = resolveSaleLineAttribution(
    {
      explicitDepartmentId: opts.explicitDepartmentId,
      preserved: opts.preserved,
      productDefaultDepartmentId: productDefault,
      categoryDefaultDepartmentId: categoryDefault,
      registerDefaultDepartmentId: getCachedRegisterDefaultSalesDepartmentId(),
      stationDefaultDepartmentId: stationDefaultForProduct(kitchenStation),
      productCategoryId: categoryId,
      productCategoryName: categoryName,
    },
    byId,
    getCachedSalesDepartmentPolicy(),
  );

  return {
    salesDepartmentId: result.salesDepartmentId,
    salesDepartmentCode: result.salesDepartmentCode,
    salesDepartmentName: result.salesDepartmentName,
    salesDepartmentAttributionSource: result.attributionSource,
    productCategoryId: result.productCategoryId,
    productCategoryName: result.productCategoryName,
  };
}
