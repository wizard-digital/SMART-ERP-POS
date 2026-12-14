/**
 * Document Intelligence workbench — single page next to Purchase Orders.
 * Import → process → review/correct → save. Design-system native (AdaptivePage).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  DOC_INTELLIGENCE_CLASSIFICATIONS,
  isDocIntReviewBlockingWarning,
  type DocIntelligenceClassification,
  type DocIntelligenceProposedLot,
  type DocIntelligenceState,
  type DocIntelligenceStatus,
} from '@shared/domain/documentIntelligenceSsot';
import { isFinancialSummaryProductCandidate } from '@shared/domain/documentIntelligenceSummarySsot';
import {
  docIntLinePresentation,
  docIntelligenceWorkbench,
  type DocIntWorkbenchAction,
} from '@shared/domain/documentIntelligenceWorkflowSsot';
import {
  detectedLotSignals,
  docIntLotReviewVisibility,
  pickDocumentExpiryWhenProductTracksExpiry,
} from '@shared/domain/documentIntelligenceLotSsot';
import {
  documentLineCommercialSnapshot,
  productCreatePrefillFromDocumentLine,
} from '@shared/domain/documentIntelligenceCommercialSsot';
import documentIntelligenceApi from '../../api/documentIntelligence';
import { toastApiError } from '../../utils/errorHandler';
import { useCanAccess } from '../../components/auth/ProtectedRoute';
import { useSuppliers } from '../../hooks/useSuppliers';
import {
  AdaptivePage,
  AdaptiveToolbar,
  AdaptiveSearch,
  AdaptiveKpiStrip,
  AdaptiveFilterPanel,
  AdaptiveFilterField,
  AdaptiveFilterDoneButton,
  adaptiveFilterControlClass,
} from '../../components/adaptive';
import {
  ADAPTIVE_PAGE_PAD_CLASS,
  ADAPTIVE_TOOLBAR_CARD_CLASS,
  ADAPTIVE_WORKLIST_DENSITY,
  INVENTORY_WORKLIST_TABLE_CLASS,
} from '../../lib/adaptiveDashboard';
import { ResponsiveTableWrapper } from '../../components/ui/ResponsiveTableWrapper';
import { MobileListCard, mobileActionBtnClass } from '../../components/ui/ResponsiveActionBar';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Badge } from '../../components/ui/badge';
import { Alert, AlertDescription } from '../../components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  WorkflowHelpTrigger,
  SupplierSelector,
  ProcurementProductSearch,
  QuickCreateProductModal,
  QuickCreateSupplierModal,
} from '../../components/inventory/shared';
import { cn } from '../../lib/utils';

type MatchCandidate = {
  productId?: string;
  supplierId?: string;
  sku?: string;
  name?: string;
  barcode?: string | null;
  matchedOn?: string;
  score?: number;
  baseUomName?: string | null;
  purchaseUomName?: string | null;
  trackExpiry?: boolean;
};

type LineMatch = {
  sourceLineNumber: number;
  status: string;
  localProductId: string | null;
  matchedOn: string | null;
  reason: string | null;
  uomCompatible: boolean | null;
  candidates: MatchCandidate[];
};

type DocRow = {
  document: {
    id: string;
    originalName: string;
    mimeType: string;
    uploadedAt: string;
  };
  state: {
    status: DocIntelligenceStatus;
    classification: string;
    contentHash: string;
    physicalDuplicateOfDocumentId?: string | null;
    businessFingerprint?: string | null;
    businessDuplicateHints?: Array<{ otherDocumentId: string; note: string }>;
    extraction?: {
      header?: Record<string, unknown>;
      lines?: Array<Record<string, unknown>>;
      warnings?: string[];
      providerId?: string;
      pageCount?: number;
    } | null;
    matching?: {
      matchedAt?: string;
      supplier?: {
        status: string;
        supplierId: string | null;
        reason: string | null;
        candidates: MatchCandidate[];
      } | null;
      lines?: LineMatch[];
    } | null;
    linkedBusiness?: {
      purchaseOrderId?: string | null;
      purchaseOrderNumber?: string | null;
      goodsReceiptId?: string | null;
      goodsReceiptNumber?: string | null;
      preparedAt?: string | null;
      preparedBy?: string | null;
      grPreparedAt?: string | null;
      grPreparedBy?: string | null;
    } | null;
    corrections?: Array<{
      path: string;
      previousValue: unknown;
      newValue: unknown;
      correctedBy: string;
      correctedAt: string;
      reason?: string;
    }>;
    statusHistory?: Array<{
      from: string;
      to: string;
      at: string;
      by?: string | null;
      note?: string | null;
    }>;
    failureReason?: string | null;
  } | null;
};

type DraftBuffer = {
  classifyValue: DocIntelligenceClassification;
  correctPath: string;
  correctValue: string;
  manualSupplierId: string;
  detailTab: 'preview' | 'data' | 'history';
};

type FieldTone = 'Verified' | 'Check' | 'Missing' | 'Corrected';

function fieldToneFromProvenance(
  provenance: Array<Record<string, unknown>> | undefined,
  fieldPath: string,
): FieldTone {
  const hit = provenance?.find((p) => String(p.fieldPath ?? '') === fieldPath);
  const status = String(hit?.validationStatus ?? '');
  if (status === 'VALIDATED' || status === 'EXTRACTED') return 'Verified';
  if (status === 'CORRECTED') return 'Corrected';
  if (status === 'MISSING') return 'Missing';
  if (status === 'WARNED') return 'Check';
  return hit ? 'Check' : 'Missing';
}

function toneClass(tone: FieldTone): string {
  switch (tone) {
    case 'Verified':
      return 'border-emerald-300 text-emerald-800 bg-emerald-50';
    case 'Corrected':
      return 'border-blue-300 text-blue-800 bg-blue-50';
    case 'Check':
      return 'border-amber-300 text-amber-900 bg-amber-50';
    default:
      return 'border-stone-300 text-stone-600 bg-stone-50';
  }
}

const STATUS_META: Record<
  DocIntelligenceStatus | string,
  { label: string; className: string }
> = {
  UPLOADED: { label: 'Uploaded', className: 'bg-stone-100 text-stone-800' },
  QUEUED: { label: 'Queued', className: 'bg-blue-50 text-blue-800' },
  PROCESSING: { label: 'Processing', className: 'bg-blue-100 text-blue-900' },
  EXTRACTED: { label: 'Extracted', className: 'bg-emerald-50 text-emerald-800' },
  NEEDS_REVIEW: { label: 'Needs review', className: 'bg-amber-100 text-amber-900' },
  READY_FOR_ADAPTER: { label: 'Ready', className: 'bg-emerald-100 text-emerald-900' },
  // Reserved — draft PO/GR do not set COMMITTED; authoritative commit only (Inc 5+).
  COMMITTED: { label: 'Committed', className: 'bg-green-100 text-green-900' },
  FAILED: { label: 'Failed', className: 'bg-red-100 text-red-800' },
  CANCELLED: { label: 'Cancelled', className: 'bg-gray-100 text-gray-600' },
};

const CLASSIFICATIONS: readonly DocIntelligenceClassification[] =
  DOC_INTELLIGENCE_CLASSIFICATIONS;

const ACCEPT =
  '.pdf,.csv,.xlsx,.png,.jpg,.jpeg,.tif,.tiff,.xml,.json,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,image/png,image/jpeg,image/tiff';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isUuid(value: string | null | undefined): value is string {
  return !!value && UUID_RE.test(value.trim());
}

const STEPS = ['Import', 'Process', 'Review', 'Prepare'] as const;

function statusLabel(status?: string | null) {
  if (!status) return '—';
  return STATUS_META[status]?.label ?? status;
}

function statusClass(status?: string | null) {
  if (!status) return 'bg-stone-100 text-stone-700';
  return STATUS_META[status]?.className ?? 'bg-stone-100 text-stone-700';
}

function formatClass(c?: string | null) {
  if (!c || c === 'UNKNOWN') return 'Not set';
  return c
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function activeStep(status?: string | null): number {
  switch (status) {
    case 'UPLOADED':
    case 'QUEUED':
      return 1;
    case 'PROCESSING':
      return 1;
    case 'EXTRACTED':
    case 'NEEDS_REVIEW':
    case 'FAILED':
      return 2;
    case 'READY_FOR_ADAPTER':
      return 3;
    case 'COMMITTED':
      return 4; // past Prepare — reserved for post-commit
    default:
      return 0;
  }
}

export default function DocumentIntelligencePage() {
  const canCreatePo = useCanAccess([], ['purchasing.create']);
  const canApprovePo = useCanAccess([], ['purchasing.approve']);
  const canPrepareGr = canCreatePo && canApprovePo;
  const canCreateProduct = useCanAccess([], ['inventory.create']);
  const canCreateSupplier = useCanAccess([], ['suppliers.create']);
  const fileRef = useRef<HTMLInputElement>(null);
  const draftBuffers = useRef<Map<string, DraftBuffer>>(new Map());
  const [items, setItems] = useState<DocRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [statusFilter, setStatusFilter] = useState<DocIntelligenceStatus | ''>('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<DocRow | null>(null);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [detailTab, setDetailTab] = useState<'preview' | 'data' | 'history'>('data');
  const [classifyValue, setClassifyValue] = useState<DocIntelligenceClassification>('UNKNOWN');
  const [correctPath, setCorrectPath] = useState('header.externalDocumentNumber');
  const [correctValue, setCorrectValue] = useState('');
  const [manualSupplierId, setManualSupplierId] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [editingLine, setEditingLine] = useState<number | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [addProductLine, setAddProductLine] = useState<number | null>(null);
  const { data: suppliersData } = useSuppliers({ limit: 200 });
  const supplierRows = (Array.isArray(suppliersData?.data) ? suppliersData.data : []) as Array<{
    id: string;
    name: string;
  }>;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await documentIntelligenceApi.list({
        status: statusFilter || undefined,
        search: search.trim() || undefined,
        limit: 50,
      });
      setItems(data.items ?? []);
    } catch (err) {
      toastApiError(err, 'Failed to load documents');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  // Poll while OCR / extraction is in flight so queued photos leave "Queued".
  useEffect(() => {
    const status = selected?.state?.status;
    if (!selected || (status !== 'QUEUED' && status !== 'PROCESSING' && status !== 'UPLOADED')) {
      return;
    }
    const id = selected.document.id;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const data = await documentIntelligenceApi.get(id);
          await applySelected(data);
        } catch {
          /* keep polling */
        }
      })();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [selected?.document.id, selected?.state?.status]);

  const stats = useMemo(() => {
    const all = items;
    return {
      total: all.length,
      processing: all.filter((r) =>
        ['UPLOADED', 'QUEUED', 'PROCESSING'].includes(r.state?.status ?? ''),
      ).length,
      review: all.filter((r) =>
        ['NEEDS_REVIEW', 'EXTRACTED'].includes(r.state?.status ?? ''),
      ).length,
      ready: all.filter((r) => r.state?.status === 'READY_FOR_ADAPTER').length,
      failed: all.filter((r) => r.state?.status === 'FAILED').length,
    };
  }, [items]);

  const saveDraftBuffer = (docId: string | undefined) => {
    if (!docId) return;
    draftBuffers.current.set(docId, {
      classifyValue,
      correctPath,
      correctValue,
      manualSupplierId,
      detailTab,
    });
  };

  const restoreDraftBuffer = (data: DocRow) => {
    const buf = draftBuffers.current.get(data.document.id);
    setClassifyValue(
      (buf?.classifyValue ??
        (data.state?.classification && data.state.classification !== 'UNKNOWN'
          ? data.state.classification
          : data.state?.extraction?.header?.documentTypeHint) ??
        data.state?.classification ??
        'UNKNOWN') as DocIntelligenceClassification,
    );
    setCorrectPath(buf?.correctPath ?? 'header.externalDocumentNumber');
    setCorrectValue(buf?.correctValue ?? '');
    setManualSupplierId(
      buf?.manualSupplierId ?? data.state?.matching?.supplier?.supplierId ?? '',
    );
    setDetailTab(buf?.detailTab ?? 'data');
  };

  const applySelected = async (data: DocRow) => {
    if (selected?.document.id && selected.document.id !== data.document.id) {
      saveDraftBuffer(selected.document.id);
    }
    setSelected(data);
    restoreDraftBuffer(data);
    await refresh();
  };

  const openDetail = async (id: string) => {
    try {
      if (selected?.document.id && selected.document.id !== id) {
        saveDraftBuffer(selected.document.id);
      }
      const data = (await documentIntelligenceApi.get(id)) as DocRow;
      setSelected(data);
      restoreDraftBuffer(data);
      setMobileShowDetail(true);
      setPreviewLoading(true);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      try {
        const url = await documentIntelligenceApi.fetchPreviewObjectUrl(id);
        setPreviewUrl(url);
      } catch {
        /* preview optional for CSV etc. */
      } finally {
        setPreviewLoading(false);
      }
    } catch (err) {
      toastApiError(err, 'Failed to load document');
    }
  };

  const uploadFiles = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    setUploading(true);
    let ok = 0;
    try {
      for (const file of Array.from(files)) {
        try {
          await documentIntelligenceApi.upload(file);
          ok += 1;
        } catch (err) {
          toast.error(
            err instanceof Error ? `${file.name}: ${err.message}` : `${file.name}: upload failed`,
          );
        }
      }
      if (ok) {
        toast.success(ok === 1 ? 'Document imported' : `${ok} documents imported`);
        await refresh();
      }
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    try {
      await fn();
    } catch (err) {
      toastApiError(err, 'Could not update this document');
    } finally {
      setBusyAction(null);
    }
  };

  const assignSupplier = (supplierId: string) => {
    setManualSupplierId(supplierId);
    if (!selected || !isUuid(supplierId)) return;
    void runAction('set-sup', async () => {
      const data = await documentIntelligenceApi.matchSupplier(selected.document.id, supplierId);
      await applySelected(data);
      toast.success('Supplier set');
    });
  };

  const assignProduct = (sourceLineNumber: number, productId: string) => {
    if (!selected || !isUuid(productId)) {
      toast.error('Choose a product from the list');
      return;
    }
    void runAction(`set-line-${sourceLineNumber}`, async () => {
      const data = await documentIntelligenceApi.matchLine(selected.document.id, {
        sourceLineNumber,
        localProductId: productId,
        saveMapping: true,
      });
      await applySelected(data);
      toast.success('Product set');
    });
  };

  const matching = selected?.state?.matching;
  // Defence-in-depth: never show financial summary chrome as product-match rows (SSOT).
  const lineMatches = (matching?.lines ?? []).filter((l) => {
    const ext = selected?.state?.extraction?.lines?.find(
      (e) => Number(e.sourceLineNumber) === l.sourceLineNumber,
    );
    const desc = String(ext?.description ?? (l as { description?: string }).description ?? '');
    return !isFinancialSummaryProductCandidate({
      description: desc,
      quantity: ext?.quantity ?? null,
      uom: ext?.uom ?? null,
      unitPrice: ext?.unitPrice ?? null,
      lineTotal: ext?.lineTotal ?? null,
    });
  });
  const workbench = selected?.state
    ? docIntelligenceWorkbench(selected.state as DocIntelligenceState)
    : null;
  const allow = (action: DocIntWorkbenchAction) => Boolean(workbench?.actions[action].allowed);
  const stepIdx = activeStep(selected?.state?.status);
  const showListPane = !mobileShowDetail;

  return (
    <div data-docint-page="true">
      <AdaptivePage
        className={ADAPTIVE_PAGE_PAD_CLASS}
        title={
          <span className="inline-flex items-center gap-2">
            Document Intelligence
            <WorkflowHelpTrigger title="Document Intelligence">
              <ul className="space-y-1 text-sm">
                <li>
                  • <strong>Import</strong> supplier quotes, invoices, or price lists (PDF, CSV, Excel,
                  images).
                </li>
                <li>
                  • <strong>Process</strong> extracts text from PDFs and photographs (local OCR).
                </li>
                <li>
                  • <strong>Review</strong> original + extracted fields together; fix matches before saving.
                </li>
                <li>
                  • <strong>Prepare</strong> creates a draft PO and optional draft goods receipt.
                  Corrections are saved as you apply them. Finalize receiving on{' '}
                  <Link className="underline" to="/inventory/goods-receipts">
                    Goods Receipts
                  </Link>
                  . Committed status is reserved for a later business post — not draft prepare.
                </li>
              </ul>
            </WorkflowHelpTrigger>
          </span>
        }
        description="Import supplier documents, review extracted data, prepare a draft PO and draft goods receipt — one workspace"
        densityOverride={ADAPTIVE_WORKLIST_DENSITY}
        toolbarInline
        toolbar={
          <div className={ADAPTIVE_TOOLBAR_CARD_CLASS} data-docint-filters="true">
            <AdaptiveToolbar
              modeOverride="compact"
              actionsBeforeLeading
              leading={
                <AdaptiveSearch
                  value={search}
                  onChange={setSearch}
                  placeholder="Search file name…"
                  label="Search documents"
                  presentationOverride="compact"
                />
              }
              secondaryLabel="Filters"
              secondary={({ close }) => (
                <AdaptiveFilterPanel
                  panelKey="docint"
                  footer={
                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setStatusFilter('');
                          setSearch('');
                          close();
                        }}
                        className="w-full rounded-md border border-stone-200 bg-white px-3 py-2 text-sm font-medium text-stone-700 min-h-[var(--layout-touch-target)] hover:bg-stone-50"
                      >
                        Clear filters
                      </button>
                      <AdaptiveFilterDoneButton onClick={() => close()}>Done</AdaptiveFilterDoneButton>
                    </div>
                  }
                >
                  <AdaptiveFilterField label="Status" htmlFor="docint-status-filter">
                    <select
                      id="docint-status-filter"
                      value={statusFilter}
                      onChange={(e) => {
                        setStatusFilter(e.target.value as DocIntelligenceStatus | '');
                        close();
                      }}
                      className={adaptiveFilterControlClass}
                    >
                      <option value="">All statuses</option>
                      {Object.entries(STATUS_META).map(([key, { label }]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </AdaptiveFilterField>
                </AdaptiveFilterPanel>
              )}
              more={
                <>
                  <button type="button" role="menuitem" onClick={() => void refresh()}>
                    Refresh
                  </button>
                  <Link role="menuitem" to="/inventory/purchase-orders">
                    Back to Purchase Orders
                  </Link>
                </>
              }
            >
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 min-h-[var(--layout-touch-target)] disabled:opacity-60"
                data-docint-primary-cta="true"
              >
                {uploading ? 'Importing…' : 'Import'}
              </button>
              <input
                ref={fileRef}
                type="file"
                className="hidden"
                multiple
                accept={ACCEPT}
                aria-label="Import supplier documents"
                onChange={(e) => void uploadFiles(e.target.files)}
              />
            </AdaptiveToolbar>
          </div>
        }
      >
        <AdaptiveKpiStrip
          className="mb-2"
          items={[
            { id: 'total', label: 'Documents', value: stats.total },
            {
              id: 'processing',
              label: 'Processing',
              value: stats.processing,
              valueClassName: 'text-blue-700',
            },
            {
              id: 'review',
              label: 'Needs review',
              value: stats.review,
              valueClassName: 'text-amber-700',
            },
            {
              id: 'ready',
              label: 'Ready',
              value: stats.ready,
              valueClassName: 'text-emerald-700',
            },
            {
              id: 'failed',
              label: 'Failed',
              value: stats.failed,
              valueClassName: 'text-red-700',
            },
          ]}
        />

        {/* Compact step guide */}
        <div
          className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-stone-600"
          aria-label="Workflow steps"
        >
          {STEPS.map((label, i) => (
            <span key={label} className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  'inline-flex h-6 min-w-[1.5rem] items-center justify-center rounded-full px-2 font-medium',
                  i <= stepIdx
                    ? 'bg-blue-600 text-white'
                    : 'bg-stone-100 text-stone-500 border border-stone-200',
                )}
              >
                {i + 1}
              </span>
              <span className={i <= stepIdx ? 'text-stone-900 font-medium' : ''}>{label}</span>
              {i < STEPS.length - 1 ? <span className="text-stone-300 mx-0.5">→</span> : null}
            </span>
          ))}
        </div>

        {/* Upload drop zone */}
        <div
          className={cn(
            'mb-3 rounded-lg border-2 border-dashed px-4 py-5 text-center transition-colors',
            dragActive ? 'border-blue-500 bg-blue-50' : 'border-stone-200 bg-white hover:border-stone-300',
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            void uploadFiles(e.dataTransfer.files);
          }}
        >
          <p className="text-sm text-stone-600">
            Drag &amp; drop PDF, CSV, Excel, or images here — or use{' '}
            <button
              type="button"
              className="font-medium text-blue-700 underline-offset-2 hover:underline"
              onClick={() => fileRef.current?.click()}
            >
              Import
            </button>
            . Photos and scanned pages are OCR’d locally on the server.
          </p>
        </div>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          {/* Queue / list */}
          <div
            className={cn(
              'min-w-0 rounded-lg border border-stone-200 bg-white overflow-hidden',
              mobileShowDetail ? 'hidden lg:block' : 'block',
            )}
            data-docint-list="true"
          >
            <div className="border-b border-stone-100 px-3 py-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-stone-900">Documents</h2>
              {loading ? <span className="text-xs text-stone-500">Loading…</span> : null}
            </div>

            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-stone-100">
              {!items.length && !loading ? (
                <p className="px-4 py-10 text-center text-sm text-stone-500">
                  No documents yet. Import a supplier file to begin.
                </p>
              ) : (
                items.map((row) => (
                  <MobileListCard key={row.document.id} className="gap-1">
                    <button
                      type="button"
                      className="w-full text-left min-w-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                      onClick={() => void openDetail(row.document.id)}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-stone-900 truncate">
                            {row.document.originalName}
                          </p>
                          <p className="text-xs text-stone-500 mt-0.5">
                            {formatClass(row.state?.classification)}
                          </p>
                        </div>
                        <span
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                            statusClass(row.state?.status),
                          )}
                        >
                          {statusLabel(row.state?.status)}
                        </span>
                      </div>
                    </button>
                  </MobileListCard>
                ))
              )}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block">
              <ResponsiveTableWrapper>
                <table className={cn(INVENTORY_WORKLIST_TABLE_CLASS, 'w-full text-sm')}>
                  <thead className="bg-stone-50 text-left">
                    <tr>
                      <th className="px-3 py-2 font-medium text-stone-600">File</th>
                      <th className="px-3 py-2 font-medium text-stone-600">Status</th>
                      <th className="px-3 py-2 font-medium text-stone-600">Type</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((row) => (
                      <tr
                        key={row.document.id}
                        className={cn(
                          'border-t border-stone-100 cursor-pointer hover:bg-stone-50',
                          selected?.document.id === row.document.id && 'bg-blue-50/60',
                        )}
                        onClick={() => void openDetail(row.document.id)}
                      >
                        <td className="px-3 py-2 truncate max-w-[12rem] font-medium text-stone-900">
                          {row.document.originalName}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={cn(
                              'inline-flex rounded-full px-2 py-0.5 text-xs font-medium',
                              statusClass(row.state?.status),
                            )}
                          >
                            {statusLabel(row.state?.status)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-stone-600 truncate max-w-[8rem]">
                          {formatClass(row.state?.classification)}
                        </td>
                      </tr>
                    ))}
                    {!items.length && !loading ? (
                      <tr>
                        <td colSpan={3} className="px-3 py-10 text-center text-stone-500">
                          No documents yet. Import a supplier file to begin.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </ResponsiveTableWrapper>
            </div>
          </div>

          {/* Detail / review pane */}
          <div
            className={cn(
              'min-w-0 rounded-lg border border-stone-200 bg-white p-3 space-y-3 min-h-[20rem]',
              showListPane && !selected ? 'hidden lg:block' : 'block',
              mobileShowDetail ? 'block' : 'hidden lg:block',
            )}
            data-docint-detail="true"
          >
            {!selected ? (
              <p className="text-sm text-stone-500 py-12 text-center">
                Select a document to preview, review, and correct.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <button
                      type="button"
                      className="lg:hidden mb-2 text-sm text-blue-700 font-medium"
                      onClick={() => setMobileShowDetail(false)}
                    >
                      ← Documents
                    </button>
                    <h2 className="font-semibold text-stone-900 truncate">
                      {selected.document.originalName}
                    </h2>
                    <p className="text-xs text-stone-500 mt-0.5">
                      {statusLabel(selected.state?.status)}
                      {selected.state?.extraction?.providerId
                        ? ` · ${selected.state.extraction.providerId}`
                        : ''}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-xs font-semibold',
                      statusClass(selected.state?.status),
                    )}
                  >
                    {statusLabel(selected.state?.status)}
                  </span>
                </div>

                {selected.state?.failureReason ? (
                  <Alert variant="destructive">
                    <AlertDescription>{selected.state.failureReason}</AlertDescription>
                  </Alert>
                ) : null}

                {!!selected.state?.businessDuplicateHints?.length ||
                selected.state?.physicalDuplicateOfDocumentId ? (
                  <Alert>
                    <AlertDescription>
                      {selected.state.physicalDuplicateOfDocumentId
                        ? 'Same file was uploaded before. '
                        : null}
                      {selected.state.businessDuplicateHints?.map((h) => h.note).join(' · ')}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {selected.state?.linkedBusiness?.purchaseOrderId ||
                selected.state?.linkedBusiness?.goodsReceiptId ? (
                  <Alert>
                    <AlertDescription className="space-y-1">
                      {selected.state.linkedBusiness.purchaseOrderId ? (
                        <div>
                          Draft purchase order{' '}
                          <Link
                            className="font-semibold underline"
                            to="/inventory/purchase-orders"
                          >
                            {selected.state.linkedBusiness.purchaseOrderNumber ??
                              selected.state.linkedBusiness.purchaseOrderId}
                          </Link>
                        </div>
                      ) : null}
                      {selected.state.linkedBusiness.goodsReceiptId ? (
                        <div>
                          Draft goods receipt{' '}
                          <Link
                            className="font-semibold underline"
                            to="/inventory/goods-receipts"
                          >
                            {selected.state.linkedBusiness.goodsReceiptNumber ??
                              selected.state.linkedBusiness.goodsReceiptId}
                          </Link>{' '}
                          — finalize on Goods Receipts when ready.
                        </div>
                      ) : null}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {(selected.state?.extraction?.pageCount ?? 0) > 1 ? (
                  <p className="text-xs text-stone-600">
                    Multi-page document ({selected.state?.extraction?.pageCount} pages). Field
                    page tags appear under extracted fields when available.
                  </p>
                ) : null}

                {/* Actions follow documentIntelligenceWorkbench — one primary next step */}
                <div className="flex flex-wrap gap-2">
                  {workbench?.primary === 'markReady' ? (
                    <Button
                      type="button"
                      size="sm"
                      className="bg-emerald-700 hover:bg-emerald-800"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction('ready', async () => {
                          const data = await documentIntelligenceApi.markReadyForAdapter(
                            selected.document.id,
                          );
                          await applySelected(data);
                          toast.success('Marked ready');
                        })
                      }
                    >
                      Mark ready
                    </Button>
                  ) : null}
                  {workbench?.primary === 'draftPo' && canCreatePo ? (
                    <Button
                      type="button"
                      size="sm"
                      className="bg-emerald-700 hover:bg-emerald-800"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction('draft-po', async () => {
                          const data = (await documentIntelligenceApi.prepareDraftPo(
                            selected.document.id,
                          )) as DocRow & {
                            alreadyPrepared?: boolean;
                            purchaseOrder?: { po?: { poNumber?: string } };
                          };
                          await applySelected(data);
                          const poNum =
                            data.purchaseOrder?.po?.poNumber ??
                            data.state?.linkedBusiness?.purchaseOrderNumber;
                          toast.success(
                            data.alreadyPrepared
                              ? `Draft PO already linked${poNum ? `: ${poNum}` : ''}`
                              : `Draft PO created${poNum ? `: ${poNum}` : ''}`,
                          );
                        })
                      }
                    >
                      Create draft PO
                    </Button>
                  ) : null}
                  {workbench?.primary === 'draftGr' && canPrepareGr ? (
                    <Button
                      type="button"
                      size="sm"
                      className="bg-blue-700 hover:bg-blue-800"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction('draft-gr', async () => {
                          const data = (await documentIntelligenceApi.prepareDraftGr(
                            selected.document.id,
                          )) as DocRow & {
                            alreadyPrepared?: boolean;
                            poSubmitted?: boolean;
                            goodsReceipt?: { gr?: { grNumber?: string }; grNumber?: string };
                          };
                          await applySelected(data);
                          const grNum =
                            data.goodsReceipt?.gr?.grNumber ??
                            data.goodsReceipt?.grNumber ??
                            data.state?.linkedBusiness?.goodsReceiptNumber;
                          toast.success(
                            [
                              data.poSubmitted ? 'PO submitted.' : null,
                              data.alreadyPrepared
                                ? `Draft GR already linked${grNum ? `: ${grNum}` : ''}`
                                : `Draft GR created${grNum ? `: ${grNum}` : ''}`,
                              'Finalize on Goods Receipts.',
                            ]
                              .filter(Boolean)
                              .join(' '),
                          );
                        })
                      }
                    >
                      Prepare goods receipt
                    </Button>
                  ) : null}
                  {allow('retry') ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyAction !== null}
                      className={mobileActionBtnClass}
                      onClick={() =>
                        void runAction('process', async () => {
                          const data = await documentIntelligenceApi.process(selected.document.id);
                          await applySelected(data);
                          toast.success('Processing restarted');
                        })
                      }
                    >
                      Retry processing
                    </Button>
                  ) : null}
                  {allow('rematch') ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction('rematch', async () => {
                          const data = await documentIntelligenceApi.rematch(selected.document.id);
                          await applySelected(data);
                          toast.success('Matches refreshed');
                        })
                      }
                    >
                      Refresh matches
                    </Button>
                  ) : null}
                  {allow('cancel') ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="text-red-700 border-red-200"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction('cancel', async () => {
                          const data = await documentIntelligenceApi.cancel(selected.document.id);
                          await applySelected(data);
                          toast.success('Cancelled');
                        })
                      }
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>

                <Tabs
                  value={detailTab}
                  onValueChange={(v) => setDetailTab(v as typeof detailTab)}
                  className="w-full"
                >
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="preview">Original</TabsTrigger>
                    <TabsTrigger value="data">Review</TabsTrigger>
                    <TabsTrigger value="history">History</TabsTrigger>
                  </TabsList>

                  <TabsContent value="preview" className="mt-3 space-y-2">
                    {previewLoading ? (
                      <p className="text-sm text-stone-500">Loading preview…</p>
                    ) : previewUrl &&
                      (selected.document.mimeType.includes('pdf') ||
                        selected.document.mimeType.startsWith('image/')) ? (
                      selected.document.mimeType.includes('pdf') ? (
                        <iframe
                          title="Document preview"
                          src={previewUrl}
                          className="w-full h-[28rem] rounded-md border border-stone-200 bg-stone-50"
                        />
                      ) : (
                        <img
                          src={previewUrl}
                          alt={selected.document.originalName}
                          className="max-h-[28rem] w-full object-contain rounded-md border border-stone-200 bg-stone-50"
                        />
                      )
                    ) : (
                      <Card>
                        <CardHeader className="py-3">
                          <CardTitle className="text-sm">Extracted preview</CardTitle>
                        </CardHeader>
                        <CardContent>
                          <pre className="text-xs overflow-auto max-h-80 bg-stone-50 rounded-md p-2 border border-stone-100">
                            {JSON.stringify(
                              {
                                header: selected.state?.extraction?.header,
                                lines: selected.state?.extraction?.lines?.slice(0, 30),
                              },
                              null,
                              2,
                            )}
                          </pre>
                        </CardContent>
                      </Card>
                    )}
                  </TabsContent>

                  <TabsContent value="data" className="mt-3 space-y-3">
                    {(() => {
                      const all = selected.state?.extraction?.warnings ?? [];
                      if (!all.length) return null;
                      // Prefer one concise summary; expand details only when needed.
                      const summary =
                        all.find((w) =>
                          /^(Some fields need review\.|Extraction summary:)/i.test(w),
                        ) ?? null;
                      const blocking = all.filter(isDocIntReviewBlockingWarning);
                      const uniqueBlocking = [...new Set(blocking)].filter(
                        (w) => w !== summary,
                      );
                      const shown = summary
                        ? [summary, ...uniqueBlocking.slice(0, 2)]
                        : uniqueBlocking.slice(0, 3);
                      if (!shown.length) return null;
                      return (
                        <Alert>
                          <AlertDescription>{shown.join(' ')}</AlertDescription>
                        </Alert>
                      );
                    })()}

                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowAdvanced((v) => !v)}
                    >
                      {showAdvanced ? 'Hide corrections' : 'Correct type or a field'}
                    </Button>
                    {showAdvanced && allow('correctFields') ? (
                    <div className="space-y-3">
                    {/* Classification */}
                    <div className="space-y-1.5">
                      <Label htmlFor="docint-class">Document type</Label>
                      <p className="text-[11px] text-stone-500">
                        Auto-detected from title, form fields, totals, and line layout. Form labels
                        like Delivery Note on an invoice are not the document type. Correct if
                        wrong.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <select
                          id="docint-class"
                          className={cn(adaptiveFilterControlClass, 'flex-1 min-w-[12rem]')}
                          value={classifyValue}
                          onChange={(e) =>
                            setClassifyValue(e.target.value as DocIntelligenceClassification)
                          }
                        >
                          {CLASSIFICATIONS.map((c) => (
                            <option key={c} value={c}>
                              {formatClass(c)}
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() =>
                            void runAction('classify', async () => {
                              const data = await documentIntelligenceApi.classify(
                                selected.document.id,
                                classifyValue,
                              );
                              await applySelected(data);
                              toast.success('Document type saved');
                            })
                          }
                        >
                          Save type
                        </Button>
                      </div>
                    </div>

                    {/* Header field correction */}
                    <div className="space-y-1.5 rounded-md border border-stone-100 bg-stone-50 p-3">
                      <Label>Correct a field</Label>
                      <Input
                        value={correctPath}
                        onChange={(e) => setCorrectPath(e.target.value)}
                        placeholder="header.externalDocumentNumber"
                        aria-label="Field path"
                      />
                      <Input
                        value={correctValue}
                        onChange={(e) => setCorrectValue(e.target.value)}
                        placeholder="New value"
                        aria-label="New field value"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void runAction('correct', async () => {
                            const data = await documentIntelligenceApi.correct(
                              selected.document.id,
                              correctPath,
                              correctValue,
                            );
                            await applySelected(data);
                            toast.success('Correction saved');
                          })
                        }
                      >
                        Apply correction
                      </Button>
                    </div>
                    </div>
                    ) : null}

                    {/* Supplier */}
                    <section className="space-y-2 rounded-md border border-stone-100 p-3">
                      <h3 className="text-sm font-semibold text-stone-900">Supplier</h3>
                      <p className="text-xs text-stone-600">
                        {(() => {
                          const id = matching?.supplier?.supplierId;
                          const name =
                            supplierRows.find((s) => s.id === id)?.name ||
                            matching?.supplier?.candidates?.find((c) => c.supplierId === id)?.name;
                          if (name) return `Matched: ${name}`;
                          if (matching?.supplier?.status) {
                            return `Status: ${matching.supplier.status.replace(/_/g, ' ').toLowerCase()}`;
                          }
                          return 'Choose the supplier this document belongs to';
                        })()}
                      </p>
                      {matching?.supplier?.reason ? (
                        <p className="text-xs text-amber-800">{matching.supplier.reason}</p>
                      ) : null}
                      {!!matching?.supplier?.candidates?.length && (
                        <ul className="space-y-1">
                          {matching.supplier.candidates.map((c) => (
                            <li
                              key={c.supplierId || c.name}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <span>
                                {c.name}
                                {c.matchedOn ? ` (${c.matchedOn.replace(/_/g, ' ').toLowerCase()})` : ''}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!isUuid(c.supplierId)}
                                onClick={() => {
                                  if (!isUuid(c.supplierId)) {
                                    toast.error('Choose a supplier from the list');
                                    return;
                                  }
                                  assignSupplier(c.supplierId);
                                }}
                              >
                                Select
                              </Button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {allow('editSupplier') ? (
                      <SupplierSelector
                        value={isUuid(manualSupplierId) ? manualSupplierId : ''}
                        onChange={assignSupplier}
                        showLabel={false}
                        required={false}
                        disabled={busyAction !== null}
                      />
                      ) : (
                        <p className="text-xs text-stone-500">Supplier is fixed on the linked purchase order.</p>
                      )}
                      {!matching?.supplier?.supplierId ? (
                        <div className="space-y-1.5">
                          <p className="text-xs font-medium text-amber-900">
                            Supplier not found in your supplier records.
                          </p>
                          {canCreateSupplier ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setShowAddSupplier(true)}
                            >
                              Add new supplier
                            </Button>
                          ) : (
                            <p className="text-[11px] text-stone-500">
                              You need supplier create permission to add one here.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </section>

                    {/* Lines */}
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-stone-900">Line matches</h3>
                      {!lineMatches.length ? (
                        <p className="text-xs text-stone-500">
                          No line items extracted. Try a CSV/Excel file, or a PDF with embedded text.
                        </p>
                      ) : null}
                      {lineMatches.map((line) => {
                        const ext = selected.state?.extraction?.lines?.find(
                          (l) => Number(l.sourceLineNumber) === line.sourceLineNumber,
                        );
                        const lineView = selected.state
                          ? docIntLinePresentation(selected.state as DocIntelligenceState, line)
                          : { productLocked: false, lotsLocked: false, statusLabel: line.status };
                        const uncertain = !lineView.productLocked && !line.localProductId && line.status !== 'SKIPPED';
                        return (
                          <div
                            key={line.sourceLineNumber}
                            className={cn(
                              'rounded-md border p-2.5 text-xs space-y-1.5',
                              uncertain
                                ? 'border-amber-200 bg-amber-50/50'
                                : 'border-stone-100 bg-white',
                            )}
                          >
                            <div className="flex justify-between gap-2">
                              <span className="font-semibold text-stone-900">
                                Line {line.sourceLineNumber}
                                {ext?.description
                                  ? ` · ${String(ext.description).slice(0, 60)}`
                                  : ''}
                              </span>
                              <Badge
                                variant="outline"
                                className={
                                  line.status.startsWith('MATCHED')
                                    ? 'border-emerald-300 text-emerald-800'
                                    : line.status === 'SKIPPED'
                                      ? 'text-stone-500'
                                      : 'border-amber-300 text-amber-900'
                                }
                              >
                                {lineView.statusLabel}
                              </Badge>
                            </div>
                            {uncertain ? (
                              <p className="text-amber-800 font-medium">Needs your decision</p>
                            ) : null}
                            {line.reason ? <p className="text-stone-600">{line.reason}</p> : null}
                            {line.uomCompatible === false ? (
                              <p className="text-red-700">Unit of measure does not match — verify</p>
                            ) : null}
                            {(() => {
                              const commercial = documentLineCommercialSnapshot(
                                (ext ?? {}) as Parameters<typeof documentLineCommercialSnapshot>[0],
                              );
                              const matchedCand = line.localProductId
                                ? line.candidates.find((c) => c.productId === line.localProductId)
                                : null;
                              const erpUom =
                                matchedCand?.purchaseUomName ||
                                matchedCand?.baseUomName ||
                                null;
                              const money = (n: number | null | undefined) =>
                                n == null || Number.isNaN(Number(n))
                                  ? '—'
                                  : Number(n).toLocaleString(undefined, {
                                      minimumFractionDigits: 0,
                                      maximumFractionDigits: 6,
                                    });
                              return (
                                <div
                                  className="rounded border border-stone-100 bg-stone-50/80 p-2 space-y-1"
                                  data-docint-commercial-line={String(line.sourceLineNumber)}
                                >
                                  <p className="text-[11px] font-semibold text-stone-800">
                                    Document values (source document — independent of catalogue match)
                                  </p>
                                  <dl className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-stone-700">
                                    <dt className="text-stone-500">Product</dt>
                                    <dd>
                                      {commercial.description || '—'}
                                      {commercial.packSize ? ` · ${commercial.packSize}` : ''}
                                    </dd>
                                    <dt className="text-stone-500">Match</dt>
                                    <dd>
                                      {matchedCand?.name ||
                                        (line.status === 'SKIPPED'
                                          ? 'Skipped'
                                          : line.status.startsWith('MATCHED')
                                            ? 'Matched'
                                            : 'Missing / needs match')}
                                    </dd>
                                    {commercial.supplierProductCode ? (
                                      <>
                                        <dt className="text-stone-500">Supplier code</dt>
                                        <dd>{commercial.supplierProductCode}</dd>
                                      </>
                                    ) : null}
                                    {commercial.barcode ? (
                                      <>
                                        <dt className="text-stone-500">Barcode</dt>
                                        <dd>{commercial.barcode}</dd>
                                      </>
                                    ) : null}
                                    <dt className="text-stone-500">Qty</dt>
                                    <dd>{commercial.quantity ?? '—'}</dd>
                                    <dt className="text-stone-500">Document UoM</dt>
                                    <dd>{commercial.documentUom || '—'}</dd>
                                    <dt className="text-stone-500">ERP UoM</dt>
                                    <dd>
                                      {erpUom ||
                                        (commercial.documentUom
                                          ? 'Unresolved until matched / Add Product'
                                          : '—')}
                                    </dd>
                                    <dt className="text-stone-500">Unit cost</dt>
                                    <dd>{money(commercial.unitCost)}</dd>
                                    <dt className="text-stone-500">Line total</dt>
                                    <dd>{money(commercial.lineTotal)}</dd>
                                    {commercial.discount != null ? (
                                      <>
                                        <dt className="text-stone-500">Discount</dt>
                                        <dd>{money(commercial.discount)}</dd>
                                      </>
                                    ) : null}
                                    {commercial.taxAmount != null || commercial.taxRate != null ? (
                                      <>
                                        <dt className="text-stone-500">Tax</dt>
                                        <dd>
                                          {commercial.taxRate != null
                                            ? `${commercial.taxRate}%`
                                            : ''}
                                          {commercial.taxAmount != null
                                            ? `${commercial.taxRate != null ? ' · ' : ''}${money(commercial.taxAmount)}`
                                            : ''}
                                        </dd>
                                      </>
                                    ) : null}
                                  </dl>
                                  {commercial.amountDiscrepancy ? (
                                    <p className="text-[11px] text-amber-900 font-medium">
                                      Amount discrepancy: qty × unit cost
                                      {commercial.discount ? ' − discount' : ''} ={' '}
                                      {money(commercial.amountDiscrepancy.expectedLineTotal)} but
                                      document line total is{' '}
                                      {money(commercial.amountDiscrepancy.documentLineTotal)}.
                                      Document totals are preserved for review.
                                    </p>
                                  ) : null}
                                  {!line.localProductId && commercial.unitCost != null ? (
                                    <p className="text-[11px] text-stone-600">
                                      Supplier unit cost is kept even though the product is not in
                                      your catalogue yet.
                                    </p>
                                  ) : null}
                                </div>
                              );
                            })()}
                            <LotReviewBlock
                              extractionLineIndex={
                                selected.state?.extraction?.lines?.findIndex(
                                  (l) => Number(l.sourceLineNumber) === line.sourceLineNumber,
                                ) ?? -1
                              }
                              locked={lineView.lotsLocked}
                              disabled={busyAction !== null || lineView.lotsLocked}
                              supplierProductCode={
                                (ext?.supplierProductCode as string | null | undefined) ?? null
                              }
                              productTracksExpiry={Boolean(
                                (line.localProductId
                                  ? line.candidates.find((c) => c.productId === line.localProductId)
                                  : null
                                )?.trackExpiry,
                              )}
                              documentExpiryAuto={pickDocumentExpiryWhenProductTracksExpiry(
                                (ext ?? {}) as Parameters<
                                  typeof pickDocumentExpiryWhenProductTracksExpiry
                                >[0],
                                Boolean(
                                  (line.localProductId
                                    ? line.candidates.find((c) => c.productId === line.localProductId)
                                    : null
                                  )?.trackExpiry,
                                ),
                              )}
                              lots={(ext?.proposedLots as ReviewLot[] | undefined) ?? []}
                              onSaveLots={(next) =>
                                void runAction(`lots-${line.sourceLineNumber}`, async () => {
                                  const idx =
                                    selected.state?.extraction?.lines?.findIndex(
                                      (l) => Number(l.sourceLineNumber) === line.sourceLineNumber,
                                    ) ?? -1;
                                  if (idx < 0) return;
                                  const data = await documentIntelligenceApi.correct(
                                    selected.document.id,
                                    `lines.${idx}.proposedLots`,
                                    next,
                                    'lot-review',
                                  );
                                  await applySelected(data);
                                  toast.success('Batch / expiry saved for review');
                                })
                              }
                              onAttachPhoto={(file) =>
                                void runAction(`label-${line.sourceLineNumber}`, async () => {
                                  const data = await documentIntelligenceApi.attachLabelPhoto(
                                    selected.document.id,
                                    line.sourceLineNumber,
                                    file,
                                  );
                                  await applySelected(data);
                                  toast.success('Label photo attached — confirm batch/expiry');
                                })
                              }
                            />
                            {!!line.candidates?.length && !lineView.productLocked && editingLine === line.sourceLineNumber && (
                              <ul className="space-y-1">
                                {line.candidates.map((c) => (
                                  <li
                                    key={c.productId}
                                    className="flex justify-between gap-2 items-center"
                                  >
                                    <span>
                                      {c.name} · {c.sku}
                                      {c.score != null
                                        ? ` · ${Math.round(c.score * 100)}%`
                                        : ''}
                                    </span>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={!isUuid(c.productId)}
                                      onClick={() => assignProduct(line.sourceLineNumber, c.productId || '')}
                                    >
                                      Select
                                    </Button>
                                  </li>
                                ))}
                              </ul>
                            )}
                            <div className="pt-1 space-y-2">
                              {lineView.productLocked ? null : editingLine === line.sourceLineNumber || uncertain ? (
                                <>
                              <ProcurementProductSearch
                                supplierId={
                                  isUuid(matching?.supplier?.supplierId)
                                    ? matching.supplier.supplierId
                                    : isUuid(manualSupplierId)
                                      ? manualSupplierId
                                      : undefined
                                }
                                placeholder="Search products to match this line…"
                                disabled={busyAction !== null}
                                onProductSelect={(product) => {
                                  setEditingLine(null);
                                  assignProduct(line.sourceLineNumber, product.id);
                                }}
                              />
                              {uncertain ? (
                                <div className="space-y-1">
                                  <p className="text-xs font-medium text-amber-900">
                                    Product not found in your catalogue.
                                  </p>
                                  {canCreateProduct ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setAddProductLine(line.sourceLineNumber)}
                                    >
                                      Add new product
                                    </Button>
                                  ) : (
                                    <p className="text-[11px] text-stone-500">
                                      You need inventory create permission to add a product here.
                                    </p>
                                  )}
                                </div>
                              ) : null}
                                </>
                              ) : line.localProductId ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setEditingLine(line.sourceLineNumber)}
                                >
                                  Change product
                                </Button>
                              ) : null}
                              {!lineView.productLocked ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  void runAction(`skip-${line.sourceLineNumber}`, async () => {
                                    const data = await documentIntelligenceApi.skipLine(
                                      selected.document.id,
                                      line.sourceLineNumber,
                                    );
                                    await applySelected(data);
                                  })
                                }
                              >
                                Skip
                              </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </section>

                    {/* Header snapshot */}
                    <Card>
                      <CardHeader className="py-2 px-3">
                        <CardTitle className="text-sm">Extracted header</CardTitle>
                      </CardHeader>
                      <CardContent className="px-3 pb-3">
                        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                          {(
                            [
                              [
                                'Document #',
                                'header.externalDocumentNumber',
                                selected.state?.extraction?.header?.externalDocumentNumber,
                              ],
                              [
                                'Supplier ref',
                                'header.supplierReference',
                                selected.state?.extraction?.header?.supplierReference,
                              ],
                              [
                                'Goods receipt',
                                'header.goodsReceiptReference',
                                selected.state?.extraction?.header?.goodsReceiptReference,
                              ],
                              [
                                'Supplier name',
                                'header.supplierName',
                                selected.state?.extraction?.header?.supplierName,
                              ],
                              [
                                'Supplier TIN',
                                'header.taxId',
                                selected.state?.extraction?.header?.taxId,
                              ],
                              [
                                'Currency',
                                'header.currency',
                                selected.state?.extraction?.header?.currency,
                              ],
                              [
                                'Date',
                                'header.documentDate',
                                selected.state?.extraction?.header?.originalDocumentDateText ||
                                  selected.state?.extraction?.header?.documentDate,
                              ],
                              [
                                'Due date',
                                'header.dueDate',
                                selected.state?.extraction?.header?.originalDueDateText ||
                                  selected.state?.extraction?.header?.dueDate,
                              ],
                              ['Subtotal', 'header.subtotal', selected.state?.extraction?.header?.subtotal],
                              ['Total', 'header.total', selected.state?.extraction?.header?.total],
                              [
                                'Amount paid',
                                'header.amountPaid',
                                selected.state?.extraction?.header?.amountPaid,
                              ],
                              [
                                'Balance',
                                'header.outstandingBalance',
                                selected.state?.extraction?.header?.outstandingBalance,
                              ],
                              [
                                'Payment status',
                                'header.paymentStatus',
                                selected.state?.extraction?.header?.paymentStatus,
                              ],
                            ] as const
                          ).map(([k, path, v]) => {
                            const prov = selected.state?.extraction?.header?.provenance as
                              | Array<Record<string, unknown>>
                              | undefined;
                            const tone =
                              v == null || v === ''
                                ? ('Missing' as FieldTone)
                                : fieldToneFromProvenance(prov, path);
                            const page = prov?.find((p) => String(p.fieldPath ?? '') === path)
                              ?.pageNumber;
                            return (
                              <div
                                key={path}
                                className="flex justify-between gap-2 border-b border-stone-50 py-1 items-start"
                              >
                                <dt className="text-stone-500">{k}</dt>
                                <dd className="text-right space-y-0.5">
                                  <div className="font-medium text-stone-900">
                                    {v == null || v === '' ? '—' : String(v)}
                                  </div>
                                  <div className="flex justify-end gap-1 flex-wrap">
                                    <span
                                      className={cn(
                                        'inline-flex rounded-full border px-1.5 py-0 text-[10px] font-semibold',
                                        toneClass(tone),
                                      )}
                                    >
                                      {tone}
                                    </span>
                                    {page != null ? (
                                      <span className="inline-flex rounded-full border border-stone-200 px-1.5 text-[10px] text-stone-600">
                                        p.{String(page)}
                                      </span>
                                    ) : null}
                                  </div>
                                </dd>
                              </div>
                            );
                          })}
                        </dl>
                      </CardContent>
                    </Card>
                  </TabsContent>

                  <TabsContent value="history" className="mt-3 space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-stone-900 mb-1.5">Status timeline</h3>
                      {!selected.state?.statusHistory?.length ? (
                        <p className="text-xs text-stone-500">No status changes recorded.</p>
                      ) : (
                        <ul className="space-y-1.5 text-xs">
                          {[...(selected.state.statusHistory ?? [])].reverse().map((h, i) => (
                            <li
                              key={`${h.at}-${h.to}-${i}`}
                              className="rounded-md border border-stone-100 px-2 py-1.5"
                            >
                              <span className="font-medium text-stone-900">
                                {statusLabel(h.from)} → {statusLabel(h.to)}
                              </span>
                              {h.note ? <span className="text-stone-500"> · {h.note}</span> : null}
                              <div className="text-stone-400 mt-0.5">{h.at}</div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-stone-900 mb-1.5">Corrections</h3>
                      {!selected.state?.corrections?.length ? (
                        <p className="text-xs text-stone-500">No corrections yet.</p>
                      ) : (
                        <ul className="space-y-2 text-xs">
                          {selected.state.corrections.map((c, i) => (
                            <li
                              key={`${c.path}-${c.correctedAt}-${i}`}
                              className="rounded-md border border-stone-100 p-2"
                            >
                              <p className="font-medium text-stone-900">{c.path}</p>
                              <p className="text-stone-600">
                                {String(c.previousValue)} → {String(c.newValue)}
                              </p>
                              <p className="text-stone-400 mt-0.5">
                                {c.correctedAt}
                                {c.reason ? ` · ${c.reason}` : ''}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </TabsContent>
                </Tabs>
              </>
            )}
          </div>
        </div>
      </AdaptivePage>
      {showAddSupplier ? (
        <QuickCreateSupplierModal
          suggestedName={
            typeof selected?.state?.extraction?.header?.supplierName === 'string'
              ? selected.state.extraction.header.supplierName
              : ''
          }
          onClose={() => setShowAddSupplier(false)}
          onCreated={(s) => {
            setShowAddSupplier(false);
            assignSupplier(s.id);
          }}
        />
      ) : null}
      {addProductLine != null ? (
        <QuickCreateProductModal
          {...(() => {
            const line = selected?.state?.extraction?.lines?.find(
              (l) => Number(l.sourceLineNumber) === addProductLine,
            );
            const prefill = productCreatePrefillFromDocumentLine(line);
            return {
              suggestedName: prefill.suggestedName,
              suggestedDescription: prefill.suggestedDescription,
              suggestedBarcode: prefill.suggestedBarcode,
              suggestedSupplierProductCode: prefill.suggestedSupplierProductCode,
              suggestedCostPrice: prefill.suggestedCostPrice,
              suggestedPurchaseUomSymbol: prefill.suggestedPurchaseUomSymbol,
              suggestedTrackExpiry: prefill.suggestedTrackExpiry,
            };
          })()}
          preferredSupplierId={
            isUuid(matching?.supplier?.supplierId) ? matching?.supplier?.supplierId ?? '' : ''
          }
          onClose={() => setAddProductLine(null)}
          onCreated={(p) => {
            const lineNo = addProductLine;
            setAddProductLine(null);
            assignProduct(lineNo, p.id);
          }}
        />
      ) : null}
    </div>
  );
}

type ReviewLot = Partial<DocIntelligenceProposedLot>;

function LotReviewBlock({
  lots,
  disabled,
  locked,
  supplierProductCode,
  productTracksExpiry,
  documentExpiryAuto,
  onSaveLots,
  onAttachPhoto,
}: {
  extractionLineIndex: number;
  lots: ReviewLot[];
  disabled: boolean;
  locked?: boolean;
  supplierProductCode?: string | null;
  /** Matched catalogue product has trackExpiry — system picks document expiry when usable. */
  productTracksExpiry?: boolean;
  documentExpiryAuto?: string | null;
  onSaveLots: (next: ReviewLot[]) => void;
  onAttachPhoto: (file: File) => void;
}) {
  if (locked) return null;
  const [manualEntry, setManualEntry] = useState(false);
  const [draft, setDraft] = useState<ReviewLot[]>(lots);
  const [autoSavedKey, setAutoSavedKey] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const code = (supplierProductCode || '').trim();
    const vis0 = docIntLotReviewVisibility(lots);
    let nextLots = vis0.visibleLots.length ? (vis0.visibleLots as ReviewLot[]) : [...lots];
    // Strip SKU-echo "batch" only when there is no document expiry/MFG evidence.
    // Pharmacy Tally invoices often print the same token as Batch and as ": CODE" — keep it.
    nextLots = nextLots.map((lot) => {
      const batchIsCode = code && String(lot.batchNumber || '').trim() === code;
      const hasLotEvidence = Boolean(
        lot.expiryDate || lot.originalExpiryText || lot.manufacturingDate || lot.originalMfgText,
      );
      if (batchIsCode && !hasLotEvidence) {
        return { ...lot, batchNumber: null };
      }
      return lot;
    });
    // Auto-fill expiry from document when product tracks expiry — not a user input.
    // Never strip a document batch just because it matches supplierProductCode.
    if (productTracksExpiry && documentExpiryAuto) {
      if (!nextLots.length) {
        nextLots = [
          {
            batchNumber: null,
            expiryDate: documentExpiryAuto,
            expiryPrecision: 'DAY',
            originalExpiryText: documentExpiryAuto,
            quantity: null,
            reviewStatus: 'EXTRACTED',
            flags: [],
          },
        ];
      } else {
        nextLots = nextLots.map((lot) => ({
          ...lot,
          expiryDate: lot.expiryDate || documentExpiryAuto,
          expiryPrecision: 'DAY',
          originalExpiryText: lot.originalExpiryText || documentExpiryAuto,
        }));
      }
    } else if (productTracksExpiry && !nextLots.length) {
      nextLots = [
        {
          batchNumber: null,
          expiryDate: '',
          expiryPrecision: 'UNKNOWN',
          originalExpiryText: null,
          quantity: null,
          reviewStatus: 'MISSING',
          flags: ['MISSING_EXPIRY'],
        },
      ];
    }
    setDraft(nextLots);
    const hasDocExpiry = nextLots.some(
      (l) =>
        Boolean(documentExpiryAuto) ||
        (Boolean(l.expiryDate) && l.expiryPrecision === 'DAY') ||
        Boolean(l.originalExpiryText && l.expiryDate),
    );
    if (vis0.visibleLots.length || productTracksExpiry) {
      // Manual entry only when the document truly has no usable expiry.
      setManualEntry(Boolean(productTracksExpiry && !hasDocExpiry && !vis0.visibleLots.length));
    }
  }, [lots, productTracksExpiry, documentExpiryAuto, supplierProductCode]);

  // Persist document-sourced expiry once so draft GR receives it without a manual Save.
  useEffect(() => {
    if (!productTracksExpiry || disabled) return;
    const fromDoc =
      documentExpiryAuto ||
      draft.find((l) => l.expiryDate && l.expiryPrecision === 'DAY')?.expiryDate ||
      null;
    if (!fromDoc) return;
    const key = `${fromDoc}|${draft.map((l) => `${l.batchNumber || ''}:${l.expiryDate || ''}`).join(',')}`;
    if (autoSavedKey === key) return;
    const ready = draft.some((l) => String(l.expiryDate || '').slice(0, 10) === String(fromDoc).slice(0, 10));
    if (!ready) return;
    setAutoSavedKey(key);
    onSaveLots(
      draft.map((l) => ({
        ...l,
        expiryDate: l.expiryDate || fromDoc,
        expiryPrecision: 'DAY' as const,
      })),
    );
  }, [productTracksExpiry, documentExpiryAuto, draft, disabled, autoSavedKey, onSaveLots]);

  const draftHasDocumentExpiry = draft.some(
    (l) =>
      (Boolean(l.expiryDate) && l.expiryPrecision === 'DAY') ||
      Boolean(l.originalExpiryText && l.expiryDate),
  );
  const expiryResolved = Boolean(documentExpiryAuto) || draftHasDocumentExpiry;
  const vis = docIntLotReviewVisibility(draft, {
    // Do not open empty manual fields when the document already supplied values.
    userRequestedManualEntry: manualEntry || Boolean(productTracksExpiry && !expiryResolved),
  });
  const showAutoExpiry = Boolean(productTracksExpiry && expiryResolved);
  const requireExpiryEntry = Boolean(productTracksExpiry && !expiryResolved);
  const rows =
    vis.showManualEntry || vis.showDetectedLots || showAutoExpiry || requireExpiryEntry
      ? draft.length
        ? draft
        : [{ batchNumber: '', expiryDate: documentExpiryAuto || '', quantity: null }]
      : [];

  if (!vis.showDetectedLots && !vis.showManualEntry && !showAutoExpiry && !requireExpiryEntry) {
    return (
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            setManualEntry(true);
            setDraft([{ batchNumber: '', expiryDate: '', quantity: null }]);
          }}
        >
          Add batch details
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => fileRef.current?.click()}
        >
          Attach label photo
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAttachPhoto(f);
            e.target.value = '';
          }}
        />
      </div>
    );
  }

  return (
    <div className="rounded border border-stone-100 bg-stone-50/80 p-2 space-y-1.5" data-docint-lot-review="1">
      <p className="text-[11px] font-semibold text-stone-800">
        Batch / expiry from document (proposed — not received)
      </p>
      {productTracksExpiry && expiryResolved ? (
        <p className="text-[11px] text-emerald-800" data-docint-expiry-auto="1">
          Expiry read from the document
          {documentExpiryAuto ? ` (${documentExpiryAuto})` : ''} — not typed by the user.
        </p>
      ) : null}
      {productTracksExpiry && !expiryResolved ? (
        <p className="text-[11px] text-amber-900" data-docint-expiry-required="1">
          This product tracks expiry (BR-INV-011). No usable expiry was found on this document after
          text and visual scan. Attach a clear label photo so the system can pick it — do not invent a
          date.
        </p>
      ) : null}
      {vis.warning ? <p className="text-[11px] text-amber-800">{vis.warning}</p> : null}
      {rows.map((lot, i) => {
        const sig = detectedLotSignals(lot);
        const code = (supplierProductCode || '').trim();
        const batchValue = String(lot.batchNumber ?? '');
        const showBatch = Boolean(batchValue) || vis.showManualEntry || sig.unreadable;
        const showExpiry = true;
        const showMfg = vis.showManualEntry || sig.hasMfg;
        const showQty = vis.showManualEntry || vis.showQtyPerBatch || lot.quantity != null || requireExpiryEntry;
        const expiryFromDocument = Boolean(
          (productTracksExpiry && documentExpiryAuto) ||
            (lot.expiryDate && lot.expiryPrecision === 'DAY') ||
            Boolean(lot.originalExpiryText && lot.expiryDate),
        );
        const expiryValue = String(
          (productTracksExpiry && documentExpiryAuto) || expiryFromDocument
            ? documentExpiryAuto || lot.expiryDate || lot.originalExpiryText || ''
            : lot.expiryDate ?? lot.originalExpiryText ?? '',
        );
        const expiryMissing = requireExpiryEntry && !expiryFromDocument && !expiryValue.trim();
        return (
          <div key={i} className="grid grid-cols-2 gap-1.5">
            {showBatch ? (
              <Input
                value={batchValue}
                disabled={disabled || Boolean(batchValue && !manualEntry)}
                readOnly={Boolean(batchValue && !manualEntry)}
                placeholder="Batch / lot from document"
                aria-label={`Batch ${i + 1}`}
                title={batchValue && !manualEntry ? 'From document' : undefined}
                onChange={(e) => {
                  if (batchValue && !manualEntry) return;
                  const next = [...rows];
                  next[i] = { ...next[i], batchNumber: e.target.value };
                  setDraft(next);
                }}
              />
            ) : (
              <p className="text-[11px] text-stone-500 self-center">Batch: not on document</p>
            )}
            {showExpiry ? (
              <div className="space-y-0.5">
                {expiryFromDocument ? (
                  <p
                    className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-sm text-emerald-900"
                    data-docint-expiry-input={String(i)}
                    aria-label={`Expiry ${i + 1}`}
                  >
                    Expiry: {expiryValue}
                  </p>
                ) : (
                  <Input
                    type={/^\d{4}-\d{2}-\d{2}$/.test(expiryValue) || !expiryValue ? 'date' : 'text'}
                    value={expiryValue}
                    disabled={disabled}
                    placeholder="Expiry date YYYY-MM-DD"
                    aria-label={`Expiry ${i + 1}`}
                    aria-required={requireExpiryEntry || undefined}
                    data-docint-expiry-input={String(i)}
                    className={expiryMissing ? 'border-red-500' : undefined}
                    title={
                      requireExpiryEntry && expiryMissing
                        ? 'Required — product tracks expiry (BR-INV-011). Use invoice values or optional label photo.'
                        : undefined
                    }
                    onChange={(e) => {
                      const next = [...rows];
                      const v = e.target.value;
                      next[i] = {
                        ...next[i],
                        expiryDate: v,
                        originalExpiryText: v,
                        expiryPrecision: /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'DAY' : next[i].expiryPrecision,
                      };
                      setDraft(next);
                    }}
                  />
                )}
                {expiryMissing ? (
                  <p className="text-[10px] text-red-700">
                    Expiry not found on this document after scan — optional label photo (BR-INV-011)
                  </p>
                ) : null}
              </div>
            ) : null}
            {showMfg ? (
              lot.manufacturingDate || lot.originalMfgText ? (
                <p
                  className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-sm text-emerald-900"
                  aria-label={`Manufacturing ${i + 1}`}
                >
                  Mfg: {lot.manufacturingDate || lot.originalMfgText}
                </p>
              ) : (
                <Input
                  value={lot.manufacturingDate ?? ''}
                  disabled={disabled}
                  placeholder="MFG date"
                  aria-label={`Manufacturing ${i + 1}`}
                  onChange={(e) => {
                    const next = [...rows];
                    next[i] = { ...next[i], manufacturingDate: e.target.value };
                    setDraft(next);
                  }}
                />
              )
            ) : null}
            {showQty ? (
              <Input
                value={lot.quantity != null ? String(lot.quantity) : ''}
                disabled={disabled}
                placeholder="Qty for this batch"
                aria-label={`Batch qty ${i + 1}`}
                onChange={(e) => {
                  const next = [...rows];
                  next[i] = { ...next[i], quantity: e.target.value ? Number(e.target.value) : null };
                  setDraft(next);
                }}
              />
            ) : null}
            {sig.uncertain ||
            (lot.flags ?? []).filter((f) => f !== 'MISSING_BATCH' && f !== 'MISSING_EXPIRY').length ? (
              <p className="col-span-2 text-[10px] text-amber-800">
                {(lot.flags ?? [])
                  .filter((f) => f !== 'MISSING_BATCH' && f !== 'MISSING_EXPIRY')
                  .join(' · ')}
                {lot.sourcePage != null ? ` · page ${lot.sourcePage}` : ''}
              </p>
            ) : lot.sourcePage != null ? (
              <p className="col-span-2 text-[10px] text-stone-500">Page {lot.sourcePage}</p>
            ) : null}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            setManualEntry(true);
            setDraft([...rows, { batchNumber: '', expiryDate: '', quantity: null }]);
          }}
        >
          Add another batch
        </Button>
        <Button type="button" size="sm" disabled={disabled} onClick={() => onSaveLots(draft.length ? draft : rows)}>
          Save
        </Button>
        {!expiryResolved ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => fileRef.current?.click()}
          >
            Attach label photo
          </Button>
        ) : null}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAttachPhoto(f);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}
