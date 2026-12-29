/**
 * Offline Sales Department attribution cache.
 * Stamp at local finalize from these defaults; sync must preserve stamps.
 */

import { persistLocalStorage, isQuotaExceededError } from './originStorageQuota';
import type { SalesDepartmentRef, AttributionPolicy } from '@shared/domain/salesDepartmentAttributionSsot';

const DEPTS_KEY = 'pos_sales_departments_v1';
const POLICY_KEY = 'pos_sales_department_policy_v1';
const REGISTER_DEFAULT_KEY = 'pos_sales_department_register_default_v1';

export type CachedSalesDepartment = SalesDepartmentRef;

export type CachedSalesDepartmentPolicy = AttributionPolicy;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    persistLocalStorage(key, JSON.stringify(value));
  } catch (err) {
    if (!isQuotaExceededError(err)) throw err;
    console.warn(`[sales-dept cache] origin full — skipped persist of ${key}`);
  }
}

export function cacheSalesDepartments(departments: CachedSalesDepartment[]): void {
  writeJson(DEPTS_KEY, departments);
}

export function getCachedSalesDepartments(): CachedSalesDepartment[] {
  return readJson(DEPTS_KEY, []);
}

export function cacheSalesDepartmentPolicy(policy: CachedSalesDepartmentPolicy): void {
  writeJson(POLICY_KEY, policy);
}

export function getCachedSalesDepartmentPolicy(): CachedSalesDepartmentPolicy {
  return readJson(POLICY_KEY, {
    stationMappingEnabled: false,
    mandatoryAttribution: false,
    fallbackDepartmentId: null,
  });
}

export function cacheRegisterDefaultSalesDepartmentId(id: string | null): void {
  writeJson(REGISTER_DEFAULT_KEY, id);
}

export function getCachedRegisterDefaultSalesDepartmentId(): string | null {
  return readJson<string | null>(REGISTER_DEFAULT_KEY, null);
}

export type SalesDepartmentOfflineSnapshot = {
  departments: CachedSalesDepartment[];
  policy: CachedSalesDepartmentPolicy;
};

/** Warm the cache from GET /sales-departments/offline-snapshot. Failures keep the prior cache. */
export async function warmSalesDepartmentSnapshot(
  fetchSnapshot: () => Promise<SalesDepartmentOfflineSnapshot | null | undefined>,
): Promise<void> {
  let snapshot: SalesDepartmentOfflineSnapshot | null | undefined;
  try {
    snapshot = await fetchSnapshot();
  } catch {
    return;
  }
  if (!snapshot || !Array.isArray(snapshot.departments) || !snapshot.policy) return;
  const { departments, policy } = snapshot;
  await warmSalesDepartmentOfflineCache({
    listDepartments: async () => departments,
    getPolicy: async () => policy,
  });
}

/**
 * Warm departments + policy when online (FOH / POS). Failures are non-fatal.
 */
export async function warmSalesDepartmentOfflineCache(api: {
  listDepartments: () => Promise<CachedSalesDepartment[]>;
  getPolicy: () => Promise<CachedSalesDepartmentPolicy>;
}): Promise<void> {
  try {
    const [departments, policy] = await Promise.all([api.listDepartments(), api.getPolicy()]);
    if (Array.isArray(departments) && departments.length > 0) {
      cacheSalesDepartments(
        departments.map((d) => ({
          id: d.id,
          code: d.code,
          name: d.name,
          isActive: d.isActive !== false,
          archivedAt: d.archivedAt ?? null,
        })),
      );
    }
    if (policy) {
      cacheSalesDepartmentPolicy({
        stationMappingEnabled: !!policy.stationMappingEnabled,
        mandatoryAttribution: !!policy.mandatoryAttribution,
        fallbackDepartmentId: policy.fallbackDepartmentId ?? null,
      });
    }
  } catch {
    // Keep prior cache — offline stamp falls back to UNRESOLVED_OFFLINE when empty.
  }
}
