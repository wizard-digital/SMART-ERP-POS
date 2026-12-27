/**
 * Document Intelligence API — Increment 1–4
 * (intake / match / draft-PO / draft-GR adapters; no finalizeGR / AP).
 */
import type {
  DocIntelligenceClassification,
  DocIntelligenceStatus,
} from '@shared/domain/documentIntelligenceSsot';
import type {
  DocIntGovernanceAction,
  DocIntGovernanceGate,
  DocIntLifecycleFilter,
  DocIntLifecycleStage,
  DocIntRetentionPolicy,
  DocIntRetentionStatus,
} from '@shared/domain/documentIntelligenceLifecycleSsot';
import apiClient from '../utils/api';
import { getAccessToken } from '../hooks/useTokenRefresh';

export type { DocIntelligenceClassification, DocIntelligenceStatus };

/** Server governance view returned with every document read. */
export interface DocIntGovernanceView {
  stage: DocIntLifecycleStage;
  gates: Record<DocIntGovernanceAction, DocIntGovernanceGate>;
  dependencies: string[];
  retention: DocIntRetentionStatus;
  purgeBlockers: string[] | null;
  policy: DocIntRetentionPolicy & { source: 'TENANT' | 'JURISDICTION_DEFAULT'; warnings: string[] };
}

export interface DocIntelligenceListParams {
  status?: DocIntelligenceStatus;
  classification?: DocIntelligenceClassification;
  lifecycle?: DocIntLifecycleFilter;
  search?: string;
  page?: number;
  limit?: number;
}

export interface DocIntPdfPageText {
  page: number;
  pageCount: number;
  width: number;
  height: number;
  items: Array<{ text: string; x: number; y: number; width: number; height: number }>;
}

const documentIntelligenceApi = {
  async list(params?: DocIntelligenceListParams) {
    const response = await apiClient.get('/document-intelligence', { params });
    return response.data.data;
  },

  async get(id: string) {
    const response = await apiClient.get(`/document-intelligence/${id}`);
    return response.data.data;
  },

  async listProviders() {
    const response = await apiClient.get('/document-intelligence/providers');
    return response.data.data as {
      providers: string[];
      ocrEnabled: boolean;
      externalProvidersEnabled: boolean;
    };
  },

  async upload(file: File, meta?: { revisionOfDocumentId?: string; notes?: string }) {
    const formData = new FormData();
    formData.append('file', file);
    if (meta) formData.append('data', JSON.stringify(meta));
    const response = await apiClient.post('/document-intelligence/upload', formData, {
      timeout: 120000,
      headers: { 'Content-Type': undefined },
    });
    return response.data.data;
  },

  async classify(id: string, classification: DocIntelligenceClassification, reason?: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/classify`, {
      classification,
      reason,
    });
    return response.data.data;
  },

  async correct(id: string, path: string, newValue: unknown, reason?: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/correct`, {
      path,
      newValue,
      reason,
    });
    return response.data.data;
  },

  async process(id: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/process`);
    return response.data.data;
  },

  async cancel(id: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/cancel`, { reason });
    return response.data.data;
  },

  async archive(id: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/archive`, { reason });
    return response.data.data;
  },

  async restore(id: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/restore`, { reason });
    return response.data.data;
  },

  async placeLegalHold(id: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/legal-hold`, { reason });
    return response.data.data;
  },

  async releaseLegalHold(id: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/legal-hold/release`, { reason });
    return response.data.data;
  },

  async extendRetention(id: string, until: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/retention/extend`, { until, reason });
    return response.data.data;
  },

  async overrideDuplicate(id: string, otherDocumentId: string, reason: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/duplicate-override`, {
      otherDocumentId,
      reason,
    });
    return response.data.data;
  },

  async rematch(id: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/rematch`);
    return response.data.data;
  },

  async matchSupplier(id: string, supplierId: string, reason?: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/match-supplier`, {
      supplierId,
      reason,
    });
    return response.data.data;
  },

  async matchLine(
    id: string,
    body: {
      sourceLineNumber: number;
      localProductId: string;
      purchaseUomId?: string | null;
      saveMapping?: boolean;
      supplierProductCode?: string | null;
      approvedDescription?: string | null;
      packSize?: string | null;
      reason?: string;
    },
  ) {
    const response = await apiClient.post(`/document-intelligence/${id}/match-line`, body);
    return response.data.data;
  },

  async attachLabelPhoto(id: string, sourceLineNumber: number, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('sourceLineNumber', String(sourceLineNumber));
    const response = await apiClient.post(`/document-intelligence/${id}/attach-label`, formData, {
      timeout: 120000,
      headers: { 'Content-Type': undefined },
    });
    return response.data.data;
  },

  async skipLine(id: string, sourceLineNumber: number, reason?: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/skip-line`, {
      sourceLineNumber,
      reason,
    });
    return response.data.data;
  },

  async markReadyForAdapter(id: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/ready-for-adapter`);
    return response.data.data;
  },

  async prepareDraftPo(id: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/prepare-draft-po`);
    return response.data.data;
  },

  async prepareDraftGr(id: string) {
    const response = await apiClient.post(`/document-intelligence/${id}/prepare-draft-gr`);
    return response.data.data;
  },

  async listMappings(supplierId: string, includeInactive = false) {
    const response = await apiClient.get('/document-intelligence/mappings', {
      params: { supplierId, includeInactive },
    });
    return response.data.data;
  },

  async approveMapping(body: {
    supplierId: string;
    supplierProductCode: string;
    localProductId: string;
    purchaseUomId?: string | null;
    approvedDescription?: string | null;
    packSize?: string | null;
    notes?: string | null;
  }) {
    const response = await apiClient.post('/document-intelligence/mappings', body);
    return response.data.data;
  },

  /** Authenticated blob URL for original-file preview (revoke when done). */
  async fetchPreviewObjectUrl(id: string): Promise<string> {
    const token = getAccessToken();
    const response = await fetch(`/api/document-intelligence/${id}/file`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      throw new Error('Could not load document preview');
    }
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  },

  async fetchPdfPageText(id: string, page: number): Promise<DocIntPdfPageText> {
    const response = await apiClient.get(`/document-intelligence/${id}/page/${page}/text`);
    return response.data.data;
  },

  /** One PDF page rendered as the table reader read it (regions are drawn on this image). */
  async fetchPdfPageObjectUrl(id: string, page: number): Promise<string> {
    const token = getAccessToken();
    const response = await fetch(`/api/document-intelligence/${id}/page/${page}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      throw new Error(`Could not load page ${page}`);
    }
    return URL.createObjectURL(await response.blob());
  },
};

export default documentIntelligenceApi;