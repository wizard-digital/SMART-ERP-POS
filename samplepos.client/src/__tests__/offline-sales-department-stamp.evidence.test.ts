/**
 * Evidence: offline finalize stamps Sales Department via resolveOfflineSaleLineAttribution
 * (UNRESOLVED_OFFLINE when master cache empty).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, it, expect } from 'vitest';

const here = resolve(__dirname, '..');

function read(...parts: string[]) {
  return readFileSync(resolve(here, ...parts), 'utf8');
}

describe('offline sales department stamp (source evidence)', () => {
  it('resolver uses shared SSOT and falls back to UNRESOLVED_OFFLINE', () => {
    const resolveSrc = read('lib', 'resolveOfflineSaleLineAttribution.ts');
    expect(resolveSrc).toContain('resolveSaleLineAttribution');
    expect(resolveSrc).toContain('UNRESOLVED_OFFLINE');
    expect(resolveSrc).toContain('getCachedSalesDepartments');
    expect(resolveSrc).toContain('getCachedSalesDepartmentPolicy');
  });

  it('retail + restaurant finalize call the offline resolver', () => {
    expect(read('hooks', 'useOfflineMode.ts')).toContain('resolveOfflineSaleLineAttribution');
    expect(read('lib', 'restaurantOfflineOps.ts')).toContain(
      'resolveOfflineSaleLineAttribution',
    );
  });

  it('catalog + station caches carry department defaults', () => {
    expect(read('services', 'offlineCatalogService.ts')).toContain(
      'defaultSalesDepartmentId',
    );
    expect(read('lib', 'restaurantOfflineCache.ts')).toContain(
      'defaultSalesDepartmentId',
    );
    expect(read('lib', 'salesDepartmentOfflineCache.ts')).toContain(
      'warmSalesDepartmentOfflineCache',
    );
  });
});
