import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../utils/api';
import { useQueryPermitted } from '../authorization/sessionPermissions';
import { PURCHASING_READ_PERMISSIONS } from '@shared/authorization/accessGroups';
import type { CreateGoodsReceiptInput, UpdateGoodsReceiptItemInput } from '../types/inputs';
import type { ServerListParams } from '../lib/serverListParams';
import { toServerListQuery } from '../lib/serverListParams';

// Query keys
export const GOODS_RECEIPTS_KEYS = {
  all: ['goods-receipts'] as const,
  lists: () => [...GOODS_RECEIPTS_KEYS.all, 'list'] as const,
  list: (filters: Record<string, unknown>) => [...GOODS_RECEIPTS_KEYS.lists(), filters] as const,
  details: () => [...GOODS_RECEIPTS_KEYS.all, 'detail'] as const,
  detail: (id: string) => [...GOODS_RECEIPTS_KEYS.details(), id] as const,
};

// List goods receipts
export function useGoodsReceipts(params?: {
  page?: number;
  limit?: number;
  status?: string;
  purchaseOrderId?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  billingStatus?: 'TO_INVOICE' | 'INVOICED' | 'REVERSED';
  enabled?: boolean;
} & ServerListParams) {
  const permitted = useQueryPermitted(PURCHASING_READ_PERMISSIONS);
  return useQuery({
    queryKey: GOODS_RECEIPTS_KEYS.list((params || {}) as Record<string, unknown>),
    queryFn: () =>
      api.goodsReceipts.list({
        page: params?.page,
        limit: params?.limit,
        status: params?.status,
        purchaseOrderId: params?.purchaseOrderId,
        search: params?.search,
        startDate: params?.startDate,
        endDate: params?.endDate,
        billingStatus: params?.billingStatus,
        ...toServerListQuery(params ?? {}),
      }),
    enabled: permitted && params?.enabled !== false,
  });
}

// Get goods receipt by ID
export function useGoodsReceipt(id: string) {
  const permitted = useQueryPermitted(PURCHASING_READ_PERMISSIONS);
  return useQuery({
    queryKey: GOODS_RECEIPTS_KEYS.detail(id),
    queryFn: () => api.goodsReceipts.getById(id),
    enabled: permitted && !!id,
  });
}

// Create goods receipt
export function useCreateGoodsReceipt() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateGoodsReceiptInput) => api.goodsReceipts.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
      // Invalidate purchase orders list to refresh status
      queryClient.invalidateQueries({ queryKey: ['purchase-orders'] });
    },
  });
}

// Finalize goods receipt
export function useFinalizeGoodsReceipt() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => api.goodsReceipts.finalize(id),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(id) });
      // Also invalidate purchase orders as status may change
      queryClient.invalidateQueries({ queryKey: ['purchase-orders'] });
    },
  });
}

// Update GR item (DRAFT only)
export function useUpdateGRItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ grId, itemId, data }: { grId: string; itemId: string; data: UpdateGoodsReceiptItemInput }) =>
      api.goodsReceipts.updateItem(grId, itemId, data),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(vars.grId) });
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
    }
  });
}

// Add item to DRAFT goods receipt
export function useAddGRItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ grId, data }: {
      grId: string;
      data: { productId: string; productName: string; receivedQuantity: number; unitCost: number; batchNumber?: string | null; expiryDate?: string | null };
    }) => api.goodsReceipts.addItem(grId, data),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(vars.grId) });
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
    },
  });
}

// Cancel DRAFT goods receipt (no stock impact)
export function useCancelGoodsReceipt() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (grId: string) => api.goodsReceipts.cancel(grId),
    onSuccess: (_, grId) => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(grId) });
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
      queryClient.invalidateQueries({ queryKey: ['purchase-orders'] });
    },
  });
}

// Pull missing PO lines into a DRAFT goods receipt (empty or partial GR)
export function useHydrateGRFromPO() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (grId: string) => api.goodsReceipts.hydrateFromPO(grId),
    onSuccess: (_, grId) => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(grId) });
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
    },
  });
}

// Remove item from DRAFT goods receipt
export function useRemoveGRItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ grId, itemId }: { grId: string; itemId: string }) =>
      api.goodsReceipts.removeItem(grId, itemId),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(vars.grId) });
      queryClient.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
    },
  });
}
