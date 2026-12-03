import { useQuery } from '@tanstack/react-query';
import { api } from '../utils/api';

export const requisitionEngineEnabledQueryKey = ['requisitions', 'enabled'] as const;

/**
 * Tenant flag: requisition_engine_enabled ∧ Multistore via GET /api/requisitions/enabled
 */
export function useRequisitionEngineEnabled() {
  return useQuery({
    queryKey: requisitionEngineEnabledQueryKey,
    queryFn: async () => {
      const res = await api.requisitions.getEnabled();
      return Boolean(res.data?.data?.enabled);
    },
    staleTime: 30_000,
    retry: false,
  });
}
