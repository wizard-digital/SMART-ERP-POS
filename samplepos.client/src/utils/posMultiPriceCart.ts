/**
 * POS multi-price cart integrity: UoM switches, list selection, and checkout gating.
 */

import { normalizeUomOverride, resolveUomValue } from '@shared/utils/uom-pricing';

export type PriceListOption = {
  id: string;
  isRetail?: boolean;
};

export function isAlternativePriceListSelected(
  multiPriceEnabled: boolean,
  selectedPriceListId: string,
  lists: PriceListOption[],
): boolean {
  if (!multiPriceEnabled || !selectedPriceListId) return false;
  const selected = lists.find((list) => list.id === selectedPriceListId);
  return !!selected && selected.isRetail !== true;
}

export function posPriceListCustomerKey(
  customerId?: string | null,
  defaultPriceListId?: string | null,
): string {
  return `${customerId ?? ''}|${defaultPriceListId ?? ''}`;
}

export function nextPosSelectedPriceListId(input: {
  multiPriceEnabled: boolean;
  customerId?: string | null;
  customerDefaultPriceListId?: string | null;
  lists: PriceListOption[];
  currentId: string;
  lastCustomerKey: string;
}): { nextId: string; customerKey: string } {
  if (!input.multiPriceEnabled) {
    return { nextId: '', customerKey: '' };
  }

  const customerKey = posPriceListCustomerKey(input.customerId, input.customerDefaultPriceListId);
  const retailId = input.lists.find((list) => list.isRetail)?.id ?? '';
  const customerDefault = input.customerDefaultPriceListId || '';
  const preferred = customerDefault || retailId;

  if (input.lists.length === 0) {
    return { nextId: input.currentId, customerKey: input.lastCustomerKey };
  }

  if (input.lastCustomerKey !== customerKey) {
    return { nextId: preferred, customerKey };
  }

  if (input.currentId && input.lists.some((list) => list.id === input.currentId)) {
    return { nextId: input.currentId, customerKey };
  }

  return { nextId: preferred, customerKey };
}

export function resolvePosUomChangeUnitPrice(input: {
  currentUnitPrice: number;
  currentFactor: number;
  newFactor: number;
  newUomCatalogPrice: number | string | null | undefined;
  catalogBaseSellingPrice: number;
  useAlternativeList: boolean;
}): number {
  const newFactor = Number(input.newFactor) || 1;
  if (input.useAlternativeList) {
    const currentFactor = Number(input.currentFactor) || 1;
    const base = Number(input.currentUnitPrice || 0) / currentFactor;
    return resolveUomValue(base, newFactor, null);
  }
  return resolveUomValue(input.catalogBaseSellingPrice, newFactor, input.newUomCatalogPrice);
}

export function catalogBaseSellingPriceForUomChange(input: {
  availableUoms: Array<{
    uomId?: string;
    isDefault?: boolean;
    conversionFactor?: number;
    computedPrice?: number | string | null;
    price?: number | string | null;
  }>;
  selectedUomId?: string;
  currentUnitPrice: number;
}): number {
  const referenceUom = input.availableUoms.find((u) => normalizeUomOverride(u.computedPrice) !== null);
  if (referenceUom) {
    return Number(referenceUom.computedPrice) / (Number(referenceUom.conversionFactor) || 1);
  }
  const defaultUom = input.availableUoms.find((u) => u.isDefault);
  if (defaultUom && normalizeUomOverride(defaultUom.price) !== null) {
    return Number(defaultUom.price) / (Number(defaultUom.conversionFactor) || 1);
  }
  const currentUom = input.availableUoms.find((u) => u.uomId === input.selectedUomId);
  return Number(input.currentUnitPrice || 0) / (Number(currentUom?.conversionFactor) || 1);
}

export function posCartPricingRequestKey(input: {
  customerId?: string | null;
  itemsPricingKey: string;
  selectedPriceListId: string;
  multiPriceEnabled: boolean;
}): string {
  return [
    input.customerId ?? '',
    input.itemsPricingKey,
    input.selectedPriceListId,
    input.multiPriceEnabled ? '1' : '0',
  ].join('|');
}

export function posCartPricingBlocksCheckout(input: {
  hasEngineLines: boolean;
  requestKey: string;
  pricedKey: string;
  failedKey: string | null;
  alternativeListSelected: boolean;
  waitingForPriceLists: boolean;
}): { pending: boolean; blocked: boolean; message: string | null } {
  if (!input.hasEngineLines) {
    return { pending: false, blocked: false, message: null };
  }
  if (input.waitingForPriceLists) {
    return { pending: true, blocked: true, message: 'Loading price lists…' };
  }
  if (input.failedKey === input.requestKey) {
    if (input.alternativeListSelected) {
      return {
        pending: false,
        blocked: true,
        message: 'Price list prices could not be confirmed. Retry before checkout.',
      };
    }
    return { pending: false, blocked: false, message: null };
  }
  if (input.pricedKey !== input.requestKey) {
    return { pending: true, blocked: true, message: 'Updating prices…' };
  }
  return { pending: false, blocked: false, message: null };
}
