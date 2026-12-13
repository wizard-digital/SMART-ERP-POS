/**
 * Cross-tenant (partner) goods transfer — TanStack Query hooks.
 * Server SSOT: SamplePOS.Server/src/modules/cross-tenant-transfer (mounted at /api/partner-transfers).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiResponse } from '../utils/api';
import type {
  DispatchDocument,
  CreateDispatchInput,
  ImportDocument,
  ImportEvent,
  ImportPreview,
  ProductCreatePolicy,
  SigningKeySummary,
  SptxPackage,
  TenantIdentityCard,
  TradingPartner,
  VerifyLineInput,
} from '@shared/cross-tenant-transfer/types';
import {
  acknowledgementPackagePreflightError,
  assertSptxEnvelope,
  normalizeSptxPackagePayload,
} from '@shared/cross-tenant-transfer/packageNormalize';
import { GOODS_RECEIPTS_KEYS } from './useGoodsReceipts';

const BASE = '/partner-transfers';

export const PARTNER_TRANSFER_KEYS = {
  all: ['partner-transfers'] as const,
  identity: () => [...PARTNER_TRANSFER_KEYS.all, 'identity'] as const,
  signingKeys: () => [...PARTNER_TRANSFER_KEYS.all, 'signing-keys'] as const,
  policy: () => [...PARTNER_TRANSFER_KEYS.all, 'policy'] as const,
  partners: () => [...PARTNER_TRANSFER_KEYS.all, 'partners'] as const,
  partnerMappings: (partnerId: string) => [...PARTNER_TRANSFER_KEYS.partners(), partnerId, 'mappings'] as const,
  dispatches: () => [...PARTNER_TRANSFER_KEYS.all, 'dispatches'] as const,
  dispatch: (id: string) => [...PARTNER_TRANSFER_KEYS.dispatches(), id] as const,
  imports: () => [...PARTNER_TRANSFER_KEYS.all, 'imports'] as const,
  import: (id: string) => [...PARTNER_TRANSFER_KEYS.imports(), id] as const,
  importByGr: (grId: string) => [...PARTNER_TRANSFER_KEYS.imports(), 'by-gr', grId] as const,
  importEvents: (id: string) => [...PARTNER_TRANSFER_KEYS.import(id), 'events'] as const,
  importReconciliation: (id: string) => [...PARTNER_TRANSFER_KEYS.import(id), 'reconciliation'] as const,
};

export interface ProductMappingRow {
  id: string;
  senderTenantId: string;
  senderProductId: string;
  senderSku: string | null;
  senderBarcode: string | null;
  senderProductName: string | null;
  localProductId: string;
  localSku: string | null;
  localProductName: string | null;
  mappingSource: string;
  isActive: boolean;
  createdAt: string;
}

export interface ImportReconciliation {
  import: ImportDocument;
  goodsReceipt: {
    id: string;
    grNumber: string;
    status: string;
    items: Array<{ id: string; productId: string; productName: string; receivedQuantity: number; unitCost: number; batchNumber: string | null; expiryDate: string | null }>;
  } | null;
  journal: { transactionId: string; transactionNumber: string; totalDebits: number; totalCredits: number; lines: Array<{ accountCode: string; debit: number; credit: number }> } | null;
  stockMovements: Array<{ movementNumber: string; productId: string; quantity: number; unitCost: number | null; batchId: string | null }>;
  lines: Array<{ lineNumber: number; senderProductName: string; localProductName: string | null; dispatchedQty: number; observedQty: number | null; acceptedQty: number | null; receivedInGrn: number | null; variance: number | null; discrepancies: number; openDiscrepancies: number }>;
  events: ImportEvent[];
}

function unwrap<T>(res: { data: ApiResponse<T> }): T {
  if (!res.data?.success || res.data.data === undefined) {
    throw new Error(res.data?.error || res.data?.message || 'Request failed');
  }
  return res.data.data;
}

/** Trigger a browser download of a `.sptx` package (JSON text). */
export function downloadSptx(pkg: SptxPackage, fileName: string): void {
  const envelope = assertSptxEnvelope(pkg);
  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.sptx') ? fileName : `${fileName}.sptx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Parse an uploaded `.sptx` file as JSON. Content is treated as untrusted; the server validates everything. */
export async function readSptxFile(file: File, maxBytes = 2 * 1024 * 1024): Promise<unknown> {
  if (file.size > maxBytes) throw new Error(`File exceeds the ${Math.round(maxBytes / 1024)} KB limit`);
  const text = await file.text();
  try {
    return normalizeSptxPackagePayload(JSON.parse(text) as unknown);
  } catch {
    throw new Error('File is not a valid .sptx package (not JSON)');
  }
}

/** Client-side guard before posting an acknowledgement import. */
export function assertAcknowledgementPackage(pkg: unknown): unknown {
  const normalized = normalizeSptxPackagePayload(pkg);
  const err = acknowledgementPackagePreflightError(normalized);
  if (err) throw new Error(err);
  return normalized;
}

// ----------------------------------------------------------------------------- identity, keys, policy

export function usePartnerIdentity(enabled = true) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.identity(),
    queryFn: async () => unwrap(await api.get<ApiResponse<TenantIdentityCard>>(`${BASE}/identity`)),
    enabled,
    staleTime: 60_000,
  });
}

