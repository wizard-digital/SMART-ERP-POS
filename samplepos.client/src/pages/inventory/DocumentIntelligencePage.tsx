/**
 * Document Intelligence workbench — single page next to Purchase Orders.
 * Import → process → review/correct → save. Design-system native (AdaptivePage).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { DatePicker } from '@/components/ui/date-picker';
import {
  DOC_INTELLIGENCE_CLASSIFICATIONS,
  docIntDisplayWarnings,
  docIntTotalsMismatch,
  docIntReuseBlockMessage,
  isDocIntReviewBlockingWarning,
  type DocIntelligenceClassification,
  type DocIntelligenceExtractedLine,
  type DocIntelligenceReuseBlock,
  type DocIntelligenceState,
  type DocIntelligenceStatus,
} from '@shared/domain/documentIntelligenceSsot';
import { isFinancialSummaryProductCandidate } from '@shared/domain/documentIntelligenceSummarySsot';
import {
  docIntHeaderDate,
  docIntLotCurrentValue,
  type DocIntSentLot,
} from '@shared/domain/documentIntelligenceLotCorrection';
import { uomNamesCompatible } from '@shared/domain/documentIntelligenceMatchingSsot';
import {
  docIntLinePresentation,
  docIntelligenceWorkbench,
  type DocIntWorkbenchAction,
} from '@shared/domain/documentIntelligenceWorkflowSsot';
import {
  docIntCodeIsBatchNumber,
  productDescriptionConflicts,
  productSuggestionScore,
  reviewProductSuggestions,
} from '@shared/domain/documentIntelligenceProductSuggestions';
import {
  detectedLotSignals,
  docIntLotReviewDraft,
  docIntLotReviewVisibility,
  pickDocumentExpiryWhenProductTracksExpiry,
  proposedLotQuantityAllocation,
} from '@shared/domain/documentIntelligenceLotSsot';
import {
  documentLineCommercialSnapshot,
  productCreatePrefillFromDocumentLine,
} from '@shared/domain/documentIntelligenceCommercialSsot';
import {
  docIntLifecycleStage,
  docIntLifecycleStageLabel,
  type DocIntDuplicateMatch,
  type DocIntLifecycleFilter,
  type DocIntLifecycleState,
} from '@shared/domain/documentIntelligenceLifecycleSsot';
import documentIntelligenceApi, { type DocIntGovernanceView } from '../../api/documentIntelligence';
import {
  DocIntGovernancePanel,
  DocIntLifecycleFilterBar,
  DocIntReasonDialog,
  LIFECYCLE_FILTER_LABEL,
  STAGE_CLASS,
  type ReasonDialogRequest,
} from './DocumentIntelligenceGovernance';
import { toastApiError } from '../../utils/errorHandler';
import { docIntDialogStaleAfter } from './docIntActionErrors';
import { basisLabel, photoLineEvidence, type PhotoField } from './docIntPhotoEvidence';
import { DocIntDocumentViewer, type DocIntSelection } from './DocIntDocumentViewer';
import { DocIntFieldReviewList, DocIntHeaderDateField } from './DocIntFieldReview';
import { docIntFormatValue as money } from './docIntFieldFormat';
import {
  docIntFieldReviews,
  docIntReviewContext,
} from '@shared/domain/documentIntelligenceFieldReview';
import './docIntReview.css';
import { DOCINT_LIST_POLL_MS, docIntListRowProcessing } from './docIntListPolling';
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
import { Alert, AlertDescription } from '../../components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Tabs, TabsContent } from '../../components/ui/tabs';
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
  selectedPurchaseUomId?: string | null;
  candidates: MatchCandidate[];
  suggestions?: MatchCandidate[];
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
      goodsReceivedAt?: string | null;
    } | null;
    reuseBlock?: DocIntelligenceReuseBlock | null;
    duplicateMatches?: DocIntDuplicateMatch[];
    lifecycle?: DocIntLifecycleState | null;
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
  /** Present on single-document reads (not on list rows). */
  governance?: DocIntGovernanceView | null;
  /** Single-document reads: the PDF batch/expiry scan is running in the background. */
  lotScanPending?: boolean;
};

function rowStage(row: DocRow) {
  return row.state ? docIntLifecycleStage(row.state) : 'ACTIVE';
}

/** Archive / purge overlay next to the status (status itself is unchanged by archive). */
function StageChip({ row }: { row: DocRow }) {
  const stage = rowStage(row);
  if (stage !== 'ARCHIVED' && stage !== 'PURGED') return null;
  return (
    <span
      className={cn('ml-1 inline-flex rounded-full px-2 py-0.5 text-xs font-medium', STAGE_CLASS[stage])}
      data-docint-row-stage={stage}
    >
      {docIntLifecycleStageLabel(stage)}
    </span>
  );
}

