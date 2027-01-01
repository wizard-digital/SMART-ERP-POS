import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'react-hot-toast';
import {
  applyDocumentEnginePrices,
  documentEnginePricingGate,
  documentEnginePricingKey,
  type EnginePricedLine,
} from '../utils/documentEnginePricing';

export function useDocumentEnginePricing<T extends EnginePricedLine>(input: {
  lines: T[];
  setLines: Dispatch<SetStateAction<T[]>>;
  customerId?: string | null;
  enabled: boolean;
  baselineKey?: string | null;
}): { pending: boolean; failed: boolean; blocked: boolean; message: string | null } {
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const pricingKey = documentEnginePricingKey(input.lines, input.customerId);
  const hasProductLines = input.lines.some((line) => line.productId);
  const gate = documentEnginePricingGate({
    enabled: input.enabled,
    hasProductLines,
    requestKey: pricingKey,
    baselineKey: input.baselineKey,
    settledKey,
    failedKey,
  });

  useEffect(() => {
    if (!input.enabled) {
      return;
    }
    if (input.baselineKey != null && pricingKey === input.baselineKey) {
      return;
    }
    if (!input.lines.some((line) => line.productId)) {
      return;
    }

    let cancelled = false;
    applyDocumentEnginePrices(input.lines, input.customerId)
      .then((priced) => {
        if (cancelled) return;
        input.setLines((prev) => {
          if (documentEnginePricingKey(prev, input.customerId) !== pricingKey) return prev;
          return prev.map((line, index) => ({
            ...line,
            unitPrice: priced[index]?.unitPrice ?? line.unitPrice,
          }));
        });
        setFailedKey(null);
        setSettledKey(pricingKey);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Could not resolve selling prices';
        toast.error(message);
        setFailedKey(pricingKey);
      });

    return () => {
      cancelled = true;
    };
    // Lines are read from the render that produced pricingKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pricingKey, input.enabled, input.baselineKey, input.customerId]);

  return gate;
}
