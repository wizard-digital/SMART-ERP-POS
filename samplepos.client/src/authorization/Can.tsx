import type { ReactNode } from 'react';
import { useHasAllPermissions, useHasAnyPermission, useHasPermission } from './useAuthorization';

interface CanProps {
  permission?: string;
  anyOf?: string[];
  allOf?: string[];
  fallback?: ReactNode;
  children: ReactNode;
}

/**
 * Declarative permission gate — use instead of inline user.role checks.
 */
export function Can({ permission, anyOf, allOf, fallback = null, children }: CanProps) {
  const single = useHasPermission(permission ?? '');
  const any = useHasAnyPermission(anyOf ?? []);
  const all = useHasAllPermissions(allOf ?? []);

  const allowed = allOf ? all : permission ? single : anyOf && anyOf.length > 0 ? any : true;

  if (!allowed) {
    return <>{fallback}</>;
  }

  return <>{children}</>;
}
