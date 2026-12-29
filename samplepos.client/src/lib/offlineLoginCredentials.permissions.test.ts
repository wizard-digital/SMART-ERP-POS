import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginOfflineLoginSession,
  cacheLoginCredential,
  readOfflinePermissionKeys,
  rememberOfflinePermissionKeys,
} from './offlineLoginCredentials';

const cashier = { id: 'u-c', email: 'c@shop.local', fullName: 'C', role: 'CASHIER' as const };
const manager = { id: 'u-m', email: 'm@shop.local', fullName: 'M', role: 'MANAGER' as const };

function signIn(user: typeof cashier | typeof manager, keys: string[]) {
  localStorage.setItem('user', JSON.stringify(user));
  localStorage.setItem('rbac_permissions', JSON.stringify(keys));
}

function signOut() {
  localStorage.removeItem('user');
  localStorage.removeItem('rbac_permissions');
}

describe('offline permission snapshot', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    });
  });

  it('keeps each user their own permissions after sign-out', async () => {
    signIn(cashier, ['pos.read', 'pos.create']);
    await cacheLoginCredential(cashier.email, 'Cashier#1', cashier);
    signOut();
    signIn(manager, ['admin.update']);
    await cacheLoginCredential(manager.email, 'Manager#1', manager);

    beginOfflineLoginSession(cashier);
    expect(readOfflinePermissionKeys(cashier.id)).toEqual(['pos.read', 'pos.create']);
    expect(readOfflinePermissionKeys(manager.id)).toEqual(['admin.update']);
    expect(readOfflinePermissionKeys('unknown')).toBeNull();
  });

  it('never stores another signed-in user permissions', async () => {
    signIn(manager, ['admin.update']);
    await cacheLoginCredential(cashier.email, 'Cashier#1', cashier);
    expect(readOfflinePermissionKeys(cashier.id)).toBeNull();
  });

  it('follows later permission changes, including removal of all access', async () => {
    signIn(cashier, ['pos.read']);
    await cacheLoginCredential(cashier.email, 'Cashier#1', cashier);
    rememberOfflinePermissionKeys(cashier.id, ['pos.read', 'sales.read']);
    expect(readOfflinePermissionKeys(cashier.id)).toEqual(['pos.read', 'sales.read']);
    rememberOfflinePermissionKeys(cashier.id, []);
    expect(readOfflinePermissionKeys(cashier.id)).toEqual([]);
  });
});
