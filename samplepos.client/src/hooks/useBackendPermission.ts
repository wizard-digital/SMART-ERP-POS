/**
 * Hook to check if the current user has a specific backend permission.
 *
 * Uses only the session-embedded permissions from AuthContext.
 *
 * Usage:
 *   const canVoid = useBackendPermission('sales.void');
 *   const canRefund = useBackendPermission('sales.refund');
 */

import { useAuth } from './useAuth';

/**
 * Check if current user has a backend permission key.
 * Returns `true | false` – never undefined.
 */
export function useBackendPermission(permissionKey: string): boolean {
    const { user, permissions } = useAuth();
    if (!user) return false;
    return permissions.has(permissionKey);
}