export function useSigningKeys(enabled = true) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.signingKeys(),
    queryFn: async () => unwrap(await api.get<ApiResponse<SigningKeySummary[]>>(`${BASE}/signing-keys`)),
    enabled,
  });
}

export function useRotateSigningKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (reason: string) => unwrap(await api.post<ApiResponse<SigningKeySummary>>(`${BASE}/signing-keys/rotate`, { reason })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.identity() });
      qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.signingKeys() });
    },
  });
}

export function useProductCreatePolicy(enabled = true) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.policy(),
    queryFn: async () => unwrap(await api.get<ApiResponse<{ productCreatePolicy: ProductCreatePolicy; options: ProductCreatePolicy[] }>>(`${BASE}/policy`)),
    enabled,
  });
}

export function useSetProductCreatePolicy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (productCreatePolicy: ProductCreatePolicy) =>
      unwrap(await api.put<ApiResponse<{ productCreatePolicy: ProductCreatePolicy }>>(`${BASE}/policy`, { productCreatePolicy })).productCreatePolicy,
    onSuccess: () => qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.policy() }),
  });
}

// ----------------------------------------------------------------------------- trading partners

export function useTradingPartners(enabled = true) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.partners(),
    queryFn: async () => unwrap(await api.get<ApiResponse<TradingPartner[]>>(`${BASE}/partners`)),
    enabled,
  });
}

export interface RegisterTradingPartnerForm {
  partnerTenantId: string;
  partnerName: string;
  partnerReference: string;
  publicKey: string;
  keyAlgorithm: 'Ed25519';
  keyVersion: number;
  allowInbound: boolean;
  allowOutbound: boolean;
  autoCreateProducts: boolean;
}

export function useRegisterTradingPartner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: RegisterTradingPartnerForm) => unwrap(await api.post<ApiResponse<TradingPartner>>(`${BASE}/partners`, input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.partners() }),
  });
}

export function useUpdateTradingPartner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ partnerId, ...patch }: { partnerId: string; partnerName?: string; allowInbound?: boolean; allowOutbound?: boolean; autoCreateProducts?: boolean }) =>
      unwrap(await api.patch<ApiResponse<TradingPartner>>(`${BASE}/partners/${partnerId}`, patch)),
    onSuccess: () => qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.partners() }),
  });
}

export function useRotateTradingPartnerKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ partnerId, ...body }: { partnerId: string; publicKey: string; keyVersion: number; reason: string }) =>
      unwrap(await api.post<ApiResponse<TradingPartner>>(`${BASE}/partners/${partnerId}/rotate-key`, body)),
    onSuccess: () => qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.partners() }),
  });
}

export function useRevokeTradingPartner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ partnerId, reason }: { partnerId: string; reason: string }) =>
      unwrap(await api.post<ApiResponse<TradingPartner>>(`${BASE}/partners/${partnerId}/revoke`, { reason })),
    onSuccess: () => qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.partners() }),
  });
}

export function usePartnerProductMappings(partnerId: string | null) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.partnerMappings(partnerId ?? ''),
    queryFn: async () => unwrap(await api.get<ApiResponse<ProductMappingRow[]>>(`${BASE}/partners/${partnerId}/product-mappings`)),
    enabled: !!partnerId,
  });
}

export function useDeactivateProductMapping() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (mappingId: string) => unwrap(await api.delete<ApiResponse<{ id: string }>>(`${BASE}/product-mappings/${mappingId}`)),
    onSuccess: () => qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.partners() }),
  });
}

// ----------------------------------------------------------------------------- sender: dispatches

