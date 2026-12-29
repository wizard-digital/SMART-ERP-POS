import { useCallback } from 'react';
import { useAuth } from '../hooks/useAuth';
import { isLinkPermitted } from './navAccess';

/** Whether the signed-in user may follow an in-page link. */
export function useCanFollowLink(): (path: string) => boolean {
  const { permissions } = useAuth();
  return useCallback((path: string) => isLinkPermitted(permissions, path), [permissions]);
}
