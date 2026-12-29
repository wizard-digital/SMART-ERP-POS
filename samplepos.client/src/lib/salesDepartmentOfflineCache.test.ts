import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getCachedSalesDepartmentPolicy,
  getCachedSalesDepartments,
  warmSalesDepartmentSnapshot,
} from './salesDepartmentOfflineCache';

describe('warmSalesDepartmentSnapshot', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stores the snapshot and keeps it when a later fetch fails', async () => {
    const snapshot = {
      departments: [{ id: 'd1', code: 'BAR', name: 'Bar', isActive: true, archivedAt: null }],
      policy: { stationMappingEnabled: true, mandatoryAttribution: false, fallbackDepartmentId: 'd1' },
    };
    await warmSalesDepartmentSnapshot(async () => snapshot);
    expect(getCachedSalesDepartments()).toEqual(snapshot.departments);
    expect(getCachedSalesDepartmentPolicy()).toEqual(snapshot.policy);

    await warmSalesDepartmentSnapshot(async () => {
      throw new Error('offline');
    });
    await warmSalesDepartmentSnapshot(async () => undefined);
    expect(getCachedSalesDepartments()).toEqual(snapshot.departments);
    expect(getCachedSalesDepartmentPolicy()).toEqual(snapshot.policy);
  });
});
