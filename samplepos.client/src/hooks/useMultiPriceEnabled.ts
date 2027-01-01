import { useQuery } from '@tanstack/react-query';
import { pricingApi } from '../api/pricing';

export const multiPriceEnabledQueryKey = ['multi-price', 'enabled'] as const;

/**
 * Tenant flag: multi_price_enabled via GET /api/pricing/multi-price/enabled
 * Default off — tenants opt in under Settings → System.
 */
export function useMultiPriceEnabled() {
  return useQuery({
    queryKey: multiPriceEnabledQueryKey,
    queryFn: async () => {
      const data = await pricingApi.getMultiPriceEnabled();
      return {
        enabled: Boolean(data?.enabled),
        missingPolicy: data?.missingPolicy === 'STRICT' ? 'STRICT' as const : 'FALLBACK_RETAIL' as const,
      };
    },
    staleTime: 30_000,
    retry: false,
  });
}