const EMPTY_LIST_TEXT: Record<DocIntLifecycleFilter, string> = {
  active: 'No documents in progress. Import a supplier file to begin.',
  completed: 'No documents with goods received yet.',
  cancelled: 'No cancelled documents.',
  archived: 'No archived documents.',
  all: 'No documents yet. Import a supplier file to begin.',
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
  // Set only when the linked goods receipt is finalized; draft PO/GR never set it.
  COMMITTED: { label: 'Goods received', className: 'bg-green-100 text-green-900' },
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
      return 4; // goods received on the linked GR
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
  const canGovern = useCanAccess([], ['admin.update']);
  const [lifecycleFilter, setLifecycleFilter] = useState<DocIntLifecycleFilter>('active');
  const [reasonRequest, setReasonRequest] = useState<ReasonDialogRequest | null>(null);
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
  const [highlight, setHighlight] = useState<DocIntSelection | null>(null);
  const [previewOpen, setPreviewOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1280);
  const [previewWidth, setPreviewWidth] = useState(36);
  const [expandedLine, setExpandedLine] = useState<number | null>(null);
  const [lineFilter, setLineFilter] = useState<'all' | 'unmatched' | 'review'>('all');
  const [lineSearch, setLineSearch] = useState('');
  const [documentWarningsOpen, setDocumentWarningsOpen] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [lotEditorLine, setLotEditorLine] = useState<number | null>(null);
  const pressedLineTarget = useRef<{ target: HTMLElement; x: number; y: number } | null>(null);
  const [supplierOpen, setSupplierOpen] = useState(false);
  const [classifyValue, setClassifyValue] = useState<DocIntelligenceClassification>('UNKNOWN');
  const [correctPath, setCorrectPath] = useState('header.externalDocumentNumber');
  const [correctValue, setCorrectValue] = useState('');
  const [manualSupplierId, setManualSupplierId] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [addProductLine, setAddProductLine] = useState<number | null>(null);
  const { data: suppliersData } = useSuppliers({ limit: 200 });
  const supplierRows = (Array.isArray(suppliersData?.data) ? suppliersData.data : []) as Array<{
    id: string;
    name: string;
  }>;

  const listRequest = useRef(0);
  const listInFlight = useRef(0);
  const refresh = useCallback(async (opts?: { silent?: boolean; force?: boolean }) => {
    const silent = opts?.silent === true;
    if (silent && !opts?.force && listInFlight.current !== 0) return;
    const request = ++listRequest.current;
    listInFlight.current = request;
    if (!silent) setLoading(true);
    try {
      const data = await documentIntelligenceApi.list({
        status: statusFilter || undefined,
        lifecycle: lifecycleFilter,
        search: search.trim() || undefined,
        limit: 50,
      });
      // A slower response for an earlier filter must not replace the current list.
      if (request === listRequest.current) setItems(data.items ?? []);
    } catch (err) {
      if (!silent && request === listRequest.current) toastApiError(err, 'Failed to load documents');
    } finally {
      if (listInFlight.current === request) listInFlight.current = 0;
      if (request === listRequest.current) setLoading(false);
    }
  }, [statusFilter, lifecycleFilter, search]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Uploads in the list are still being read: keep their status current until they finish.
  const listProcessing = items.some((r) => docIntListRowProcessing(r.state?.status));
  useEffect(() => {
    if (!listProcessing) return;
    const timer = window.setInterval(() => void refresh({ silent: true }), DOCINT_LIST_POLL_MS);
    return () => window.clearInterval(timer);
  }, [listProcessing, refresh]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  // Poll while OCR / extraction is in flight so queued photos leave "Queued".
  const selectedDocumentId = selected?.document.id;
  const selectedStatus = selected?.state?.status;
  useEffect(() => {
    const status = selectedStatus;
    if (!selectedDocumentId || (status !== 'QUEUED' && status !== 'PROCESSING' && status !== 'UPLOADED')) {
      return;
    }
    const id = selectedDocumentId;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const data = (await documentIntelligenceApi.get(id)) as DocRow;
        if (stopped) return;
        const nextStatus = data.state?.status;
        setSelected((cur) => {
          if (cur?.document.id !== id) return cur;
          // Do not replace a newer state written by an action while this poll was in flight.
          if (!docIntListRowProcessing(cur.state?.status)) return cur;
          return data;
        });
        if (nextStatus !== status) void refreshRef.current({ silent: true });
        if (!docIntListRowProcessing(nextStatus)) {
          if (!draftBuffers.current.has(id)) {
            const classification =
              data.state?.classification && data.state.classification !== 'UNKNOWN'
                ? data.state.classification
                : data.state?.extraction?.header?.documentTypeHint;
            if (classification) {
              setClassifyValue((cur) => (cur === 'UNKNOWN' ? (classification as DocIntelligenceClassification) : cur));
            }
            const supplierId = data.state?.matching?.supplier?.supplierId;
            if (supplierId) setManualSupplierId((cur) => cur || supplierId);
          }
          return;
        }
      } catch {
        /* keep polling */
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), 2500);
    };
    timer = window.setTimeout(() => void poll(), 2500);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [selectedDocumentId, selectedStatus]);

  // Background PDF lot scan: refresh the open document once it finishes (inputs are kept).
  useEffect(() => {
    if (!selected?.lotScanPending) return;
    const id = selected.document.id;
    let stopped = false;
    let inFlight = false;
    const timer = window.setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      void (async () => {
        try {
          const data = (await documentIntelligenceApi.get(id)) as DocRow;
          if (!stopped && !data.lotScanPending) {
            setSelected((cur) => (cur?.document.id === id ? data : cur));
          }
        } catch {
          /* keep polling */
        } finally {
          inFlight = false;
        }
      })();
    }, 10000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [selected?.document.id, selected?.lotScanPending]);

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
    // The selected document is already saved; the list can catch up without blocking the next edit.
    void refreshRef.current({ silent: true, force: true });
  };

  const openRequest = useRef(0);
  const [openingDocument, setOpeningDocument] = useState<string | null>(null);
  const openDetail = async (id: string) => {
    const request = ++openRequest.current;
    setOpeningDocument(id);
    try {
      if (selected?.document.id && selected.document.id !== id) {
        saveDraftBuffer(selected.document.id);
      }
      const data = (await documentIntelligenceApi.get(id)) as DocRow;
      if (request !== openRequest.current) return;
      setSelected(data);
      restoreDraftBuffer(data);
      setHighlight(null);
      setExpandedLine(null);
      setLineFilter('all');
      setLineSearch('');
      setDocumentWarningsOpen(false);
      setLotEditorLine(null);
      setSupplierOpen(false);
      setPreviewOpen(
        window.innerWidth >= 1280 &&
          (data.document.mimeType.includes('pdf') || data.document.mimeType.startsWith('image/')),
      );
      setMobileShowDetail(true);
      setPreviewLoading(true);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setOpeningDocument(null);
      try {
        const url = await documentIntelligenceApi.fetchPreviewObjectUrl(id);
        if (request !== openRequest.current) {
          URL.revokeObjectURL(url);
          return;
        }
        setPreviewUrl(url);
      } catch {
        /* preview optional for CSV etc. */
      } finally {
        if (request === openRequest.current) setPreviewLoading(false);
      }
    } catch (err) {
      if (request === openRequest.current) toastApiError(err, 'Failed to load document');
    } finally {
      if (request === openRequest.current) setOpeningDocument(null);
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
        await refresh({ silent: true, force: true });
      }
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  /** A refused or failed action means the screen may be stale: show the server's current document. */
  const reloadSelected = async (id: string) => {
    try {
      const data = (await documentIntelligenceApi.get(id)) as DocRow;
      setSelected((cur) => (cur?.document.id === id ? data : cur));
    } catch {
      /* the action's own error toast already explains the failure */
    }
    await refresh({ silent: true, force: true });
  };

  const runAction = async (key: string, fn: () => Promise<void>) => {
    const id = selected?.document.id;
    setBusyAction(key);
    try {
      await fn();
    } catch (err) {
      toastApiError(err, 'Could not update this document');
      if (id) await reloadSelected(id);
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

  /** Reason-required lifecycle action; the server re-checks every gate and permission. */
  const askReason = (req: Omit<ReasonDialogRequest, 'run'> & {
    call: (id: string, input: { reason: string; date: string }) => Promise<DocRow>;
    done: string;
  }) => {
    if (!selected) return;
    const id = selected.document.id;
    setReasonRequest({
      ...req,
      run: async (input) => {
        setBusyAction(req.key);
        try {
          const data = await req.call(id, input);
          setReasonRequest(null);
          await applySelected(data);
          toast.success(req.done);
        } catch (err) {
          toastApiError(err, 'Could not update this document');
          if (docIntDialogStaleAfter(err)) setReasonRequest(null);
          await reloadSelected(id);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const governance = selected?.governance ?? null;

  const matching = selected?.state?.matching;
  // Defence-in-depth: never show financial summary chrome as product-match rows (SSOT).
  const lineMatches = (matching?.lines ?? []).filter((l) => {
    const ext = selected?.state?.extraction?.lines?.find(
      (e) => Number(e.sourceLineNumber) === l.sourceLineNumber,
    );
    const desc = String(ext?.description ?? (l as { description?: string }).description ?? '');
    return !isFinancialSummaryProductCandidate({
      description: desc,
      quantity: (ext?.quantity as number | null | undefined) ?? null,
      uom: (ext?.uom as string | null | undefined) ?? null,
      unitPrice: (ext?.unitPrice as number | null | undefined) ?? null,
      lineTotal: (ext?.lineTotal as number | null | undefined) ?? null,
    });
  });
  const workbench = selected?.state
    ? docIntelligenceWorkbench(selected.state as DocIntelligenceState)
    : null;
  const allow = (action: DocIntWorkbenchAction) => Boolean(workbench?.actions[action].allowed);
  const stepIdx = activeStep(selected?.state?.status);
  const reviewing = Boolean(selected && mobileShowDetail);

  // Every extracted line is listed. Financial summary rows are kept separately so they are
  // visible on request without becoming product rows.
  const extractedLines = (selected?.state?.extraction?.lines ?? []) as unknown as DocIntelligenceExtractedLine[];
  const reviewRows = (() => {
    const byNumber = new Map((matching?.lines ?? []).map((l) => [Number(l.sourceLineNumber), l]));
    const rows: Array<{ line: LineMatch; ext: DocIntelligenceExtractedLine | undefined; summary: boolean }> = [];
    for (const ext of extractedLines) {
      const line: LineMatch = byNumber.get(Number(ext.sourceLineNumber)) ?? {
        sourceLineNumber: Number(ext.sourceLineNumber),
        status: 'UNRESOLVED',
        localProductId: null,
        matchedOn: null,
        reason: 'This line has not been matched yet.',
        uomCompatible: null,
        candidates: [],
      };
      rows.push({ line, ext, summary: isFinancialSummaryProductCandidate({
        description: String(ext.description ?? ''),
        quantity: ext.quantity ?? null,
        uom: ext.uom ?? null,
        unitPrice: ext.unitPrice ?? null,
        lineTotal: ext.lineTotal ?? null,
      }) });
    }
    for (const line of lineMatches) {
      if (!extractedLines.some((e) => Number(e.sourceLineNumber) === Number(line.sourceLineNumber))) {
        rows.push({ line, ext: undefined, summary: false });
      }
    }
    return rows.map((row) => {
      const { line, ext } = row;
      const ctx = selected?.state ? docIntReviewContext(selected.state as DocIntelligenceState, line.sourceLineNumber) : {};
      const fields = docIntFieldReviews(ext, ctx);
      const skipped = line.status === 'SKIPPED';
      const unmatched = !skipped && !line.localProductId;
      const unresolved = fields.filter((f) => f.unresolved);
      const lots = ext?.proposedLots ?? [];
      const lotAllocation = lots.length > 1 ? proposedLotQuantityAllocation(ext?.quantity, lots) : null;
      const lotUnbalanced = Boolean(lotAllocation && !lotAllocation.balanced);
      const arithmetic = Boolean(
        ext && documentLineCommercialSnapshot(ext).amountDiscrepancy,
      );
      const historical = Boolean(
        ext?.reviewConfirmed &&
          !ext.fieldVerifications &&
          (selected?.state?.linkedBusiness?.purchaseOrderId ||
            selected?.state?.linkedBusiness?.goodsReceiptId ||
            selected?.state?.status === 'COMMITTED' ||
            selected?.state?.status === 'CANCELLED'),
      );
      const matchedProduct = line.localProductId
        ? line.candidates?.find((c) => c.productId === line.localProductId)
        : undefined;
      const productConflict = Boolean(
        matchedProduct && line.status !== 'MATCHED_MANUAL' &&
        (productDescriptionConflicts(ext?.description, matchedProduct.name).length ||
          (selected?.state?.status !== 'COMMITTED' &&
            (line.matchedOn === 'MAPPING' || line.matchedOn === 'SUPPLIER_CODE') &&
            docIntCodeIsBatchNumber(ext) &&
            productSuggestionScore(ext?.description, matchedProduct.name) < 0.8)),
      );
      const needsReview = !skipped && !historical && (unresolved.length > 0 || lotUnbalanced || arithmetic || productConflict);
      return {
        ...row,
        fields,
        unresolved,
        skipped,
        historical,
        unmatched,
        needsReview,
        attention: !skipped && (unmatched || needsReview),
        lotUnbalanced,
      };
    });
  })();
  const productRows = reviewRows.filter((r) => !r.summary);
  const summaryRows = reviewRows.filter((r) => r.summary);
  const attentionRows = productRows.filter((r) => r.attention);
  const unmatchedCount = productRows.filter((r) => r.unmatched).length;
  const reviewCount = productRows.filter((r) => r.needsReview).length;
  const skippedCount = productRows.filter((r) => r.skipped).length;
  const completeCount = productRows.filter((r) => !r.skipped && !r.attention).length;
  const query = lineSearch.trim().toLowerCase();
  const visibleRows = productRows.filter((r) => {
    if (lineFilter === 'unmatched' && !r.unmatched) return false;
    if (lineFilter === 'review' && !r.needsReview) return false;
    if (!query) return true;
    const { ext, line } = r;
    const matched = line.candidates?.find((c) => c.productId === line.localProductId);
    return [
      String(line.sourceLineNumber),
      ext?.description,
      ext?.supplierProductCode,
      ext?.barcode,
      ext?.sku,
      matched?.name,
      matched?.sku,
      ...(ext?.proposedLots ?? []).map((l) => l.batchNumber),
    ].some((v) => v != null && String(v).toLowerCase().includes(query));
  });

  const showSource = (lineNo: number, field: PhotoField | null = null) => {
    setHighlight((prev) => ({ lineNo, field, seq: (prev?.seq ?? 0) + 1 }));
    setPreviewOpen(true);
    if (detailTab !== 'data') setDetailTab('data');
    if (window.innerWidth < 1024) {
      window.setTimeout(() => {
        document.querySelector('.docint-preview')?.scrollIntoView({ block: 'start' });
      }, 0);
    }
  };

  const openLine = (lineNo: number, field: PhotoField | null = null) => {
    setExpandedLine(lineNo);
    if (window.innerWidth < 1024) {
      // Keep the matching controls beside the selected line. The user can open
      // the original document separately, and it will show this selection.
      setHighlight((prev) => ({ lineNo, field, seq: (prev?.seq ?? 0) + 1 }));
      if (detailTab !== 'data') setDetailTab('data');
    } else {
      showSource(lineNo, field);
    }
    window.setTimeout(() => {
      const row = document.getElementById(`docint-line-${lineNo}`);
      row?.scrollIntoView({ block: 'nearest' });
      if (window.innerWidth < 1024) {
        document.querySelector(`[data-docint-expanded="${lineNo}"] [data-docint-matching]`)
          ?.scrollIntoView({ block: 'nearest' });
        row?.scrollIntoView({ block: 'nearest' });
      }
    }, 0);
  };

  const goToAttention = (direction: 1 | -1) => {
    if (!attentionRows.length) return;
    const current = expandedLine ?? highlight?.lineNo ?? null;
    const order = productRows.map((r) => r.line.sourceLineNumber);
    const currentIndex = current == null ? -1 : order.indexOf(current);
    let target: (typeof attentionRows)[number] | undefined;
    if (direction === 1) {
      target =
        attentionRows.find((r) => order.indexOf(r.line.sourceLineNumber) > currentIndex) ??
        attentionRows[0];
    } else {
      target =
        [...attentionRows].reverse().find((r) => currentIndex < 0 || order.indexOf(r.line.sourceLineNumber) < currentIndex) ??
        attentionRows[attentionRows.length - 1];
    }
    if (!target) return;
    if (!visibleRows.includes(target)) {
      setLineFilter('all');
      setLineSearch('');
    }
    const firstField = target.unresolved[0]?.field ?? null;
    openLine(target.line.sourceLineNumber, firstField);
  };

  const governanceNeedsAttention = Boolean(
    governance &&
      (governance.stage === 'ARCHIVED' ||
        governance.stage === 'PURGED' ||
        governance.stage === 'CANCELLED' ||
        selected?.state?.lifecycle?.legalHold ||
        (selected?.state?.duplicateMatches?.length ?? 0) > 0),
  );
  const governancePanel = governance && selected?.state ? (
                  <DocIntGovernancePanel
                    governance={governance}
                    lifecycle={selected!.state.lifecycle}
                    duplicateMatches={selected!.state.duplicateMatches ?? []}
                    reuseBlock={selected!.state.reuseBlock}
                    canGovern={canGovern}
                    busy={busyAction !== null}
                    onOpenDocument={(id) => void openDetail(id)}
                    onArchive={() =>
                      askReason({
                        key: 'archive',
                        title: 'Archive document',
                        description:
                          'Removes it from the daily lists. The file, extracted data and history are kept and it can be restored.',
                        confirmLabel: 'Archive',
                        call: (id, { reason }) => documentIntelligenceApi.archive(id, reason),
                        done: 'Archived',
                      })
                    }
                    onRestore={() =>
                      askReason({
                        key: 'restore',
                        title: 'Restore document',
                        description: `${governance.gates.restore.reason} It stays read-only for processing.`,
                        confirmLabel: 'Restore',
                        call: (id, { reason }) => documentIntelligenceApi.restore(id, reason),
                        done: 'Restored',
                      })
                    }
                    onPlaceHold={() =>
                      askReason({
                        key: 'hold',
                        title: 'Place legal hold',
                        description: 'The document cannot be purged while the hold is in place.',
                        confirmLabel: 'Place hold',
                        call: (id, { reason }) => documentIntelligenceApi.placeLegalHold(id, reason),
                        done: 'Legal hold placed',
                      })
                    }
                    onReleaseHold={() =>
                      askReason({
                        key: 'release-hold',
                        title: 'Release legal hold',
                        description: 'Normal retention applies again after release.',
                        confirmLabel: 'Release hold',
                        call: (id, { reason }) => documentIntelligenceApi.releaseLegalHold(id, reason),
                        done: 'Legal hold released',
                      })
                    }
                    onExtend={() =>
                      askReason({
                        key: 'extend',
                        title: 'Extend retention',
                        description: 'Retention can only be lengthened, never shortened.',
                        confirmLabel: 'Extend',
                        withDate: { label: 'Keep until', min: governance.retention.expiresOn },
                        call: (id, { reason, date }) => documentIntelligenceApi.extendRetention(id, date, reason),
                        done: 'Retention extended',
                      })
                    }
                    onOverrideDuplicate={(otherId) =>
                      askReason({
                        key: 'duplicate-override',
                        title: 'Confirm this is a different invoice',
                        description:
                          'Only for a probable match you have checked against the other upload. Exact copies and confirmed same invoices cannot be overridden.',
                        confirmLabel: 'Confirm different invoice',
                        call: (id, { reason }) => documentIntelligenceApi.overrideDuplicate(id, otherId, reason),
                        done: 'Recorded — this upload can be used',
                      })
                    }
                  />
  ) : null;

  const clampPreview = (n: number) => Math.min(60, Math.max(22, n));

  return (
    <div data-docint-page="true" data-docint-reviewing={reviewing ? 'true' : 'false'}>
      <AdaptivePage
        className={reviewing ? 'docint-review-page' : ADAPTIVE_PAGE_PAD_CLASS}
        hideTitle={reviewing}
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
        toolbar={reviewing ? undefined : (
          <div className={ADAPTIVE_TOOLBAR_CARD_CLASS} data-docint-filters="true">
            <AdaptiveToolbar
              modeOverride="compact"
              actionsBeforeLeading
              leading={
                <AdaptiveSearch
                  value={search}
                  onChange={setSearch}
                  placeholder="Search file, invoice no. or supplier…"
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
        )}
      >
        {!reviewing ? (<>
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

        </>) : null}

        <div className="grid min-w-0 gap-3">
          {/* Queue / list */}
          <div
            className={cn(
              'min-w-0 rounded-lg border border-stone-200 bg-white overflow-hidden',
              reviewing ? 'hidden' : 'block',
            )}
            data-docint-list="true"
          >
            <div className="border-b border-stone-100 px-3 py-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-stone-900">
                Documents · {LIFECYCLE_FILTER_LABEL[lifecycleFilter]}
              </h2>
              {openingDocument ? (
                <span className="text-xs text-stone-500" role="status">Opening document…</span>
              ) : loading ? (
                <span className="text-xs text-stone-500" role="status">Loading…</span>
              ) : null}
            </div>
            <DocIntLifecycleFilterBar value={lifecycleFilter} onChange={setLifecycleFilter} />

            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-stone-100">
              {!items.length && !loading ? (
                <p className="px-4 py-10 text-center text-sm text-stone-500">
                  {EMPTY_LIST_TEXT[lifecycleFilter]}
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
                        <StageChip row={row} />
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
                          <StageChip row={row} />
                        </td>
                        <td className="px-3 py-2 text-stone-600 truncate max-w-[8rem]">
                          {formatClass(row.state?.classification)}
                        </td>
                      </tr>
                    ))}
                    {!items.length && !loading ? (
                      <tr>
                        <td colSpan={3} className="px-3 py-10 text-center text-stone-500">
                          {EMPTY_LIST_TEXT[lifecycleFilter]}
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
              'min-w-0 bg-white space-y-2',
              reviewing ? 'block' : 'hidden',
            )}
            data-docint-detail="true"
          >
            {!selected ? (
              <p className="text-sm text-stone-500 py-12 text-center">
                Select a document to preview, review, and correct.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-2" data-docint-review-header>
                  <div className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      className="mr-2 shrink-0 whitespace-nowrap text-sm text-blue-700 font-medium sm:mr-3"
                      onClick={() => {
                        openRequest.current += 1;
                        setOpeningDocument(null);
                        setPreviewLoading(false);
                        saveDraftBuffer(selected.document.id);
                        setMobileShowDetail(false);
                        void refresh({ silent: true, force: true });
                      }}
                    >
                      ← Documents
                    </button>
                    <h2 className="min-w-0 font-semibold text-stone-900 truncate" title={selected.document.originalName}>
                      {selected.document.originalName}
                    </h2>
                    <span className={cn('ml-2 shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold', statusClass(selected.state?.status))}>
                      {statusLabel(selected.state?.status)}
                    </span>
                  </div>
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
                  <button
                    type="button"
                    className="inline-flex h-9 items-center rounded-md border border-stone-200 bg-white px-3 text-sm text-stone-700 hover:bg-stone-50"
                    aria-pressed={detailTab === 'history'}
                    onClick={() => setDetailTab(detailTab === 'history' ? 'data' : 'history')}
                  >
                    {detailTab === 'history' ? 'Back to review' : 'History'}
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-9 items-center rounded-md border border-stone-200 bg-white px-3 text-sm text-stone-700 hover:bg-stone-50"
                    aria-pressed={previewOpen}
                    onClick={() => setPreviewOpen((v) => !v)}
                  >
                    {previewOpen ? 'Hide original' : 'Show original'}
                  </button>
                  <details key={`${selected.document.id}:${reviewing}`} className="relative docint-menu">
                    <summary className="inline-flex h-9 cursor-pointer list-none items-center rounded-md border border-stone-200 bg-white px-3 text-sm text-stone-700 hover:bg-stone-50">
                      Document options
                    </summary>
                    <div className="absolute right-0 z-30 mt-1 w-80 max-w-[90vw] space-y-2 rounded-md border border-stone-200 bg-white p-3 shadow-lg">
                      <div className="flex flex-wrap gap-2">
                  {allow('retry') ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busyAction !== null || selected.state?.status === 'PROCESSING'}
                      title={selected.state?.status === 'PROCESSING' ? 'This document is already being processed' : undefined}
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
                      data-docint-cancel
                      onClick={() =>
                        askReason({
                          key: 'cancel',
                          title: 'Cancel document',
                          description:
                            'Cancellation is final — the document cannot be edited or reopened. The file and history are kept.',
                          confirmLabel: 'Cancel document',
                          destructive: true,
                          call: (id, { reason }) => documentIntelligenceApi.cancel(id, reason),
                          done: 'Cancelled',
                        })
                      }
                    >
                      Cancel
                    </Button>
                  ) : null}

                      </div>
{!governanceNeedsAttention ? governancePanel : null}


                    </div>
                  </details>
                </div>

                </div>

                {governanceNeedsAttention ? (
                  governance?.stage === 'ACTIVE' && !selected.state?.lifecycle?.legalHold ? (
                    <details className="border-l-2 border-amber-400 bg-amber-50/60 px-3 py-1 text-xs text-amber-950">
                      <summary className="cursor-pointer">
                        {selected.state?.duplicateMatches?.length} possible duplicate {(selected.state?.duplicateMatches?.length ?? 0) === 1 ? 'document' : 'documents'}
                        {selected.state?.duplicateMatches?.some((d) => d.otherInUse) ? ' · Another copy is already on a purchase order or goods receipt' : ''}
                      </summary>
                      <div className="mt-2">{governancePanel}</div>
                    </details>
                  ) : (
                    <div className="docint-governance-alert">{governancePanel}</div>
                  )
                ) : null}

                {selected.state?.failureReason ? (
                  <Alert variant="destructive">
                    <AlertDescription>{selected.state.failureReason}</AlertDescription>
                  </Alert>
                ) : null}

                {docIntListRowProcessing(selected.state?.status) && selected.state?.extraction ? (
                  <p className="text-xs text-blue-900" role="status">
                    Reading this document again. The previous extraction remains visible until the new result is ready.
                  </p>
                ) : null}

                {selected.lotScanPending ? (
                  <Alert data-docint-lot-scan-pending>
                    <AlertDescription>
                      Reading batch and expiry details from the PDF pages. This can take a few
                      minutes; the lines update here when it finishes.
                    </AlertDescription>
                  </Alert>
                ) : null}

                {selected.state?.reuseBlock &&
                !selected.state.linkedBusiness?.purchaseOrderId &&
                !selected.state.linkedBusiness?.goodsReceiptId ? (
                  <Alert variant="destructive" data-docint-reuse-blocked>
                    <AlertDescription>
                      {docIntReuseBlockMessage(selected.state.reuseBlock)}
                    </AlertDescription>
                  </Alert>
                ) : !selected.state?.duplicateMatches?.length &&
                  (!!selected.state?.businessDuplicateHints?.length ||
                    selected.state?.physicalDuplicateOfDocumentId) ? (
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
                      {selected.state.linkedBusiness.goodsReceiptId &&
                      selected.state.status === 'COMMITTED' ? (
                        <div data-docint-goods-received>
                          Goods received on{' '}
                          <Link
                            className="font-semibold underline"
                            to="/inventory/goods-receipts"
                          >
                            {selected.state.linkedBusiness.goodsReceiptNumber ??
                              selected.state.linkedBusiness.goodsReceiptId}
                          </Link>{' '}
                          — this document is closed and cannot be used again.
                        </div>
                      ) : selected.state.linkedBusiness.goodsReceiptId ? (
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


                <div className={cn('docint-workspace', previewOpen && 'docint-workspace-split')} ref={workspaceRef}>
                <Tabs
                  value={detailTab === 'preview' ? 'data' : detailTab}
                  onValueChange={(v) => setDetailTab(v as typeof detailTab)}
                  className="docint-review-content"
                >

                  <TabsContent value="data" className="mt-0 space-y-2">
                    <div className={cn('docint-document-summary', docIntListRowProcessing(selected.state?.status) && !selected.state?.extraction && 'hidden')}>
                      <div className="min-w-0">
                        <span className="text-stone-500">Supplier</span>
                        <div className="truncate font-medium text-stone-900">
                          {(() => {
                            const id = matching?.supplier?.supplierId;
                            return supplierRows.find((x) => x.id === id)?.name ||
                              matching?.supplier?.candidates?.find((c) => c.supplierId === id)?.name ||
                              String(selected.state?.extraction?.header?.supplierName || 'Supplier not selected');
                          })()}
                        </div>
                      </div>
                      <div>
                        <span className="text-stone-500">Document #</span>
                        <div className="font-medium text-stone-900">{money(selected.state?.extraction?.header?.externalDocumentNumber)}</div>
                      </div>
                      <DocIntHeaderDateField
                        key={`${selected.document.id}-documentDate`}
                        label="Date"
                        date={docIntHeaderDate(selected.state?.extraction?.header, 'documentDate', selected.state?.corrections)}
                        current={docIntHeaderDate(selected.state?.extraction?.header, 'documentDate', selected.state?.corrections).current}
                        disabled={busyAction !== null || !allow('correctFields')}
                        onSave={async (value) => {
                          let ok = false;
                          await runAction('correct-document-date', async () => {
                            const data = await documentIntelligenceApi.correct(
                              selected.document.id,
                              'header.documentDate',
                              value,
                              'field-correction',
                            );
                            await applySelected(data);
                            ok = true;
                            toast.success('Document date saved');
                          });
                          return ok;
                        }}
                      />
                      {docIntHeaderDate(selected.state?.extraction?.header, 'dueDate', selected.state?.corrections).value ||
                      docIntHeaderDate(selected.state?.extraction?.header, 'dueDate', selected.state?.corrections).corrected ||
                      selected.state?.extraction?.header?.dueDateAmbiguous ? (
                        <DocIntHeaderDateField
                          key={`${selected.document.id}-dueDate`}
                          label="Due date"
                          date={docIntHeaderDate(selected.state?.extraction?.header, 'dueDate', selected.state?.corrections)}
                          current={docIntHeaderDate(selected.state?.extraction?.header, 'dueDate', selected.state?.corrections).current}
                          disabled={busyAction !== null || !allow('correctFields')}
                          onSave={async (value) => {
                            let ok = false;
                            await runAction('correct-due-date', async () => {
                              const data = await documentIntelligenceApi.correct(
                                selected.document.id,
                                'header.dueDate',
                                value,
                                'field-correction',
                              );
                              await applySelected(data);
                              ok = true;
                              toast.success('Due date saved');
                            });
                            return ok;
                          }}
                        />
                      ) : null}
                      <div>
                        <span className="text-stone-500">Total</span>
                        <div className="font-medium text-stone-900 tabular-nums">
                          {selected.state?.extraction?.header?.currency ? String(selected.state.extraction.header.currency) + ' ' : ''}
                          {money(selected.state?.extraction?.header?.total)}
                        </div>
                      </div>
                      {allow('editSupplier') ? (
                      <button
                        type="button"
                        className="ml-auto text-xs font-medium text-blue-700 hover:underline"
                        aria-expanded={supplierOpen || !matching?.supplier?.supplierId}
                        onClick={() => setSupplierOpen((v) => !v)}
                      >
                        {supplierOpen ? 'Hide supplier details' : matching?.supplier?.supplierId ? 'Change supplier' : 'Select supplier'}
                      </button>
                      ) : null}
                    </div>
                    {(supplierOpen || !matching?.supplier?.supplierId) &&
                    !(docIntListRowProcessing(selected.state?.status) && !selected.state?.extraction) ? (
                      <>
                    {/* Supplier */}
                    <section className="docint-supplier flex flex-wrap items-center gap-2 border-b border-stone-200 pb-2">
                      <p className="text-xs text-stone-600">
                        {(() => {
                          const id = matching?.supplier?.supplierId;
                          const name =
                            supplierRows.find((s) => s.id === id)?.name ||
                            matching?.supplier?.candidates?.find((c) => c.supplierId === id)?.name;
                          if (name) return `Matched: ${name}`;
                          if (matching?.supplier?.status === 'AMBIGUOUS') {
                            return 'Multiple suppliers match. Choose the supplier this document belongs to.';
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
                                disabled={!isUuid(c.supplierId) || !allow('editSupplier')}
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
                        <p className="text-xs text-stone-500">{workbench?.actions.editSupplier.reason}</p>
                      )}
                      {!matching?.supplier?.supplierId && allow('editSupplier') ? (
                        <div className="flex flex-wrap items-center gap-2">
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


                      </>
                    ) : null}


                    {/* Lines */}
                    <section className="min-w-0 space-y-2" aria-label="Invoice lines">
                      <div className={cn('docint-line-toolbar', docIntListRowProcessing(selected.state?.status) && !productRows.length && 'hidden')}>
                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter invoice lines">
                          {([
                            ['all', 'All lines', productRows.length],
                            ['unmatched', 'Unmatched', unmatchedCount],
                            ['review', 'Review required', reviewCount],
                          ] as const).map(([key, label, count]) => (
                            <button
                              key={key}
                              type="button"
                              aria-pressed={lineFilter === key}
                              data-docint-filter={key}
                              className={cn('docint-filter', lineFilter === key && 'docint-filter-active')}
                              onClick={() => setLineFilter(key)}
                            >
                              {label} <span className="tabular-nums">{count}</span>
                            </button>
                          ))}
                        </div>
                        <Input
                          type="search"
                          aria-label="Search invoice lines"
                          placeholder="Search products, codes, batches…"
                          value={lineSearch}
                          onChange={(e) => setLineSearch(e.target.value)}
                          className="h-8 min-w-[10rem] flex-1"
                        />
                        <div className="flex items-center gap-1">
                          <Button type="button" size="sm" variant="outline" className="h-8 px-2" disabled={!attentionRows.length} onClick={() => goToAttention(-1)} aria-label="Previous item requiring attention">
                            Previous issue
                          </Button>
                          <Button type="button" size="sm" variant="outline" className="h-8 px-2" disabled={!attentionRows.length} onClick={() => goToAttention(1)} aria-label="Next item requiring attention">
                            Next issue
                          </Button>
                        </div>
                      </div>
                      {(() => {
                        const totals = selected.state ? docIntTotalsMismatch(selected.state as DocIntelligenceState) : null;
                        const other = selected.state
                          ? [...new Set(docIntDisplayWarnings(selected.state as DocIntelligenceState))].filter(
                              (w) => {
                                if (!isDocIntReviewBlockingWarning(w) || w === totals || /^Lines? \d/.test(w)) return false;
                                if (/^Page OCR did not find Batch\/Mfg\/Expiry labels/i.test(w)) {
                                  return productRows.some((r) => !r.skipped && !r.historical &&
                                    r.unresolved.some((f) => f.field === 'batch' || f.field === 'expiry'));
                                }
                                return true;
                              },
                            )
                          : [];
                        const hasIssues = reviewCount > 0 || Boolean(totals) || other.length > 0;
                        return (
                          <div className={cn('text-xs text-stone-600', hasIssues && 'border-l-2 border-amber-400 bg-amber-50/60 px-2 py-1', docIntListRowProcessing(selected.state?.status) && !productRows.length && 'hidden')}>
                            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                              <p data-docint-completion>
                                <strong className="font-semibold text-stone-900">{completeCount} of {productRows.length - skippedCount}</strong> lines ready
                                {skippedCount ? ` · ${skippedCount} skipped` : ''}
                                {visibleRows.length !== productRows.length ? ` · Showing ${visibleRows.length} of ${productRows.length}` : ''}
                              </p>
                              {hasIssues ? (
                                <p className="text-amber-900" data-docint-review-summary data-docint-review-warnings={(totals ? 1 : 0) + other.length}>
                                  {reviewCount > 0
                                    ? 'Some fields require verification against the original document.'
                                    : totals
                                      ? 'The document totals do not match.'
                                      : 'This document has details to review.'}{' '}
                                  <button
                                    type="button"
                                    className="font-medium text-blue-700 underline"
                                    aria-expanded={documentWarningsOpen}
                                    onClick={() => {
                                      const next = !documentWarningsOpen;
                                      setDocumentWarningsOpen(next);
                                      if (next) {
                                        const first = productRows.find((r) => r.needsReview);
                                        if (first) {
                                          setLineFilter('review');
                                          setLineSearch('');
                                          openLine(first.line.sourceLineNumber, first.unresolved[0]?.field ?? null);
                                        }
                                      }
                                    }}
                                  >
                                    {documentWarningsOpen ? 'Hide details' : 'Review details'}
                                  </button>
                                </p>
                              ) : null}
                            </div>
                            {documentWarningsOpen && (totals || other.length) ? (
                              <ul className="mt-1 list-disc pl-4 text-amber-950">
                                {[...(totals ? [totals] : []), ...other].map((w, i) => <li key={i}>{w}</li>)}
                              </ul>
                            ) : null}
                          </div>
                        );
                      })()}

                      {!productRows.length ? (
                        <p className="py-4 text-sm text-stone-500" role="status" data-docint-empty-lines>
                          {selected.state?.status === 'UPLOADED' || selected.state?.status === 'QUEUED'
                            ? 'Waiting to process this document. Product lines will appear here automatically.'
                            : selected.state?.status === 'PROCESSING'
                              ? 'Reading this document. Product lines will appear here automatically.'
                              : selected.state?.status === 'FAILED'
                                ? 'Processing failed. Use Retry processing in Document options to try again.'
                                : selected.state?.status === 'CANCELLED'
                                  ? 'This document was cancelled before any product lines were extracted.'
                                  : ((selected.state?.classification && selected.state.classification !== 'UNKNOWN'
                            ? selected.state.classification
                            : selected.state?.extraction?.header?.documentTypeHint) === 'OTHER'
                            ? 'Not a supplier goods document — there are no product lines to receive.'
                            : 'No line items extracted. Try a CSV/Excel file, or a PDF with embedded text.')}
                        </p>
                      ) : (
                        <ResponsiveTableWrapper className="docint-table-scroll">
                          <table
                            className="docint-lines"
                            data-docint-lines
                            onMouseDownCapture={(e) => {
                              const target = e.target as HTMLElement;
                              pressedLineTarget.current = e.button === 0 && target.closest('.docint-line')
                                ? { target, x: e.clientX, y: e.clientY }
                                : null;
                            }}
                            onClickCapture={(e) => {
                              const pressed = pressedLineTarget.current;
                              pressedLineTarget.current = null;
                              const target = e.target as HTMLElement;
                              // Closing a search dropdown can move the row between mouse down and mouse up.
                              // The browser then sends the click to the common parent of both positions.
                              if (pressed && e.detail !== 0 &&
                                  (target.tagName === 'TBODY' || target === e.currentTarget) &&
                                  pressed.target.isConnected &&
                                  Math.abs(e.clientX - pressed.x) <= 5 &&
                                  Math.abs(e.clientY - pressed.y) <= 5) {
                                e.stopPropagation();
                                pressed.target.dispatchEvent(new MouseEvent('click', {
                                  bubbles: true,
                                  cancelable: true,
                                  detail: e.detail,
                                  clientX: e.clientX,
                                  clientY: e.clientY,
                                }));
                              }
                            }}
                          >
                            <colgroup>
                              <col className="docint-col-no" />
                              <col className="docint-col-description" />
                              <col className="docint-col-match" />
                              <col className="docint-col-qty" />
                              <col className="docint-col-uom" />
                              <col className="docint-col-cost" />
                              <col className="docint-col-amount" />
                              <col className="docint-col-status" />
                              <col className="docint-col-action" />
                            </colgroup>
                            <thead>
                              <tr>
                                <th scope="col">#</th>
                                <th scope="col">Supplier description</th>
                                <th scope="col">ERP product</th>
                                <th scope="col" className="docint-num">Qty</th>
                                <th scope="col">UoM</th>
                                <th scope="col" className="docint-num">Unit cost</th>
                                <th scope="col" className="docint-num">Amount</th>
                                <th scope="col">Status</th>
                                <th scope="col"><span className="sr-only">Actions</span></th>
                              </tr>
                            </thead>
                            <tbody>
                              {!visibleRows.length ? (
                                <tr><td colSpan={9} className="py-6 text-center text-stone-500">
                                  No lines match this filter.{' '}
                                  <button type="button" className="text-blue-700 underline" onClick={() => { setLineFilter('all'); setLineSearch(''); }}>Show all lines</button>
                                </td></tr>
                              ) : null}
                              {productRows.map((row) => {
                                const { line, ext } = row;
                                const lineNo = line.sourceLineNumber;
                                const expanded = expandedLine === lineNo;
                                const visible = visibleRows.includes(row);
                                const lineView = selected.state
                                  ? docIntLinePresentation(selected.state as DocIntelligenceState, line)
                                  : { productLocked: false, lotsLocked: false, statusLabel: line.status };
                                const uncertain = !lineView.productLocked && !line.localProductId && line.status !== 'SKIPPED';
                                const commercial = documentLineCommercialSnapshot(ext ?? {});
                                const matchedCand = line.localProductId
                                  ? line.candidates?.find((c) => c.productId === line.localProductId)
                                  : null;
                                const matchedConflicts = matchedCand && line.status !== 'MATCHED_MANUAL' && !row.skipped
                                  ? [
                                      ...productDescriptionConflicts(ext?.description, matchedCand.name),
                                      ...(selected.state?.status !== 'COMMITTED' &&
                                      (line.matchedOn === 'MAPPING' || line.matchedOn === 'SUPPLIER_CODE') &&
                                      docIntCodeIsBatchNumber(ext) &&
                                      productSuggestionScore(ext?.description, matchedCand.name) < 0.8 &&
                                      !productDescriptionConflicts(ext?.description, matchedCand.name).length
                                        ? ['product name; matched using a batch number']
                                        : []),
                                    ]
                                  : [];
                                const productSuggestions = reviewProductSuggestions<MatchCandidate>(
                                  ext?.description,
                                  matchedConflicts.length
                                    ? { ...line, localProductId: null, candidates: [] }
                                    : line,
                                );
                                const reliable = productSuggestions.candidates.filter((c) => isUuid(c.productId));
                                const suggestion = productSuggestions.suggestion && isUuid(productSuggestions.suggestion.productId)
                                  ? productSuggestions.suggestion
                                  : undefined;
                                const original = (selected.state as unknown as DocIntelligenceState | null)?.originalExtraction?.lines
                                  ?.find((l) => Number(l.sourceLineNumber) === Number(lineNo));
                                const supplierDescription = original?.description ?? ext?.description ?? '';
                                const currentDescription = ext?.description ?? '';
                                const appInvoiceLine = (ext?.raw as { layout?: string } | undefined)?.layout === 'app-invoice';
                                const erpUom = appInvoiceLine && matchedCand
                                  ? line.selectedPurchaseUomId
                                    ? matchedCand.purchaseUomName || matchedCand.baseUomName || null
                                    : !commercial.documentUom ||
                                        (matchedCand.baseUomName && uomNamesCompatible(commercial.documentUom, matchedCand.baseUomName))
                                      ? matchedCand.baseUomName || null
                                      : matchedCand.purchaseUomName && uomNamesCompatible(commercial.documentUom, matchedCand.purchaseUomName)
                                        ? matchedCand.purchaseUomName
                                        : `Check unit (${commercial.documentUom})`
                                  : matchedCand?.purchaseUomName || matchedCand?.baseUomName || null;
                                const valueCell = (field: 'quantity' | 'unit' | 'unitPrice' | 'lineTotal', value: unknown) => {
                                  const f = row.fields.find((x) => x.key === field);
                                  return (
                                    <button
                                      type="button"
                                      className={cn('docint-cell-value', f?.unresolved && !row.historical && 'docint-cell-unresolved')}
                                      title={f?.basis === 'computed' ? 'Calculated from other values on this line' : 'Show on original document'}
                                      data-docint-value={field}
                                      data-docint-basis={f?.basis}
                                    >
                                      <span>{money(value)}</span>
                                      {f?.basis === 'computed' ? <span className="docint-computed">Calculated</span> : null}
                                    </button>
                                  );
                                };
                                const lots = ext?.proposedLots ?? [];
                                const lotSummary = lots
                                  .map((l) => {
                                    const expiry = docIntLotCurrentValue(l, 'expiry');
                                    return [
                                      l.batchNumber ? `Batch ${l.batchNumber}` : null,
                                      expiry ? `Exp. ${expiry}` : null,
                                    ].filter(Boolean).join(' · ');
                                  })
                                  .filter(Boolean);
                                const status = row.skipped
                                  ? 'Skipped'
                                  : row.historical
                                    ? lineView.statusLabel === 'Closed' ? 'Closed' : 'Previously reviewed'
                                    : row.unmatched
                                      ? 'Unmatched'
                                      : row.needsReview
                                        ? 'Review'
                                        : row.fields.length > 0 && row.fields.filter((f) => f.required || f.verified).length > 0 &&
                                            row.fields.every((f) => f.verified || f.leftBlank)
                                          ? 'Verified'
                                          : 'Ready';
                                const skip = () =>
                                  void runAction(`skip-${lineNo}`, async () => {
                                    const data = await documentIntelligenceApi.skipLine(selected.document.id, lineNo);
                                    await applySelected(data);
                                  });
                                const toggle = (field: PhotoField | null = null) => {
                                  setLotEditorLine(null);
                                  if (expanded) {
                                    setExpandedLine(null);
                                  } else {
                                    openLine(lineNo, field ?? row.unresolved[0]?.field ?? 'description');
                                  }
                                };
                                const matchingOpen = !lineView.productLocked && expanded;
                                const evidence = photoLineEvidence(ext);
                                return (
                                  <Fragment key={lineNo}>
                                    <tr
                                      id={`docint-line-${lineNo}`}
                                      hidden={!visible}
                                      data-docint-commercial-line={String(lineNo)}
                                      className={cn('docint-line cursor-pointer', expanded && 'docint-line-selected', row.skipped && 'text-stone-500')}
                                      onClick={(e) => {
                                        const selection = window.getSelection();
                                        if (e.detail !== 0 && selection && !selection.isCollapsed && selection.toString().trim() &&
                                            e.currentTarget.contains(selection.anchorNode)) return;
                                        const target = e.target as HTMLElement;
                                        const fieldEl = target.closest<HTMLElement>('[data-docint-source-field], [data-docint-value]');
                                        const field = (fieldEl?.dataset.docintSourceField || fieldEl?.dataset.docintValue || null) as PhotoField | null;
                                        toggle(field);
                                      }}
                                    >
                                      <td className="tabular-nums text-stone-500">{lineNo}</td>
                                      <td>
                                        <button
                                          type="button"
                                          className="docint-description"
                                          title={currentDescription || undefined}
                                          data-docint-source-field="description"
                                          data-docint-supplier-description
                                        >
                                          {currentDescription || 'Description missing'}
                                        </button>
                                        {lotSummary.length ? (
                                          <button type="button" className="docint-secondary docint-lot-summary" title={lotSummary.join('; ')} data-docint-source-field={lots.some((l) => l.batchNumber) ? 'batch' : 'expiry'}>
                                            {lots.length > 1 ? `${lots.length} batches · ${lotSummary[0]}` : lotSummary[0]}
                                          </button>
                                        ) : null}
                                      </td>
                                      <td>
                                        {line.localProductId ? (
                                          <button
                                            type="button"
                                            className="docint-description"
                                            title={[matchedCand?.name, matchedCand?.sku].filter(Boolean).join(' · ') || undefined}
                                          >
                                            {matchedCand?.name || 'Matched product'}
                                            {matchedConflicts.length ? <span className="block text-xs text-red-700">Differs from invoice</span> : null}
                                          </button>
                                        ) : row.skipped ? (
                                          <span className="text-stone-500">Skipped</span>
                                        ) : productSuggestions.ambiguous ? (
                                          <button type="button" className="docint-description text-left text-amber-800">
                                            {reliable.length} possible matches
                                          </button>
                                        ) : suggestion ? (
                                          <button
                                            type="button"
                                            className="docint-description text-left"
                                            title={`Suggested: ${suggestion.name ?? ''}`}
                                          >
                                            <span className="block truncate">{suggestion.name}</span>
                                            <span className="block text-xs text-amber-800">Suggested</span>
                                          </button>
                                        ) : (
                                          <span className="text-amber-800">No match</span>
                                        )}
                                      </td>
                                      <td className="docint-num">{valueCell('quantity', commercial.quantity)}</td>
                                      <td>{valueCell('unit', commercial.documentUom)}</td>
                                      <td className="docint-num">{valueCell('unitPrice', commercial.unitCost)}</td>
                                      <td className="docint-num">{valueCell('lineTotal', commercial.lineTotal)}</td>
                                      <td>
                                        <span
                                          className={cn('docint-status', row.attention ? 'docint-status-review' : row.skipped || row.historical ? 'docint-status-muted' : 'docint-status-ready')}
                                          title={lineView.statusLabel}
                                          data-docint-line-status
                                        >
                                          {status}
                                        </span>
                                      </td>
                                      <td className="text-right">
                                        <button
                                          type="button"
                                          className="text-xs font-medium text-blue-700 hover:underline"
                                          aria-expanded={expanded}
                                          aria-label={`${expanded ? 'Close' : row.unmatched ? 'Match' : row.needsReview ? 'Review' : 'Details'} line ${lineNo}`}
                                        >
                                          {expanded ? 'Close' : row.unmatched && !lineView.productLocked ? 'Match' : row.needsReview ? 'Review' : 'Details'}
                                        </button>
                                      </td>
                                    </tr>
                                    <tr hidden={!visible || !expanded} className="docint-expanded" data-docint-expanded={lineNo}>
                                      <td colSpan={9}>
                                        <div className="space-y-2 py-1 text-xs">
                                          {expanded ? (
                                            <>
                                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-stone-600">
                                                <span>{lineView.statusLabel}</span>
                                                {original && supplierDescription !== currentDescription && ext?.editedReviewFields?.includes('description') ? (
                                                  <span>Original supplier description: {supplierDescription || '—'}</span>
                                                ) : null}
                                                {commercial.supplierProductCode && !docIntCodeIsBatchNumber(ext) ? <span>Supplier code: <strong className="font-medium text-stone-800">{commercial.supplierProductCode}</strong></span> : null}
                                                {commercial.barcode ? <span>Barcode: {commercial.barcode}</span> : null}
                                                {commercial.packSize ? <span>Pack: {commercial.packSize}</span> : null}
                                                {matchedCand?.sku ? <span>ERP SKU: {matchedCand.sku}</span> : null}
                                                {erpUom ? <span>ERP UoM: {erpUom}</span> : null}
                                                {commercial.discount != null ? <span>Discount: {money(commercial.discount)}</span> : null}
                                                {commercial.taxRate != null || commercial.taxAmount != null ? (
                                                  <span>Tax: {[commercial.taxRate != null ? `${commercial.taxRate}%` : null, commercial.taxAmount != null ? money(commercial.taxAmount) : null].filter(Boolean).join(' · ')}</span>
                                                ) : null}
                                              </div>
                                              {commercial.amountDiscrepancy ? (
                                                <p className="font-medium text-amber-900">
                                                  Quantity × unit cost{commercial.discount ? ' less discount' : ''} is {money(commercial.amountDiscrepancy.expectedLineTotal)},
                                                  but the document amount is {money(commercial.amountDiscrepancy.documentLineTotal)}. Correct the value that is wrong.
                                                </p>
                                              ) : null}
                                              {matchedConflicts.length ? (
                                                <p className="font-medium text-red-700" data-docint-match-conflict={lineNo}>
                                                  The matched product "{matchedCand?.name}" differs from the invoice description "{currentDescription}" ({matchedConflicts.join(', ')}).
                                                </p>
                                              ) : null}
                                              {!lineView.productLocked ? (
                                                <div className="flex flex-wrap items-center gap-2" data-docint-matching={lineNo}>
                                                  {matchingOpen ? (
                                                    <>
                                                      {suggestion ? (
                                                        <Button type="button" size="sm" variant="outline" className="h-8 max-w-full" disabled={busyAction !== null}
                                                          onClick={() => { assignProduct(lineNo, suggestion.productId || ''); }}>
                                                          <span className="truncate">Use {suggestion.name}</span>
                                                        </Button>
                                                      ) : null}
                                                      <div className="min-w-[14rem] flex-1">
                                                        <ProcurementProductSearch
                                                          supplierId={
                                                            isUuid(matching?.supplier?.supplierId)
                                                              ? matching.supplier.supplierId
                                                              : isUuid(manualSupplierId)
                                                                ? manualSupplierId
                                                                : undefined
                                                          }
                                                          placeholder="Search catalogue…"
                                                          disabled={busyAction !== null}
                                                          onProductSelect={(product) => {
                                                            assignProduct(lineNo, product.id);
                                                          }}
                                                        />
                                                      </div>
                                                      {uncertain ? (
                                                        canCreateProduct ? (
                                                          <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setAddProductLine(lineNo)}>
                                                            Add new product
                                                          </Button>
                                                        ) : (
                                                          <span className="text-stone-500">You need inventory create permission to add a product here.</span>
                                                        )
                                                      ) : (
                                                        <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => toggle()}>Close</Button>
                                                      )}
                                                    </>
                                                  ) : null}
                                                  <Button type="button" size="sm" variant="ghost" className="h-8" disabled={busyAction !== null} onClick={skip}>
                                                    Skip
                                                  </Button>
                                                  {matchingOpen && reliable.filter((c) => c.productId !== suggestion?.productId).length ? (
                                                    <div className="flex w-full flex-wrap items-center gap-1">
                                                      <span className="text-stone-500">{productSuggestions.ambiguous ? 'Multiple catalogue products match. Choose the correct SKU:' : 'Other suggestions:'}</span>
                                                      {reliable.filter((c) => c.productId !== suggestion?.productId).map((c) => (
                                                        <Button key={c.productId} type="button" size="sm" variant="outline" className="h-7"
                                                          disabled={busyAction !== null}
                                                          onClick={() => { assignProduct(lineNo, c.productId || ''); }}>
                                                          {c.name}{c.sku ? ` · ${c.sku}` : ''}
                                                        </Button>
                                                      ))}
                                                    </div>
                                                  ) : null}
                                                  {matchingOpen && uncertain && !reliable.length ? (
                                                    <p className="w-full text-stone-600">
                                                      No precise catalogue match. Search the catalogue or add a new product.
                                                    </p>
                                                  ) : null}
                                                  {line.status === 'UOM_INCOMPATIBLE' ? (
                                                    <p className="w-full text-red-700">The document unit does not match the catalogue product unit. Correct the unit or choose another product.</p>
                                                  ) : null}
                                                </div>
                                              ) : null}
                                              {row.unresolved.length > 0 && !row.skipped && !row.historical ? (
                                                <p className="font-medium text-amber-900">Some fields require verification against the original document.</p>
                                              ) : null}
                                              <DocIntFieldReviewList
                                                fields={row.fields}
                                                lineNo={lineNo}
                                                isDisabled={(f) =>
                                                  busyAction !== null ||
                                                  row.skipped ||
                                                  workbench?.phase === 'closed' ||
                                                  (Boolean(selected.state?.reuseBlock) && !allow('correctFields')) ||
                                                  (f.field === 'batch' || f.field === 'expiry' ? lineView.lotsLocked : !allow('correctFields'))
                                                }
                                                onShow={(field) => showSource(lineNo, field)}
                                                onVerify={(f, decision) =>
                                                  void runAction(`verify-${lineNo}-${f.key}`, async () => {
                                                    const data = await documentIntelligenceApi.correct(
                                                      selected.document.id,
                                                      `lineNo.${lineNo}.fieldVerification`,
                                                      { field: f.key, value: f.snapshot, decision },
                                                      'field-checked-against-document',
                                                    );
                                                    await applySelected(data);
                                                  })
                                                }
                                                onCorrect={async (field, value) => {
                                                  let ok = false;
                                                  await runAction(`correct-${lineNo}-${field}`, async () => {
                                                    const data = await documentIntelligenceApi.correct(
                                                      selected.document.id,
                                                      `lineNo.${lineNo}.${field}`,
                                                      value,
                                                      'field-correction',
                                                    );
                                                    await applySelected(data);
                                                    ok = true;
                                                  });
                                                  return ok;
                                                }}
                                                onCorrectLot={async (f, value, expected) => {
                                                  let ok = false;
                                                  await runAction(`correct-${lineNo}-${f.key}`, async () => {
                                                    const data = await documentIntelligenceApi.correct(
                                                      selected.document.id,
                                                      `lineNo.${lineNo}.lotFieldCorrection`,
                                                      {
                                                        field: f.field,
                                                        lotIndex: f.lotIndex ?? 0,
                                                        value,
                                                        expected,
                                                      },
                                                      'field-correction',
                                                    );
                                                    await applySelected(data);
                                                    ok = true;
                                                    toast.success(`${f.label} saved`);
                                                  });
                                                  return ok;
                                                }}
                                                onEditLots={() => setLotEditorLine(lineNo)}
                                              />
                                            </>
                                          ) : null}
                            <LotReviewBlock
                              active={expanded && visible}
                              editRequested={lotEditorLine === lineNo}
                              onEditChange={(open) => setLotEditorLine(open ? lineNo : null)}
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
                              lineQuantity={(ext?.quantity as number | null | undefined) ?? null}
                              lineUom={(ext?.uom as string | null | undefined) ?? null}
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
                              onSaveLots={(next, automatic) =>
                                void runAction(`lots-${line.sourceLineNumber}`, async () => {
                                  const data = await documentIntelligenceApi.correct(
                                    selected.document.id,
                                    `lineNo.${line.sourceLineNumber}.proposedLots`,
                                    next,
                                    automatic ? 'lot-auto' : 'lot-review',
                                  );
                                  await applySelected(data);
                                  if (!automatic) {
                                    setLotEditorLine(null);
                                    toast.success('Batch / expiry saved for review');
                                  }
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
                                          {expanded ? (
                                            <details className="text-xs text-stone-600" data-docint-diagnostics={lineNo}>
                                              <summary className="cursor-pointer select-none">Extraction evidence and history</summary>
                                              <div className="mt-2 space-y-2">
                                                {evidence ? (
                                                  <div>
                                                    <p>Read from page {evidence.page}</p>
                                                    <ul className="list-disc pl-4">
                                                      {evidence.values.map((v) => (
                                                        <li key={v.field}>
                                                          <button type="button" className="text-blue-700 underline" onClick={() => showSource(lineNo, v.field)}>{v.label}</button>
                                                          {': '}{basisLabel(v)}
                                                          {v.originalText ? ` · OCR text “${v.originalText}”` : ''}
                                                        </li>
                                                      ))}
                                                    </ul>
                                                    {[...evidence.reasons, ...evidence.notes].map((r, i) => <p key={i}>{r}</p>)}
                                                  </div>
                                                ) : null}
                                                {line.reason ? <p>Product matching: {line.reason}</p> : null}
                                                {row.fields.filter((f) => f.verification).map((f) => (
                                                  <p key={f.key}>
                                                    {f.label}: {f.verification!.decision === 'verified' ? 'verified' : 'left blank'} by {f.verification!.verifiedBy} at {f.verification!.verifiedAt}
                                                  </p>
                                                ))}
                                                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words bg-stone-100 p-2 text-xs">
                                                  {JSON.stringify({
                                                    original: original ?? null,
                                                    current: ext ?? null,
                                                    matching: line,
                                                    corrections: (selected.state?.corrections ?? []).filter((c) => {
                                                      const index = extractedLines.findIndex((l) => Number(l.sourceLineNumber) === Number(lineNo));
                                                      return c.path.startsWith(`lineNo.${lineNo}.`) || c.path.startsWith(`lines.${index}.`) || c.path.startsWith(`lines[${index}]`);
                                                    }),
                                                  }, null, 2)}
                                                </pre>
                                              </div>
                                            </details>
                                          ) : null}
                                        </div>
                                      </td>
                                    </tr>
                                  </Fragment>
                                );
                              })}
                            </tbody>
                            <tfoot>
                              <tr>
                                <td colSpan={6} className="text-right font-medium">
                                  {visibleRows.length === productRows.length ? 'Total of product lines' : 'Total of displayed lines'}
                                  {(() => {
                                    const missing = visibleRows.filter((r) => {
                                      const amount = documentLineCommercialSnapshot(r.ext ?? {}).lineTotal;
                                      return amount == null;
                                    }).length;
                                    return missing > 0 ? (
                                      <span className="ml-2 font-normal text-amber-800" data-docint-total-incomplete>
                                        Incomplete: {missing} {missing === 1 ? 'line has' : 'lines have'} no amount
                                      </span>
                                    ) : null;
                                  })()}
                                </td>
                                <td className="docint-num font-semibold tabular-nums" data-docint-lines-total>
                                  {money(Math.round(visibleRows.reduce((sum, r) => sum + (Number(r.ext?.lineTotal) || 0), 0) * 100) / 100)}
                                </td>
                                <td colSpan={2} />
                              </tr>
                            </tfoot>
                          </table>
                        </ResponsiveTableWrapper>
                      )}
                      {summaryRows.length ? (
                        <details className="text-xs text-stone-600">
                          <summary className="cursor-pointer">{summaryRows.length} document summary {summaryRows.length === 1 ? 'row' : 'rows'}</summary>
                          <ul className="mt-1 space-y-1">
                            {summaryRows.map((r) => (
                              <li key={r.line.sourceLineNumber} className="flex justify-between gap-2">
                                <button type="button" className="text-left hover:underline" onClick={() => showSource(r.line.sourceLineNumber, 'lineTotal')}>
                                  {r.ext?.description}
                                </button>
                                <span className="tabular-nums">{money(r.ext?.lineTotal)}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                    </section>

                    <details className="border-t border-stone-200 pt-2">
                      <summary className="cursor-pointer text-sm font-medium text-stone-700">Document details</summary>
                      <div className="mt-2 space-y-2">
                    {allow('correctFields') ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowAdvanced((v) => !v)}
                    >
                      {showAdvanced ? 'Hide corrections' : 'Correct type or a field'}
                    </Button>
                    ) : null}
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
                                docIntHeaderDate(selected.state?.extraction?.header, 'documentDate', selected.state?.corrections).value,
                              ],
                              [
                                'Due date',
                                'header.dueDate',
                                docIntHeaderDate(selected.state?.extraction?.header, 'dueDate', selected.state?.corrections).value,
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
                            const correctedHeader = (selected.state?.corrections ?? []).some((c) => c.path === path);
                            const tone =
                              v == null || v === ''
                                ? ('Missing' as FieldTone)
                                : correctedHeader
                                  ? ('Corrected' as FieldTone)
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

                        <details className="text-xs text-stone-600" data-docint-document-diagnostics>
                          <summary className="cursor-pointer">Document extraction diagnostics</summary>
                          <div className="mt-2 space-y-1">
                            <p>Extraction source: {selected.state?.extraction?.providerId ?? '—'}</p>
                            <p>Pages: {selected.state?.extraction?.pageCount ?? 1}</p>
                            <ul className="list-disc pl-4">
                              {[...new Set(
                                selected.state ? docIntDisplayWarnings(selected.state as DocIntelligenceState) : [],
                              )].map((w, i) => <li key={i}>{w}</li>)}
                            </ul>
                          </div>
                        </details>
                      </div>
                    </details>

                  </TabsContent>

                  <TabsContent value="history" className="mt-3 space-y-3">
                    {selected.state?.lifecycle?.events?.length ? (
                      <div data-docint-lifecycle-events>
                        <h3 className="text-sm font-semibold text-stone-900 mb-1.5">Lifecycle</h3>
                        <ul className="space-y-1.5 text-xs">
                          {[...selected.state.lifecycle.events].reverse().map((e, i) => (
                            <li key={`${e.at}-${e.action}-${i}`} className="rounded-md border border-stone-100 px-2 py-1.5">
                              <span className="font-medium text-stone-900">
                                {e.action.replace(/_/g, ' ').toLowerCase()} ·{' '}
                                {docIntLifecycleStageLabel(e.fromStage)} → {docIntLifecycleStageLabel(e.toStage)}
                              </span>
                              {e.reason ? <span className="text-stone-500"> · {e.reason}</span> : null}
                              <div className="text-stone-400 mt-0.5">{e.at}</div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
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
                                {[c.previousValue, c.newValue]
                                  .map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v)))
                                  .join(' → ')}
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
                  {previewOpen ? (
                    <>
                      <div
                        className="docint-splitter"
                        role="separator"
                        aria-label="Resize document preview"
                        aria-orientation="vertical"
                        aria-valuemin={22}
                        aria-valuemax={60}
                        aria-valuenow={Math.round(previewWidth)}
                        tabIndex={0}
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          e.preventDefault();
                        }}
                        onPointerMove={(e) => {
                          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !workspaceRef.current) return;
                          const rect = workspaceRef.current.getBoundingClientRect();
                          setPreviewWidth(clampPreview(((rect.right - e.clientX) / rect.width) * 100));
                        }}
                        onPointerUp={(e) => {
                          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowLeft') { e.preventDefault(); setPreviewWidth((w) => clampPreview(w + 2)); }
                          if (e.key === 'ArrowRight') { e.preventDefault(); setPreviewWidth((w) => clampPreview(w - 2)); }
                        }}
                      />
                      <div className="docint-preview" style={{ flexBasis: `${previewWidth}%` }}>
                        <DocIntDocumentViewer
                          key={selected.document.id}
                          documentId={selected.document.id}
                          name={selected.document.originalName}
                          mimeType={selected.document.mimeType}
                          previewUrl={previewUrl}
                          previewLoading={previewLoading}
                          pageCount={selected.state?.extraction?.pageCount ?? 1}
                          lines={extractedLines}
                          originalLines={(selected.state as unknown as DocIntelligenceState | null)?.originalExtraction?.lines}
                          selection={highlight}
                          onClose={() => setPreviewOpen(false)}
                        />
                      </div>
                    </>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      </AdaptivePage>
      <DocIntReasonDialog
        request={reasonRequest}
        busy={busyAction !== null}
        onClose={() => setReasonRequest(null)}
      />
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

type ReviewLot = DocIntSentLot;

/** QUANTITY_UNCONFIRMED has its own sentence above the rows. */
const lotFlagShownInline = (f: string) =>
  f !== 'MISSING_BATCH' && f !== 'MISSING_EXPIRY' && f !== 'QUANTITY_UNCONFIRMED';

function LotReviewBlock({
  lots,
  disabled,
  locked,
  supplierProductCode,
  lineQuantity,
  lineUom,
  productTracksExpiry,
  documentExpiryAuto,
  onSaveLots,
  onAttachPhoto,
  active = true,
  editRequested,
  onEditChange,
}: {
  active?: boolean;
  editRequested?: boolean;
  onEditChange?: (open: boolean) => void;
  extractionLineIndex: number;
  lots: ReviewLot[];
  disabled: boolean;
  locked?: boolean;
  supplierProductCode?: string | null;
  lineQuantity?: number | null;
  lineUom?: string | null;
  /** Matched catalogue product has trackExpiry — system picks document expiry when usable. */
  productTracksExpiry?: boolean;
  documentExpiryAuto?: string | null;
  onSaveLots: (next: ReviewLot[], automatic?: boolean) => void;
  onAttachPhoto: (file: File) => void;
}) {
  const [manualEntry, setManualEntry] = useState(false);
  const [draft, setDraft] = useState<ReviewLot[]>(lots);
  const lastAutoSaved = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Keyed on content: a parent re-render with equal lots must not reset what the operator typed.
  const lotsKey = JSON.stringify(lots ?? []);
  const review = useMemo(
    () =>
      docIntLotReviewDraft({
        lots: JSON.parse(lotsKey) as ReviewLot[],
        lineQuantity,
        lineUom,
        supplierProductCode,
        productTracksExpiry,
        documentExpiryAuto,
      }),
    [lotsKey, lineQuantity, lineUom, supplierProductCode, productTracksExpiry, documentExpiryAuto],
  );
  useEffect(() => {
    setDraft(review.draft);
    if (review.manualEntry != null) setManualEntry(review.manualEntry);
  }, [review]);

  // Persist document-sourced expiry so draft GR receives it without a manual Save — only when
  // it differs from what the server already holds, and at most once per proposal.
  useEffect(() => {
    if (locked || disabled || manualEntry || !review.autoSaveLots) return;
    const key = JSON.stringify(review.autoSaveLots);
    if (lastAutoSaved.current === key) return;
    lastAutoSaved.current = key;
    onSaveLots(review.autoSaveLots, true);
  }, [review, disabled, locked, manualEntry, onSaveLots]);

  const draftHasDocumentExpiry = review.draft.some(
    (l) =>
      (Boolean(l.expiryDate) && l.expiryPrecision === 'DAY') ||
      Boolean(l.originalExpiryText && l.expiryDate),
  );
  const expiryResolved = Boolean(documentExpiryAuto) || draftHasDocumentExpiry;
  const vis = docIntLotReviewVisibility(draft, {
    // Do not open empty manual fields when the document already supplied values.
    userRequestedManualEntry: manualEntry || Boolean(productTracksExpiry && !expiryResolved) || Boolean(editRequested && !draft.some((l) => detectedLotSignals(l).detected)),
  });
  const showAutoExpiry = Boolean(productTracksExpiry && expiryResolved);
  const lotsWithSignal = draft.filter((l) => detectedLotSignals(l).detected);
  const qtyAllocation =
    lotsWithSignal.length > 1 ? proposedLotQuantityAllocation(lineQuantity, lotsWithSignal) : null;
  const requireExpiryEntry = Boolean(productTracksExpiry && !expiryResolved);
  const rows =
    vis.showManualEntry || vis.showDetectedLots || showAutoExpiry || requireExpiryEntry
      ? draft.length
        ? draft
        : [{ batchNumber: '', expiryDate: documentExpiryAuto || '', quantity: null }]
      : [];

  const requiredMissing = requireExpiryEntry;
  const unbalanced = Boolean(qtyAllocation && !qtyAllocation.balanced);
  const editorOpen = editRequested === undefined ? true : editRequested || requiredMissing || unbalanced;
  const fileInput = (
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
  );

  if (locked) {
    if (!active) return null;
    const savedLots = (lots ?? []).filter((l) => detectedLotSignals(l).detected);
    if (!savedLots.length) return null;
    return (
      <div className="text-xs text-stone-700" data-docint-lot-review="1">
        {savedLots.map((l, i) => (
          <p key={i}>
            {[
              l.batchNumber ? `Batch ${l.batchNumber}` : null,
              docIntLotCurrentValue(l, 'expiry') ? `Expiry ${docIntLotCurrentValue(l, 'expiry')}` : null,
              savedLots.length > 1 && l.quantity != null ? `Quantity ${l.quantity}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
        ))}
      </div>
    );
  }
  if (!active) return null;
  if (!editorOpen) {
    const detected = draft.filter((l) => detectedLotSignals(l).detected);
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8"
          disabled={disabled}
          onClick={() => {
            onEditChange?.(true);
            if (!detected.length) {
              setManualEntry(true);
              setDraft([{ batchNumber: '', expiryDate: '', quantity: null }]);
            }
          }}
        >
          {detected.length ? 'Edit batch and expiry' : 'Add batch or expiry'}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-8" disabled={disabled} onClick={() => fileRef.current?.click()}>
          Attach label photo
        </Button>
        {fileInput}
      </div>
    );
  }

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
        Batch and expiry
      </p>
      {productTracksExpiry && expiryResolved ? (
        <p className="text-[11px] text-emerald-800" data-docint-expiry-auto="1">
          {draft.some((l) => l.operatorValues?.expiry !== undefined)
            ? `Expiry entered by user${documentExpiryAuto ? ` (${documentExpiryAuto})` : ''}.`
            : `Expiry read from the document${documentExpiryAuto ? ` (${documentExpiryAuto})` : ''}.`}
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
      {qtyAllocation && !qtyAllocation.balanced ? (
        <p className="text-[11px] text-amber-900" data-docint-lot-qty-unbalanced="1">
          Enter the quantity for each batch — they must add up to the line quantity
          {qtyAllocation.lineQuantity != null ? ` (${qtyAllocation.lineQuantity})` : ''}
          {qtyAllocation.lotTotal != null ? `; currently ${qtyAllocation.lotTotal}` : ''}. Draft GR
          will not receive these batches until they do.
        </p>
      ) : null}
      {rows.map((lot, i) => {
        const sig = detectedLotSignals(lot);
        const batchValue = String(lot.batchNumber ?? '');
        const showBatch = Boolean(batchValue) || Boolean(editRequested) || vis.showManualEntry || sig.unreadable;
        const showExpiry = Boolean(lot.expiryDate || lot.originalExpiryText || editRequested || productTracksExpiry || vis.showManualEntry || sig.unreadable);
        const showMfg = vis.showManualEntry || sig.hasMfg;
        const showQty = rows.length > 1 || vis.showQtyPerBatch;
        // Decided from the saved lot: a field the operator is typing in stays editable until Save.
        const saved = review.draft[i];
        const expiryFromDocument = Boolean(
          (productTracksExpiry && documentExpiryAuto) ||
            (saved?.expiryDate && saved.expiryPrecision === 'DAY') ||
            Boolean(saved?.originalExpiryText && saved?.expiryDate),
        );
        const currentExpiry = lot.lotEdits?.expiry ?? docIntLotCurrentValue(lot, 'expiry') ?? '';
        const expiryValue = String(
          editRequested || lot.lotEdits?.expiry !== undefined || lot.operatorValues?.expiry !== undefined
            ? currentExpiry
            : (productTracksExpiry && documentExpiryAuto) || expiryFromDocument
              ? documentExpiryAuto || currentExpiry
              : currentExpiry,
        );
        const savedExpiry = docIntLotCurrentValue(saved, 'expiry') ?? '';
        const expiryInputType =
          !savedExpiry || /^\d{4}-\d{2}-\d{2}$/.test(savedExpiry) ? 'date' : 'text';
        const expiryMissing = requireExpiryEntry && !expiryFromDocument && !expiryValue.trim();
        return (
          <div key={i} className="grid grid-cols-2 gap-1.5">
            {showBatch ? (
              <Input
                value={batchValue}
                disabled={disabled}
                readOnly={false}
                placeholder="Batch / lot from document"
                aria-label={`Batch ${i + 1}`}
                title={batchValue && !manualEntry ? 'From document' : undefined}
                onChange={(e) => {
                  const next = [...rows];
                  next[i] = {
                    ...next[i],
                    batchNumber: e.target.value,
                    lotEdits: { ...next[i].lotEdits, batch: e.target.value },
                  };
                  setDraft(next);
                }}
              />
            ) : null}
            {showExpiry ? (
              <div className="space-y-0.5">
                {expiryFromDocument && !editRequested ? (
                  <p
                    className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-sm text-emerald-900"
                    data-docint-expiry-input={String(i)}
                    aria-label={`Expiry ${i + 1}`}
                  >
                    Expiry: {expiryValue}
                  </p>
                ) : expiryInputType === 'date' ? (
                  <DatePicker
                    value={expiryValue}
                    disabled={disabled}
                    placeholder="Expiry date"
                    aria-label={`Expiry ${i + 1}`}
                    required={requireExpiryEntry}
                    data-docint-expiry-input={String(i)}
                    className={expiryMissing ? 'border-red-500' : undefined}
                    title={
                      requireExpiryEntry && expiryMissing
                        ? 'Required — product tracks expiry (BR-INV-011). Use invoice values or optional label photo.'
                        : undefined
                    }
                    onChange={(v) => {
                      const next = [...rows];
                      next[i] = {
                        ...next[i],
                        expiryDate: v,
                        expiryPrecision: /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'DAY' : next[i].expiryPrecision,
                        lotEdits: { ...next[i].lotEdits, expiry: v },
                      };
                      setDraft(next);
                    }}
                  />
                ) : (
                  <Input
                    type={expiryInputType}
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
                        expiryPrecision: /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'DAY' : next[i].expiryPrecision,
                        lotEdits: { ...next[i].lotEdits, expiry: v },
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
            {showMfg ? (() => {
              const manufacturingValue = String(
                lot.lotEdits?.manufacturing ?? docIntLotCurrentValue(lot, 'manufacturing') ?? '',
              );
              const changeManufacturing = (value: string) => {
                const next = [...rows];
                next[i] = {
                  ...next[i],
                  manufacturingDate: value,
                  lotEdits: { ...next[i].lotEdits, manufacturing: value },
                };
                setDraft(next);
              };
              return !manufacturingValue || /^\d{4}-\d{2}-\d{2}$/.test(manufacturingValue) ? (
                <DatePicker
                  value={manufacturingValue}
                  disabled={disabled}
                  placeholder="Manufacturing date"
                  aria-label={`Manufacturing ${i + 1}`}
                  onChange={changeManufacturing}
                />
              ) : (
                <Input
                  value={manufacturingValue}
                  disabled={disabled}
                  placeholder="MFG date YYYY-MM-DD"
                  aria-label={`Manufacturing ${i + 1}`}
                  onChange={(e) => changeManufacturing(e.target.value)}
                />
              );
            })() : null}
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
            {sig.uncertain || (lot.flags ?? []).filter(lotFlagShownInline).length ? (
              <p className="col-span-2 text-xs text-amber-800">Check this batch against the original document or product label.</p>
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
        {onEditChange && !requiredMissing && !unbalanced ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setDraft(review.draft);
              setManualEntry(false);
              onEditChange(false);
            }}
          >
            Close
          </Button>
        ) : null}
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
