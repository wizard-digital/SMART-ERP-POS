import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SlideDrawer from '@/components/ui/SlideDrawer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { DataTable, type DataTableColumn } from '@/components/shared/DataTable';
import {
  useStoreLocations,
  useStoreTransfer,
  useApproveStoreTransfer,
  useSaveTransferApprovalDraft,
  useDispatchStoreTransfer,
  useReceiveStoreTransfer,
  useCancelStoreTransfer,
  useCompleteStoreTransfer,
  useTransferWorkflowCapabilities,
} from '../../hooks/useWarehouse';
import { useTransferProductUomMap } from '../../hooks/useTransferProductUomMap';
import { getDefaultUom } from '../../hooks/useProductWithUoms';
import { UomSelector } from './UomSelector';
import { TransferApprovalWorkspaceHeader } from './TransferApprovalWorkspaceHeader';
import { TransferApprovalToolbar } from './TransferApprovalToolbar';
import { buildStoreLabelMap, resolveStoreLabel } from './storeLocationUtils';
import type { StoreTransfer, StoreTransferLine } from '../../../../shared/types/storeTransfer';
import {
  effectiveApprovedQty,
  formatQtyRatio,
  hasActionableFulfillQty,
  lineApprovalStatus,
  lineDispatchStatus,
  lineReceiveStatus,
  remainingToDispatch,
  remainingToReceive,
} from '../../../../shared/utils/transferNegotiation';
import { presentStoreTransferAudit } from '../../../../shared/utils/storeTransferAuditSsot';
import { convertPoLineQuantityForUomChange } from '../../../../shared/utils/po-line-uom';
import { canonicalizeEntryUomLabel, pickEntryUomLabel } from '../../../../shared/utils/entryUomSsot';
import {
  baseQtyFromDisplay,
  combineApprovalLineComment,
  displayQtyFromBase,
  splitApprovalLineComment,
} from '../../utils/transferLineUomDisplay';
import {
  buildTransferApprovalEditSeedKey,
  shouldReseedTransferEdits,
} from '../../utils/transferApprovalEditSeed';
import toast from 'react-hot-toast';

export type TransferNegotiationStage = 'approve' | 'dispatch' | 'receive';

interface LineEdit {
  quantity: string;
  reason: string;
  warehouseNotes: string;
  selectedUomId: string | null;
  /** Approved UoM factor (input conversion only) */
  conversionFactor: string;
  uomName: string;
  /** Frozen request UoM — never rewritten when Approved UoM changes */
  requestedUomName: string;
  requestedConversionFactor: string;
}

interface TransferNegotiationWorkspaceProps {
  transferId: string | null;
  stage: TransferNegotiationStage;
  open: boolean;
  onClose: () => void;
}

const STAGE_META: Record<
  TransferNegotiationStage,
  { title: string; action: string; qtyLabel: string }
> = {
  approve: { title: 'Stock request approval', action: 'Save approval', qtyLabel: 'Approved' },
  dispatch: { title: 'Dispatch to transit', action: 'Confirm dispatch', qtyLabel: 'Dispatch now' },
  receive: { title: 'Verify inbound receipt', action: 'Confirm receipt', qtyLabel: 'Received' },
};

function fulfillmentBadge(
  stage: TransferNegotiationStage,
  line: StoreTransferLine,
  opts?: { editBaseQty?: number; transferStatus?: StoreTransfer['status'] },
) {
  const status =
    stage === 'approve'
      ? lineApprovalStatus({
          ...line,
          quantityApproved:
            opts?.editBaseQty != null ? opts.editBaseQty : line.quantityApproved,
        })
      : stage === 'dispatch'
        ? lineDispatchStatus(line)
        : lineReceiveStatus(line);

  const map = {
    FULL: 'bg-green-100 text-green-800',
    PARTIAL: 'bg-amber-100 text-amber-800',
    NONE: 'bg-red-100 text-red-800',
    PENDING: 'bg-slate-100 text-slate-600',
  } as const;

  /** While still DRAFT, qty edits are a proposal — do not label the line "Approved". */
  const approvalStillDraft = stage === 'approve' && opts?.transferStatus === 'DRAFT';
  const label =
    stage === 'approve'
      ? (approvalStillDraft
          ? {
              FULL: 'Full qty',
              PARTIAL: 'Partial',
              NONE: 'Reject',
              PENDING: 'Pending',
            }
          : {
              FULL: 'Approved',
              PARTIAL: 'Partial',
              NONE: 'Rejected',
              PENDING: 'Pending',
            })[status]
      : {
          FULL: 'Full',
          PARTIAL: 'Partial',
          NONE: 'None',
          PENDING: 'Pending',
        }[status];

  return <Badge className={map[status]}>{label}</Badge>;
}

