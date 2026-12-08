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

export type StoreIssueFlags = {
  /** Effective access (server SSOT): Restaurant mode OR Internal disbursement. */
  enabled: boolean;
  restaurantOn: boolean;
  internalIssueOn: boolean;
};

/**
 * One server answer for the whole Store Issue surface (tab, redirect, page body).
 * Do not combine this with a separate Restaurant hook — two sources of truth are what
 * made the Issue tab show while the page said "off".
 */
export function useStoreIssueFlags() {
  return useQuery({
    queryKey: [...storeIssueAccessQueryKey, 'flags'] as const,
    queryFn: async (): Promise<StoreIssueFlags> => {
      const res = await api.storeIssues.getEnabled();
      const d = res.data?.data;
      return {
        enabled: Boolean(d?.enabled ?? d?.access),
        restaurantOn: Boolean(d?.restaurantOn),
        internalIssueOn: Boolean(d?.internalIssueOn),
      };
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
