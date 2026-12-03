import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  fetchProductWithUoms,
  type ProductUomDetail,
  type ProductWithUoms,
} from './useProductWithUoms';

export function useTransferProductUomMap(productIds: string[], enabled = true) {
  const uniqueIds = useMemo(
    () => [...new Set(productIds.filter(Boolean))],
    [productIds],
  );

  const queries = useQueries({
    queries: uniqueIds.map((productId) => ({
      queryKey: ['product-with-uoms', productId],
      queryFn: () => fetchProductWithUoms(productId),
      enabled: enabled && !!productId,
      staleTime: 60_000,
    })),
  });

  const dataSignature = queries.map((q) => q.dataUpdatedAt).join('|');
  const isLoading = queries.some((q) => q.isLoading);

  const map = useMemo(() => {
    const next = new Map<string, ProductWithUoms>();
    for (let i = 0; i < uniqueIds.length; i++) {
      const data = queries[i]?.data;
      if (data) next.set(uniqueIds[i], data);
    }
    return next;
    // dataSignature tracks when query payloads actually change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uniqueIds, dataSignature]);

  return { map, isLoading };
}

export type { ProductUomDetail, ProductWithUoms };
