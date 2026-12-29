import { useMemo } from 'react';
import { useAuth } from '../hooks/useAuth';
import {
  DISCOUNT_LIMIT_TIERS,
  DEFAULT_DISCOUNT_LIMIT_PERCENT,
} from '@shared/authorization/discountPolicy';

/** Resolve max discount % from effective RBAC permissions (mirrors server discountPolicy). */
export function useDiscountLimitPercent(): number {
  const { permissions } = useAuth();

  return useMemo(() => {
    let max = 0;
    for (const tier of DISCOUNT_LIMIT_TIERS) {
      if (permissions.has(tier.permission)) {
        max = Math.max(max, tier.maxPercent);
      }
    }
    return max > 0 ? max : DEFAULT_DISCOUNT_LIMIT_PERCENT;
  }, [permissions]);
}
