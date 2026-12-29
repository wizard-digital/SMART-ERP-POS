import { createContext, useContext } from 'react';

/** Permission keys of the signed-in user. Null outside an AuthProvider. */
export const SessionPermissionsContext = createContext<ReadonlySet<string> | null>(null);

export const PERMISSIONS_CHANGED_EVENT = 'rbac:permissions-changed';

export function notifyPermissionsChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PERMISSIONS_CHANGED_EVENT));
}

/**
 * Whether a data query may run for the signed-in user.
 * Outside an AuthProvider (isolated renders) the server remains the gate.
 */
export function useQueryPermitted(keys: readonly string[]): boolean {
  const permissions = useContext(SessionPermissionsContext);
  if (!permissions) return true;
  return keys.some((key) => permissions.has(key));
}