export function usePartnerDispatches(params?: { status?: string; enabled?: boolean }) {
  return useQuery({
    queryKey: [...PARTNER_TRANSFER_KEYS.dispatches(), params?.status ?? 'all'],
    queryFn: async () => unwrap(await api.get<ApiResponse<DispatchDocument[]>>(`${BASE}/dispatches`, { params: params?.status ? { status: params.status } : undefined })),
    enabled: params?.enabled !== false,
  });
}

export function usePartnerDispatch(id: string | null) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.dispatch(id ?? ''),
    queryFn: async () => unwrap(await api.get<ApiResponse<DispatchDocument>>(`${BASE}/dispatches/${id}`)),
    enabled: !!id,
  });
}

function invalidateDispatches(qc: ReturnType<typeof useQueryClient>, id?: string) {
  qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.dispatches() });
  if (id) qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.dispatch(id) });
  // Dispatch consumes lots and posts GL — downstream stock views must refresh.
  qc.invalidateQueries({ queryKey: ['products'] });
  qc.invalidateQueries({ queryKey: ['inventory'] });
}

export function useCreatePartnerDispatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateDispatchInput) => unwrap(await api.post<ApiResponse<DispatchDocument>>(`${BASE}/dispatches`, input)),
    onSuccess: () => invalidateDispatches(qc),
  });
}

export function useUpdatePartnerDispatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id: string; input: CreateDispatchInput }) => unwrap(await api.put<ApiResponse<DispatchDocument>>(`${BASE}/dispatches/${id}`, input)),
    onSuccess: (_d, v) => invalidateDispatches(qc, v.id),
  });
}

export function usePostPartnerDispatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => unwrap(await api.post<ApiResponse<DispatchDocument>>(`${BASE}/dispatches/${id}/dispatch`)),
    onSuccess: (_d, id) => invalidateDispatches(qc, id),
  });
}

export function useCancelPartnerDispatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => unwrap(await api.post<ApiResponse<DispatchDocument>>(`${BASE}/dispatches/${id}/cancel`, { reason })),
    onSuccess: (_d, v) => invalidateDispatches(qc, v.id),
  });
}

/** Fetch the signed package and trigger a `.sptx` download. */
export function useExportPartnerDispatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const res = await api.get<SptxPackage>(`${BASE}/dispatches/${id}/export`);
      const fileName = (res.headers?.['x-sptx-filename'] as string | undefined) ?? `${id}.sptx`;
      const pkg = assertSptxEnvelope(res.data, 'TRANSFER') as SptxPackage;
      downloadSptx(pkg, fileName);
      return { fileName, pkg };
    },
    onSuccess: (_d, id) => invalidateDispatches(qc, id),
  });
}

export function useImportAcknowledgement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (pkg: unknown) => {
      const normalized = assertAcknowledgementPackage(pkg);
      return unwrap(await api.post<ApiResponse<DispatchDocument>>(`${BASE}/dispatches/acknowledgements/import`, { package: normalized }));
    },
    onSuccess: (doc) => invalidateDispatches(qc, doc.id),
  });
}

// ----------------------------------------------------------------------------- receiver: imports

export function usePartnerImports(params?: { status?: string; enabled?: boolean }) {
  return useQuery({
    queryKey: [...PARTNER_TRANSFER_KEYS.imports(), params?.status ?? 'all'],
    queryFn: async () => unwrap(await api.get<ApiResponse<ImportDocument[]>>(`${BASE}/imports`, { params: params?.status ? { status: params.status } : undefined })),
    enabled: params?.enabled !== false,
  });
}

export function usePartnerImport(id: string | null) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.import(id ?? ''),
    queryFn: async () => unwrap(await api.get<ApiResponse<ImportDocument>>(`${BASE}/imports/${id}`)),
    enabled: !!id,
    // Workflow document: its status changes from other screens (GRN finalize, another approver),
    // so re-opening it must always show the server state rather than the 5-minute global cache.
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/** The partner import linked to a GRN (null when the GRN is an ordinary supplier receipt). */
export function usePartnerImportByGoodsReceipt(goodsReceiptId: string | null, enabled = true) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.importByGr(goodsReceiptId ?? ''),
    queryFn: async () => {
      const res = await api.get<ApiResponse<ImportDocument | null>>(`${BASE}/imports/by-goods-receipt/${goodsReceiptId}`);
      return res.data?.data ?? null;
    },
    enabled: enabled && !!goodsReceiptId,
    staleTime: 30_000,
  });
}