function defaultBaseQty(stage: TransferNegotiationStage, line: StoreTransferLine): number {
  if (stage === 'approve') {
    if (line.quantityApproved != null) return line.quantityApproved;
    return line.quantity;
  }
  if (stage === 'dispatch') return remainingToDispatch(line);
  return remainingToReceive(line);
}

function lineEntryFactor(edit: LineEdit | undefined, line: StoreTransferLine): string {
  const f =
    edit?.conversionFactor ??
    edit?.requestedConversionFactor ??
    line.conversionFactor ??
    '1';
  return f && Number(f) > 0 ? String(f) : '1';
}

/** Entry-UoM display qty → base inventory qty (all stages). */
function actionQtyToBase(
  displayQty: number,
  edit: LineEdit | undefined,
  line: StoreTransferLine,
): number {
  return baseQtyFromDisplay(displayQty, lineEntryFactor(edit, line));
}

function editedActionQtyPositive(
  edits: Record<string, LineEdit>,
  _stage: TransferNegotiationStage,
  transfer: StoreTransfer,
): boolean {
  for (const line of transfer.lines ?? []) {
    const edit = edits[line.id];
    const displayQty = parseFloat(edit?.quantity ?? '0') || 0;
    if (actionQtyToBase(displayQty, edit, line) > 0) return true;
  }
  return false;
}

