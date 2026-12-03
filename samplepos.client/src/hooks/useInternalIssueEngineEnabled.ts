import { useQuery } from '@tanstack/react-query';
import { api } from '../utils/api';

export const storeIssueAccessQueryKey = ['store-issues', 'enabled'] as const;

/**
 * Effective Store Issue access: restaurant OR internal_issue_engine via GET /api/store-issues/enabled
 */
export function useStoreIssueAccessEnabled() {
  return useQuery({
    queryKey: storeIssueAccessQueryKey,
    queryFn: async () => {
      const res = await api.storeIssues.getEnabled();
      return Boolean(res.data?.data?.enabled ?? res.data?.data?.access);
    },
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * Raw internal_issue_engine_enabled flag (not OR with restaurant).
 */
export function useInternalIssueEngineEnabled() {
  return useQuery({
    queryKey: [...storeIssueAccessQueryKey, 'flag'] as const,
    queryFn: async () => {
      const res = await api.storeIssues.getEnabled();
      return Boolean(res.data?.data?.internalIssueOn);
    },
    staleTime: 30_000,
    retry: false,
  });
}