export function usePartnerImportEvents(id: string | null) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.importEvents(id ?? ''),
    queryFn: async () => unwrap(await api.get<ApiResponse<ImportEvent[]>>(`${BASE}/imports/${id}/events`)),
    enabled: !!id,
  });
}

export function usePartnerImportReconciliation(id: string | null) {
  return useQuery({
    queryKey: PARTNER_TRANSFER_KEYS.importReconciliation(id ?? ''),
    queryFn: async () => unwrap(await api.get<ApiResponse<ImportReconciliation>>(`${BASE}/imports/${id}/reconciliation`)),
    enabled: !!id,
  });
}

export function useValidatePartnerPackage() {
  return useMutation({
    mutationFn: async (pkg: unknown) => unwrap(await api.post<ApiResponse<ImportPreview>>(`${BASE}/imports/validate`, { package: pkg })),
  });
}

function invalidateImports(qc: ReturnType<typeof useQueryClient>, id?: string, goodsReceiptId?: string | null) {
  qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.imports() });
  if (id) qc.invalidateQueries({ queryKey: PARTNER_TRANSFER_KEYS.import(id) });
  qc.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.lists() });
  if (goodsReceiptId) qc.invalidateQueries({ queryKey: GOODS_RECEIPTS_KEYS.detail(goodsReceiptId) });
  qc.invalidateQueries({ queryKey: ['products'] });
}

export function useImportPartnerPackage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { package: unknown; destinationStoreId?: string | null; fileName?: string | null }) => {
      const res = await api.post<ApiResponse<ImportDocument> & { meta?: { created?: boolean } }>(`${BASE}/imports`, input);
      const doc = unwrap(res);
      return { doc, created: res.data.meta?.created === true };
    },
    onSuccess: ({ doc }) => invalidateImports(qc, doc.id, doc.goodsReceiptId),
  });
}

type LineAction =
  | { action: 'map'; body: { localProductId: string; confirmUomMismatch: boolean } }
  | { action: 'create-product'; body: { name?: string; sku?: string; barcode?: string | null; description?: string | null; category?: string | null; unitOfMeasure?: string; trackExpiry?: boolean; sellingPrice?: number; confirmUomMismatch?: boolean } }
  | { action: 'hold'; body: { reason: string } }
  | { action: 'reject'; body: { reason: string } }
  | { action: 'verify'; body: VerifyLineInput };

export function usePartnerImportLineAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ importId, lineId, ...a }: { importId: string; lineId: string } & LineAction) =>
      unwrap(await api.post<ApiResponse<ImportDocument>>(`${BASE}/imports/${importId}/lines/${lineId}/${a.action}`, a.body)),
    onSuccess: (doc) => invalidateImports(qc, doc.id, doc.goodsReceiptId),
  });
}

export function useDecidePartnerDiscrepancy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ importId, discrepancyId, decision, resolutionNotes }: { importId: string; discrepancyId: string; decision: 'APPROVED' | 'REJECTED'; resolutionNotes?: string | null }) =>
      unwrap(await api.post<ApiResponse<ImportDocument>>(`${BASE}/imports/${importId}/discrepancies/${discrepancyId}/decide`, { decision, resolutionNotes })),
    onSuccess: (doc) => invalidateImports(qc, doc.id, doc.goodsReceiptId),
  });
}

export function useCancelPartnerImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ importId, reason, asRejected }: { importId: string; reason: string; asRejected?: boolean }) =>
      unwrap(await api.post<ApiResponse<ImportDocument>>(`${BASE}/imports/${importId}/${asRejected ? 'reject' : 'cancel'}`, { reason })),
    onSuccess: (doc) => invalidateImports(qc, doc.id, doc.goodsReceiptId),
  });
}

/** Download the signed acknowledgement `.sptx` to hand back to the sender. */
export function useDownloadAcknowledgement() {
  return useMutation({
    mutationFn: async (importId: string) => {
      const res = await api.get<SptxPackage>(`${BASE}/imports/${importId}/acknowledgement`);
      const fileName = (res.headers?.['x-sptx-filename'] as string | undefined) ?? `${importId}-ack.sptx`;
      const pkg = assertSptxEnvelope(res.data, 'ACKNOWLEDGEMENT') as SptxPackage;
      downloadSptx(pkg, fileName);
      return { fileName };
    },
  });
}