export function TransferNegotiationWorkspace({
  transferId,
  stage,
  open,
  onClose,
}: TransferNegotiationWorkspaceProps) {
  const { data: transfer, isLoading } = useStoreTransfer(transferId ?? '');
  const { data: stores = [] } = useStoreLocations(open);
  const approve = useApproveStoreTransfer();
  const saveApprovalDraft = useSaveTransferApprovalDraft();
  const dispatch = useDispatchStoreTransfer();
  const receive = useReceiveStoreTransfer();
  const cancelTransfer = useCancelStoreTransfer();
  const completeTransfer = useCompleteStoreTransfer();
  const { data: capabilities } = useTransferWorkflowCapabilities(open);
  const [edits, setEdits] = useState<Record<string, LineEdit>>({});
  /** Prevents remounting seed from wiping reason/qty mid-typing. */
  const editSeedKeyRef = useRef<string>('');

  const lineIdsKey = useMemo(
    () => (transfer?.lines ?? []).map((l) => l.id).join('|'),
    // line object identity churns on refetch; ids are the seed boundary
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transfer?.id, (transfer?.lines ?? []).map((l) => `${l.id}:${l.productId}`).join('|')],
  );
  const productIds = useMemo(
    () => (transfer?.lines ?? []).map((l) => l.productId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lineIdsKey],
  );
  const { map: uomMap, isLoading: uomsLoading } = useTransferProductUomMap(
    productIds,
    open && stage === 'approve',
  );

  const storeLabelMap = useMemo(() => buildStoreLabelMap(stores), [stores]);

  /** Ids only — never reseed mid-typing when server echoes qty/comments. */
  const lineSeedKey = useMemo(() => {
    const lines = transfer?.lines ?? [];
    return lines.map((l) => l.id).join('|');
  }, [transfer?.lines]);

  const uomSeedKey = useMemo(() => {
    if (stage !== 'approve') return 'n/a';
    if (uomsLoading) return 'loading';
    return productIds
      .map((productId) => {
        const def = getDefaultUom(uomMap.get(productId));
        return `${productId}:${def?.uomId ?? ''}:${def?.conversionFactor ?? '1'}`;
      })
      .join('|');
  }, [stage, uomsLoading, productIds, uomMap]);

  useEffect(() => {
    if (!open) {
      editSeedKeyRef.current = '';
      return;
    }
    if (!transfer?.lines) return;
    if (stage === 'approve' && uomsLoading) return;

    const seedKey = buildTransferApprovalEditSeedKey({
      transferId: transfer.id,
      stage,
      lineSeedKey,
      uomSeedKey,
    });
    if (!shouldReseedTransferEdits(editSeedKeyRef.current, seedKey)) return;
    editSeedKeyRef.current = seedKey;

    const next: Record<string, LineEdit> = {};
    for (const line of transfer.lines) {
      const defaultUom = getDefaultUom(uomMap.get(line.productId));
      const snapFactor =
        line.conversionFactor && Number(line.conversionFactor) > 0
          ? String(line.conversionFactor)
          : null;
      const snapNameRaw = line.uomName?.trim() || null;
      const snapName =
        snapNameRaw && !/^base(\s*uom)?$/i.test(snapNameRaw) ? snapNameRaw : null;
      const snapId = line.uomId ?? null;

      // Prefer persisted request UoM; fall back to product default only when missing.
      const factor = snapFactor ?? defaultUom?.conversionFactor ?? '1';
      const uomName = canonicalizeEntryUomLabel(
        pickEntryUomLabel(snapName, defaultUom?.uomSymbol, defaultUom?.uomName),
      );
      const uomId = snapId ?? defaultUom?.uomId ?? null;

      const baseQty = defaultBaseQty(stage, line);
      const existingComment =
        stage === 'approve'
          ? line.approvalComment
          : stage === 'dispatch'
            ? line.dispatchComment
            : line.receiveComment;
      const { reason, warehouseNotes } =
        stage === 'approve'
          ? splitApprovalLineComment(existingComment)
          : { reason: '', warehouseNotes: existingComment ?? '' };

      next[line.id] = {
        quantity: displayQtyFromBase(baseQty, factor),
        reason,
        warehouseNotes,
        selectedUomId: uomId,
        conversionFactor: factor,
        uomName,
        requestedUomName: uomName,
        requestedConversionFactor: factor,
      };
    }
    setEdits(next);
  }, [
    open,
    transfer?.id,
    transfer?.lines,
    stage,
    uomsLoading,
    uomMap,
    lineSeedKey,
    uomSeedKey,
  ]);

  const meta = STAGE_META[stage];
  const isPending =
    approve.isPending ||
    saveApprovalDraft.isPending ||
    dispatch.isPending ||
    receive.isPending ||
    cancelTransfer.isPending ||
    completeTransfer.isPending;

  const applyLinePatches = useCallback(
    (patcher: (line: StoreTransferLine, edit: LineEdit) => Partial<LineEdit>) => {
      if (!transfer?.lines) return;
      setEdits((prev) => {
        const next = { ...prev };
        for (const line of transfer.lines ?? []) {
          const edit = next[line.id];
          if (!edit) continue;
          next[line.id] = { ...edit, ...patcher(line, edit) };
        }
        return next;
      });
    },
    [transfer?.lines],
  );

  const handleApproveAll = useCallback(() => {
    applyLinePatches((line, edit) => ({
      quantity: displayQtyFromBase(line.quantity, edit.conversionFactor),
    }));
    toast.success('Quantities set to full request — use Generate transfer to finalize');
  }, [applyLinePatches]);

  const handleApproveAvailable = useCallback(() => {
    applyLinePatches((line, edit) => {
      const baseApproved = Math.min(line.quantity, line.availableAtSource ?? 0);
      return {
        quantity: displayQtyFromBase(baseApproved, edit.conversionFactor),
        reason:
          baseApproved + 0.0001 < line.quantity
            ? edit.reason || 'Approved available stock only'
            : edit.reason,
      };
    });
    toast.success('Quantities set to available stock — use Generate transfer to finalize');
  }, [applyLinePatches]);

  const handleRejectAll = useCallback(async () => {
    if (!transfer?.lines) return;
    const lines = transfer.lines.map((line) => {
      const edit = edits[line.id];
      return {
        lineId: line.id,
        quantity: 0,
        comment:
          combineApprovalLineComment(
            edit?.reason?.trim() || 'Request rejected',
            edit?.warehouseNotes ?? '',
          ) ?? 'Request rejected',
      };
    });
    try {
      await approve.mutateAsync({ id: transfer.id, lines });
      toast.success('Request rejected');
      onClose();
    } catch {
      toast.error('Failed to reject request');
    }
  }, [approve, edits, onClose, transfer]);

  const updateEdit = useCallback((lineId: string, patch: Partial<LineEdit>) => {
    setEdits((prev) => ({
      ...prev,
      [lineId]: { ...prev[lineId], ...patch },
    }));
  }, []);

  const setLineApproved = useCallback(
    (line: StoreTransferLine) => {
      const edit = edits[line.id];
      if (!edit) return;
      updateEdit(line.id, {
        quantity: displayQtyFromBase(line.quantity, edit.conversionFactor),
      });
    },
    [edits, updateEdit],
  );

  const setLineRejected = useCallback(
    (line: StoreTransferLine) => {
      updateEdit(line.id, { quantity: '0', reason: 'Line rejected' });
    },
    [updateEdit],
  );

  const summary = useMemo(() => {
    if (!transfer?.lines) return { items: 0, actionQty: 0 };
    let actionQty = 0;
    for (const line of transfer.lines) {
      const edit = edits[line.id];
      const q = parseFloat(edit?.quantity ?? '0');
      if (!Number.isNaN(q)) {
        actionQty +=
          stage === 'approve'
            ? baseQtyFromDisplay(q, edit?.conversionFactor ?? '1')
            : q;
      }
    }
    return { items: transfer.lines.length, actionQty };
  }, [transfer?.lines, edits, stage]);

  const lineCount = summary.items;
  const linesMissing = Boolean(transfer && !isLoading && lineCount === 0);
  const canSubmitStage = Boolean(
    transfer &&
      !linesMissing &&
      (stage === 'approve'
        ? lineCount > 0 && editedActionQtyPositive(edits, stage, transfer)
        : hasActionableFulfillQty(stage, transfer.lines) &&
          editedActionQtyPositive(edits, stage, transfer)),
  );

  const buildPayload = (t: StoreTransfer) => {
    const lines = (t.lines ?? []).map((line) => {
      const edit = edits[line.id];
      const displayQty = parseFloat(edit?.quantity ?? '0') || 0;
      // SSOT: UI is always entry UoM (PKT/BOX/…); API always base inventory qty.
      const quantity = actionQtyToBase(displayQty, edit, line);
      const comment =
        stage === 'approve'
          ? combineApprovalLineComment(edit?.reason ?? '', edit?.warehouseNotes ?? '')
          : (edit?.warehouseNotes?.trim() || edit?.reason?.trim() || null);
      return { lineId: line.id, quantity, comment };
    });
    return { id: t.id, lines };
  };

  const handleSubmit = async () => {
    if (!transfer) return;
    if ((transfer.lines ?? []).length === 0) {
      toast.error('Cannot continue — this request has no lines loaded');
      return;
    }
    if (stage !== 'approve' && !hasActionableFulfillQty(stage, transfer.lines)) {
      toast.error(
        stage === 'dispatch'
          ? 'Nothing left to dispatch on this request'
          : 'Nothing left to receive on this request',
      );
      return;
    }
    const payload = buildPayload(transfer);
    const positive = payload.lines.some((l) => l.quantity > 0);
    if (!positive) {
      toast.error(`Enter a ${meta.qtyLabel.toLowerCase()} quantity greater than zero`);
      return;
    }
    try {
      if (stage === 'approve') {
        await approve.mutateAsync(payload);
        toast.success('Transfer generated — ready for dispatch');
      } else if (stage === 'dispatch') {
        await dispatch.mutateAsync(payload);
        toast.success('Dispatch recorded');
      } else {
        await receive.mutateAsync(payload);
        toast.success('Receipt recorded');
      }
      onClose();
    } catch {
      toast.error(
        stage === 'approve' ? 'Failed to generate transfer' : `Failed to save ${stage}`,
      );
    }
  };

  const handleSaveDraft = async () => {
    if (!transfer) return;
    if (transfer.status !== 'DRAFT') {
      toast.error('Only pending requests can be saved as draft');
      return;
    }
    try {
      await saveApprovalDraft.mutateAsync(buildPayload(transfer));
      toast.success('Review saved — request still pending. Use Generate transfer when ready.');
    } catch {
      toast.error('Failed to save draft');
    }
  };

  const handleCancelRequest = async () => {
    if (!transfer) return;
    try {
      await cancelTransfer.mutateAsync({
        id: transfer.id,
        reason: 'Cancelled from approval workspace',
      });
      toast.success('Request cancelled');
      onClose();
    } catch {
      toast.error('Failed to cancel request');
    }
  };

  const handleCompleteTransfer = async () => {
    if (!transfer) return;
    const ok = window.confirm(
      'Complete immediately?\n\n' +
        'This emergency override approves, dispatches, and receives in one step — ' +
        'skipping staged warehouse handoff.\n\n' +
        'Use Generate transfer for the normal path (approve → dispatch → receive).',
    );
    if (!ok) return;
    try {
      await completeTransfer.mutateAsync(buildPayload(transfer));
      toast.success('Transfer completed immediately (override)');
      onClose();
    } catch {
      toast.error('Failed to complete transfer');
    }
  };

  const approvalColumns = useMemo((): DataTableColumn<StoreTransferLine>[] => {
    return [
      {
        id: 'product',
        header: 'Product',
        cell: (line) => (
          <div className="min-w-[10rem]">
            <div className="font-medium text-gray-900">
              {line.productName ?? `Line ${line.lineNumber}`}
            </div>
            <div className="text-xs text-gray-500 break-words">
              {line.sku && <>SKU {line.sku}</>}
              {line.lotNumber && <> · Lot {line.lotNumber}</>}
            </div>
          </div>
        ),
      },
      {
        id: 'requestedQty',
        header: 'Requested Qty',
        align: 'right',
        cell: (line) => {
          const edit = edits[line.id];
          const reqFactor =
            edit?.requestedConversionFactor ??
            line.conversionFactor ??
            '1';
          return (
            <span className="font-mono" data-requested-qty={line.id}>
              {displayQtyFromBase(line.quantity, reqFactor)}
            </span>
          );
        },
      },
      {
        id: 'requestedUom',
        header: 'Requested UoM',
        cell: (line) => (
          <span className="text-gray-700" data-requested-uom={line.id}>
            {edits[line.id]?.requestedUomName || line.uomName || '—'}
          </span>
        ),
      },
      {
        id: 'available',
        header: 'Available Qty',
        align: 'right',
        cell: (line) => {
          const edit = edits[line.id];
          const available = line.availableAtSource ?? 0;
          const reqFactor =
            edit?.requestedConversionFactor ??
            line.conversionFactor ??
            '1';
          return (
            <span className="font-mono text-green-700">
              {displayQtyFromBase(available, reqFactor)}
            </span>
          );
        },
      },
      {
        id: 'approvedQty',
        header: 'Approved Qty',
        align: 'right',
        cellClassName: 'align-top',
        cell: (line) => (
          <Input
            type="number"
            min={0}
            step="any"
            value={edits[line.id]?.quantity ?? ''}
            onChange={(e) => updateEdit(line.id, { quantity: e.target.value })}
            className="h-9 w-full min-w-[5rem] max-w-[7rem] ml-auto text-right font-mono"
            data-approved-qty-input={line.id}
            aria-label={`Approved quantity for ${line.productName ?? line.lineNumber}`}
          />
        ),
      },
      {
        id: 'approvedUom',
        header: 'Approved UoM',
        cellClassName: 'align-top min-w-[8rem]',
        cell: (line) => {
          const edit = edits[line.id];
          const productUoms = uomMap.get(line.productId)?.uoms;
          return (
            <UomSelector
              productId={line.productId}
              baseCost={0}
              selectedUomId={edit?.selectedUomId}
              prefetchedUoms={productUoms}
              onChange={({ uomId, conversionFactor, uomName }) => {
                const oldFactor = edit?.conversionFactor ?? '1';
                const newQty = convertPoLineQuantityForUomChange(
                  edit?.quantity ?? '0',
                  oldFactor,
                  conversionFactor,
                );
                updateEdit(line.id, {
                  selectedUomId: uomId,
                  conversionFactor,
                  uomName: canonicalizeEntryUomLabel(uomName),
                  quantity: newQty,
                });
              }}
              className="w-full min-w-[7rem]"
            />
          );
        },
      },
      {
        id: 'status',
        header: 'Status',
        cell: (line) => {
          const edit = edits[line.id];
          const baseApproved = baseQtyFromDisplay(
            parseFloat(edit?.quantity ?? '0') || 0,
            edit?.conversionFactor ?? '1',
          );
          return fulfillmentBadge('approve', line, {
            editBaseQty: baseApproved,
            transferStatus: transfer?.status,
          });
        },
      },
      {
        id: 'reason',
        header: 'Reason',
        cellClassName: 'align-top min-w-[10rem]',
        cell: (line) => (
          <Textarea
            rows={2}
            value={edits[line.id]?.reason ?? ''}
            onChange={(e) => updateEdit(line.id, { reason: e.target.value })}
            placeholder="e.g. Insufficient stock"
            className="text-xs min-h-[3rem] resize-y w-full"
            data-approval-reason={line.id}
            aria-label={`Approval reason for ${line.productName ?? line.lineNumber}`}
          />
        ),
      },
      {
        id: 'warehouseNotes',
        header: 'Warehouse notes',
        cellClassName: 'align-top min-w-[10rem]',
        cell: (line) => (
          <Textarea
            rows={2}
            value={edits[line.id]?.warehouseNotes ?? ''}
            onChange={(e) => updateEdit(line.id, { warehouseNotes: e.target.value })}
            placeholder="Internal notes for warehouse team"
            className="text-xs min-h-[3rem] resize-y w-full"
            data-approval-notes={line.id}
            aria-label={`Warehouse notes for ${line.productName ?? line.lineNumber}`}
          />
        ),
      },
      {
        id: 'lineActions',
        header: 'Actions',
        cellClassName: 'align-top min-w-[6rem]',
        cell: (line) => (
          <div className="flex flex-col gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              disabled={isPending}
              onClick={() => setLineApproved(line)}
              data-line-set-full="true"
            >
              Set full
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-xs text-red-700"
              disabled={isPending}
              onClick={() => setLineRejected(line)}
              data-line-reject="true"
            >
              Reject
            </Button>
          </div>
        ),
      },
    ];
  }, [edits, uomMap, updateEdit, isPending, setLineApproved, setLineRejected, transfer?.status]);

  const operationalColumns = useMemo((): DataTableColumn<StoreTransferLine>[] => {
    const entryFactorOf = (line: StoreTransferLine) => {
      const edit = edits[line.id];
      const f =
        edit?.requestedConversionFactor ??
        line.conversionFactor ??
        '1';
      return f && Number(f) > 0 ? String(f) : '1';
    };
    const entryUomOf = (line: StoreTransferLine) =>
      edits[line.id]?.requestedUomName || line.uomName || '';

    const cols: DataTableColumn<StoreTransferLine>[] = [
      {
        id: 'product',
        header: 'Product',
        cell: (line) => (
          <div>
            <div className="font-medium">{line.productName ?? `Line ${line.lineNumber}`}</div>
            <div className="text-xs text-gray-500">
              {line.sku && <>SKU {line.sku} · </>}
              {line.lotNumber && <>Lot {line.lotNumber}</>}
              {entryUomOf(line) && <> · {entryUomOf(line)}</>}
            </div>
          </div>
        ),
      },
      {
        id: 'requested',
        header: 'Requested',
        align: 'right',
        cell: (line) => (
          <span className="font-mono">
            {displayQtyFromBase(line.quantity, entryFactorOf(line))}
          </span>
        ),
      },
      {
        id: 'approved',
        header: 'Approved',
        align: 'right',
        cell: (line) => {
          const f = entryFactorOf(line);
          return (
            <span className="font-mono">
              {formatQtyRatio(
                Number(displayQtyFromBase(effectiveApprovedQty(line), f)),
                Number(displayQtyFromBase(line.quantity, f)),
              )}
            </span>
          );
        },
      },
    ];

    if (stage === 'dispatch' || stage === 'receive') {
      cols.push({
        id: 'inTransit',
        header: stage === 'dispatch' ? 'Dispatched' : 'In transit',
        align: 'right',
        cell: (line) => {
          const f = entryFactorOf(line);
          if (stage === 'dispatch') {
            return (
              <span className="font-mono">
                {formatQtyRatio(
                  Number(displayQtyFromBase(line.quantityDispatched, f)),
                  Number(displayQtyFromBase(effectiveApprovedQty(line), f)),
                )}
              </span>
            );
          }
          return (
            <span className="font-mono">
              {displayQtyFromBase(remainingToReceive(line), f)}
            </span>
          );
        },
      });
    }

    if (stage === 'receive') {
      cols.push({
        id: 'received',
        header: 'Received',
        align: 'right',
        cell: (line) => {
          const f = entryFactorOf(line);
          return (
            <span className="font-mono">
              {formatQtyRatio(
                Number(displayQtyFromBase(line.quantityReceived, f)),
                Number(displayQtyFromBase(line.quantityDispatched, f)),
              )}
            </span>
          );
        },
      });
    }

    cols.push(
      {
        id: 'actionQty',
        header: meta.qtyLabel,
        align: 'right',
        cellClassName: 'align-top',
        cell: (line) => {
          const edit = edits[line.id] ?? {
            quantity: '0',
            reason: '',
            warehouseNotes: '',
            selectedUomId: null,
            conversionFactor: '1',
            uomName: 'PCS',
            requestedUomName: 'PCS',
            requestedConversionFactor: '1',
          };
          const qtyNum = parseFloat(edit.quantity) || 0;
          const factor = lineEntryFactor(edit, line);
          const uom = edit.uomName || line.uomName || 'PCS';
          const inTransitBase = remainingToReceive(line);
          const receiveBase = actionQtyToBase(qtyNum, edit, line);
          const remainAfter =
            stage === 'receive' ? Math.max(0, inTransitBase - receiveBase) : 0;
          const remainDisplay =
            remainAfter > 0 ? displayQtyFromBase(remainAfter, factor) : null;
          return (
            <div>
              <div className="flex items-center justify-end gap-1">
                <Input
                  type="number"
                  min={0}
                  step="any"
                  value={edit.quantity}
                  onChange={(e) => updateEdit(line.id, { quantity: e.target.value })}
                  className="h-9 w-full min-w-[5rem] max-w-[7rem] text-right font-mono"
                  aria-label={`${meta.qtyLabel} in ${uom}`}
                />
                <span className="text-[11px] text-gray-500 whitespace-nowrap">{uom}</span>
              </div>
              {stage === 'receive' && remainDisplay != null && (
                <p className="text-[10px] text-amber-700 text-right mt-1">
                  Leaves {remainDisplay} {uom} in transit
                </p>
              )}
            </div>
          );
        },
      },
      {
        id: 'status',
        header: 'Status',
        cell: (line) => fulfillmentBadge(stage, line),
      },
      {
        id: 'comment',
        header: 'Comment',
        cellClassName: 'align-top min-w-[12rem]',
        cell: (line) => (
          <Textarea
            rows={2}
            value={edits[line.id]?.warehouseNotes ?? ''}
            onChange={(e) => updateEdit(line.id, { warehouseNotes: e.target.value })}
            placeholder={
              stage === 'dispatch' ? 'e.g. Damaged cartons' : 'e.g. Transit damage'
            }
            className="text-xs min-h-[3rem] resize-y w-full"
          />
        ),
      },
    );

    return cols;
  }, [edits, meta.qtyLabel, meta, stage, updateEdit]);

  const footer = (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm text-gray-600">
          {summary.items} line{summary.items !== 1 ? 's' : ''} · {meta.qtyLabel}{' '}
          <span className="font-semibold text-gray-900">
            {stage === 'approve'
              ? summary.actionQty.toFixed(2).replace(/\.?0+$/, '')
              : summary.actionQty}
          </span>
          {stage === 'approve' && <span className="text-gray-400"> base units</span>}
        </p>
        {stage === 'approve' && capabilities?.canOverride && (
          <p className="text-[11px] text-amber-800 mt-0.5">
            Override available: Complete immediately skips dispatch/receive — normal path is
            Generate transfer.
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2 justify-end">
        <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
          Close
        </Button>
        {stage === 'approve' ? (
          <>
            {capabilities?.canOverride && (
              <Button
                type="button"
                size="default"
                variant="outline"
                className="border-amber-300 text-amber-900 hover:bg-amber-50"
                disabled={isPending || !transfer || !canSubmitStage}
                onClick={() => void handleCompleteTransfer()}
                data-complete-transfer-override="true"
                title="Emergency override: approve + move stock in one step (skips staged dispatch/receive)"
              >
                Complete immediately
              </Button>
            )}
            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={isPending || !transfer || !canSubmitStage}
              title={
                !canSubmitStage
                  ? 'Set at least one approved quantity greater than zero'
                  : 'Finalize approval, then dispatch and receive in stages'
              }
              data-generate-transfer="true"
              data-fulfill-confirm="approve"
            >
              {isPending ? 'Saving…' : 'Generate transfer'}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={isPending || !transfer || !canSubmitStage}
            title={
              linesMissing
                ? 'No lines loaded — cannot dispatch'
                : !canSubmitStage
                  ? 'Enter a quantity greater than zero'
                  : undefined
            }
            data-fulfill-confirm={stage}
          >
            {isPending ? 'Saving…' : meta.action}
          </Button>
        )}
      </div>
    </div>
  );

  const requestingLabel = transfer
    ? resolveStoreLabel(storeLabelMap, transfer.destinationStoreId)
    : '—';
  const supplyingLabel = transfer
    ? resolveStoreLabel(storeLabelMap, transfer.sourceStoreId)
    : '—';

  return (
    <SlideDrawer
      open={open}
      onClose={onClose}
      title={transfer?.transferNumber ?? 'Transfer'}
      subtitle={meta.title}
      width="full"
      transactional
      footer={footer}
    >
      {isLoading || !transfer ? (
        <p className="text-gray-500">Loading transfer…</p>
      ) : (
        <div className="space-y-6">
          {stage === 'approve' ? (
            <>
              <TransferApprovalWorkspaceHeader
                transfer={transfer}
                requestingStoreLabel={requestingLabel}
                supplyingStoreLabel={supplyingLabel}
              />
              <TransferApprovalToolbar
                isPending={isPending}
                canSaveDraft={transfer.status === 'DRAFT'}
                onApproveAll={handleApproveAll}
                onApproveAvailable={handleApproveAvailable}
                onRejectAll={() => void handleRejectAll()}
                onCancelRequest={() => void handleCancelRequest()}
                onSaveDraft={() => void handleSaveDraft()}
              />
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3 pb-4 border-b">
              <span className="text-sm text-gray-600">
                {supplyingLabel} → {requestingLabel}
              </span>
            </div>
          )}

          <div>
            <Label className="text-xs text-gray-500 uppercase mb-2 block">
              {stage === 'approve'
                ? 'Line items — edit all quantities on this screen'
                : 'Line items'}
            </Label>
            {linesMissing ? (
              <div
                className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-6 text-sm text-amber-950"
                data-fulfill-lines-missing="true"
              >
                <p className="font-semibold">No lines loaded for this request</p>
                <p className="mt-1 text-amber-900/90">
                  Dispatch / receive is blocked until lines appear. Refresh the page or reopen this
                  request. If it persists, the transfer lines may be missing product or lot links —
                  contact support with {transfer.transferNumber}.
                </p>
              </div>
            ) : (
              <DataTable
                columns={stage === 'approve' ? approvalColumns : operationalColumns}
                data={transfer.lines ?? []}
                getRowKey={(line) => line.id}
                stickyHeader={stage !== 'approve'}
                emptyMessage="No lines on this request."
                className="shadow-none border rounded-lg"
              />
            )}
          </div>

          {(() => {
            const auditRows = presentStoreTransferAudit(transfer.auditEvents);
            return (
              <div data-transfer-audit="true">
                <Label className="text-xs text-gray-500 uppercase">Audit trail</Label>
                <ul className="mt-2 space-y-1 text-xs text-gray-600 max-h-32 overflow-y-auto border rounded-md p-3 bg-slate-50">
                  {auditRows.length === 0 ? (
                    <li>No events yet</li>
                  ) : (
                    auditRows.map((ev) => (
                      <li key={ev.id} className="flex flex-col gap-0.5">
                        <span>
                          <span className="font-medium text-gray-900">{ev.label}</span>
                          {' · '}
                          {ev.userName || 'Unknown user'}
                          {ev.userRole ? ` (${ev.userRole})` : ''}
                          {' · '}
                          {new Date(ev.createdAt).toLocaleString()}
                        </span>
                        {ev.detail && <span className="text-amber-800">{ev.detail}</span>}
                      </li>
                    ))
                  )}
                </ul>
              </div>
            );
          })()}
        </div>
      )}
    </SlideDrawer>
  );
}
