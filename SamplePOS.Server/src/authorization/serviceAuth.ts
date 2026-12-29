/**
 * Permission checks for service-layer code without an Express Request.
 * Delegates to AuthorizationService — single source of truth.
 */

import type { Pool } from 'pg';
import { AuthorizationService, AuthorizationDeniedError } from './authorizationService.js';
import { BusinessError } from '../middleware/errorHandler.js';

export async function userHasPermission(
  pool: Pool,
  userId: string,
  permissionKey: string,
  legacyRole?: string | null
): Promise<boolean> {
  const authz = AuthorizationService.fromPool(pool);
  return authz.hasPermission({ id: userId, legacyRole: legacyRole ?? undefined }, permissionKey);
}

/** Load the keys ticked on a user's assigned roles inside an existing transaction. */
export async function loadUserPermissionKeys(
  db: Pick<Pool, 'query'>,
  userId: string
): Promise<Set<string>> {
  const { rows } = await db.query<{ permission_key: string }>(
    `SELECT DISTINCT rp.permission_key
       FROM rbac_user_roles ur
       JOIN rbac_roles r ON r.id = ur.role_id AND r.is_active = true
       JOIN rbac_role_permissions rp ON rp.role_id = r.id
      WHERE ur.user_id = $1 AND ur.is_active = true
        AND (ur.expires_at IS NULL OR ur.expires_at > NOW())`,
    [userId]
  );
  return new Set(rows.map((r) => r.permission_key));
}

export async function assertUserPermission(
  pool: Pool,
  userId: string,
  permissionKey: string,
  options?: {
    legacyRole?: string | null;
    errorCode?: string;
    message?: string;
  }
): Promise<void> {
  const allowed = await userHasPermission(pool, userId, permissionKey, options?.legacyRole);
  if (!allowed) {
    throw new BusinessError(
      options?.message ?? `Missing permission: ${permissionKey}`,
      options?.errorCode ?? 'ERR_PERMISSION_DENIED',
      { userId, permissionKey }
    );
  }
}

export async function assertUserPermissionOrThrow(
  pool: Pool,
  userId: string,
  permissionKey: string,
  legacyRole?: string | null
): Promise<void> {
  const authz = AuthorizationService.fromPool(pool);
  try {
    await authz.authorize({ id: userId, legacyRole: legacyRole ?? undefined }, { permission: permissionKey });
  } catch (err) {
    if (err instanceof AuthorizationDeniedError) {
      throw new BusinessError(authz.getDeniedReason(err.result), 'ERR_PERMISSION_DENIED', {
        userId,
        permissionKey,
      });
    }
    throw err;
  }
}
