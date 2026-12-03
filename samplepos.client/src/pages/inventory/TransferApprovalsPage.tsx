/**
 * Transfer Verification Hub — negotiable approve / dispatch / receive workspaces.
 * Phase H: Fulfill section of Internal Supply; AdaptiveRowActions (one Actions control).
 * Deep-link: ?transferId= opens the next fulfill step for that request.
 */
import { useEffect, useMemo, useState } from 'react';
import { Navigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { useMultistoreEnabled } from '../../hooks/useMultistore';
import { useRequisitionEngineEnabled } from '../../hooks/useRequisitionEngineEnabled';
import {
  useStoreLocations,
  useStoreTransfers,
  useTransferWorkflowCapabilities,
} from '../../hooks/useWarehouse';
import { buildStoreLabelMap, resolveStoreLabel } from '../../components/inventory/storeLocationUtils';
import {
  TransferNegotiationWorkspace,
  type TransferNegotiationStage,
} from '../../components/inventory/TransferNegotiationWorkspace';
import { TransferStatusTimeline } from '../../components/inventory/TransferStatusTimeline';
import { AdaptiveRowActions, type AdaptiveRowAction } from '../../components/adaptive/AdaptiveRowActions';
import type { StoreTransfer } from '../../../../shared/types/storeTransfer';
import { INTERNAL_SUPPLY_FULFILL_ROUTE } from '@shared/domain/internalSupplyWorkbenchSsot';
import type { InternalSupplyWorkbenchContext } from './InternalSupplyWorkbench';
import {
  FULFILL_FOCUS_QUERY,
  fulfillStageLabel,
  fulfillStageTone,
  nextFulfillStages,
} from '../../utils/transferFulfillStages';
import { OPEN_STORE_TRANSFER_STATUSES } from '../../../../shared/utils/storeTransferStatusSsot';

export default function TransferApprovalsPage() {
  const workbench = useOutletContext<InternalSupplyWorkbenchContext | null>();
  const embedded = Boolean(workbench?.embedded);
  const [searchParams, setSearchParams] = useSearchParams();
  const { isMultistoreEnabled, isLoading: flagLoading } = useMultistoreEnabled();
  const { data: requisitionEngineEnabled = false, isLoading: engineLoading } =
    useRequisitionEngineEnabled();
  const { data: stores = [] } = useStoreLocations(isMultistoreEnabled);
  const { data: transfers = [], isLoading } = useStoreTransfers(isMultistoreEnabled);
  const { data: capabilities } = useTransferWorkflowCapabilities(isMultistoreEnabled);

  const [workspace, setWorkspace] = useState<{
    id: string;
    stage: TransferNegotiationStage;
  } | null>(null);

  const storeLabelMap = useMemo(() => buildStoreLabelMap(stores), [stores]);

  const pending = useMemo(() => {
    const rows = transfers as StoreTransfer[];
    const scoped = embedded
      ? rows.filter((t) => (t.workflowMode ?? 'REQUEST') === 'REQUEST')
      : rows;
    return scoped
      .filter((t) =>
        (OPEN_STORE_TRANSFER_STATUSES as readonly string[]).includes(t.status),
      )
      .map((t) => ({
        ...t,
        routeLabel: `${resolveStoreLabel(storeLabelMap, t.sourceStoreId)} → ${resolveStoreLabel(storeLabelMap, t.destinationStoreId)}`,
        actions: nextFulfillStages(t.status),
      }));
  }, [transfers, storeLabelMap, embedded]);

  const summary = useMemo(
    () => ({
      drafts: pending.filter((t) => t.status === 'DRAFT').length,
      awaitingDispatch: pending.filter((t) =>
        ['APPROVED', 'PARTIALLY_APPROVED'].includes(t.status),
      ).length,
      inTransit: pending.filter((t) =>
        ['IN_TRANSIT', 'DISPATCHED', 'PARTIALLY_DISPATCHED', 'PARTIALLY_RECEIVED'].includes(
          t.status,
        ),
      ).length,
      total: pending.length,
    }),
    [pending],
  );

  const canAct = (stage: TransferNegotiationStage): boolean => {
    if (stage === 'approve') return !!capabilities?.canApprove;
    if (stage === 'dispatch') return !!capabilities?.canDispatch;
    return !!capabilities?.canReceive;
  };

  // Deep-link from Requests after submit (or Command Center): open next stage.
  useEffect(() => {
    const focusId = searchParams.get(FULFILL_FOCUS_QUERY);
    if (!focusId || isLoading || !capabilities) return;
    const row = (transfers as StoreTransfer[]).find((t) => t.id === focusId);
    if (!row) return;
    const stages = nextFulfillStages(row.status).filter((s) => canAct(s));
    if (stages.length === 0) return;
    setWorkspace({ id: focusId, stage: stages[0] });
    const next = new URLSearchParams(searchParams);
    next.delete(FULFILL_FOCUS_QUERY);
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once per focus id
  }, [searchParams, transfers, isLoading, capabilities]);

  if (flagLoading || engineLoading) {
    return <div className="p-6 text-gray-500">Loading…</div>;
  }

  if (!isMultistoreEnabled) {
    return (
      <div className="p-6">
        <div className="bg-gray-50 border rounded-lg p-8 text-center text-gray-600">
          Multi-store mode is not enabled.
        </div>
      </div>
    );
  }

  if (requisitionEngineEnabled && !embedded) {
    return <Navigate to={INTERNAL_SUPPLY_FULFILL_ROUTE} replace />;
  }

  return (
    <div
      className={
        embedded
          ? 'p-3 sm:p-4 md:p-6 max-w-[96rem] mx-auto'
          : 'p-4 md:p-6 max-w-[96rem] mx-auto'
      }
      data-internal-supply-fulfill={embedded || undefined}
    >
      {!embedded && (
        <div className="mb-6">
          <h2 className="text-2xl font-bold text-gray-900">Transfer Verification Hub</h2>
          <p className="text-gray-600 mt-1">
            Negotiate requested quantities, dispatch partial loads, and record receipt variances —
            every stage is audited independently.
          </p>
        </div>
      )}

      {embedded && (
        <p className="text-sm text-slate-600 mb-4" data-fulfill-guidance="true">
          Approve, dispatch, and receive requisitions here. Submitted requests appear as soon as they
          are DRAFT.
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 mb-6">
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-xs text-gray-500 uppercase font-medium">Pending approval</div>
          <div className="text-2xl font-bold text-gray-900 mt-1">{summary.drafts}</div>
        </div>
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-xs text-gray-500 uppercase font-medium">Approved</div>
          <div className="text-2xl font-bold text-blue-700 mt-1">{summary.awaitingDispatch}</div>
        </div>
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-xs text-gray-500 uppercase font-medium">In transit</div>
          <div className="text-2xl font-bold text-amber-700 mt-1">{summary.inTransit}</div>
        </div>
        <div className="bg-white border rounded-lg p-4 shadow-sm">
          <div className="text-xs text-gray-500 uppercase font-medium">Total open</div>
          <div className="text-2xl font-bold text-gray-900 mt-1">{summary.total}</div>
        </div>
      </div>

      <div className="space-y-3">
        {isLoading ? (
          <div className="text-gray-500">Loading transfers…</div>
        ) : pending.length === 0 ? (
          <div className="bg-white border rounded-lg p-8 text-center text-gray-500">
            No transfers awaiting action.
          </div>
        ) : (
          pending.map((t) => {
            const stageActions = t.actions.filter((stage) => canAct(stage));
            const rowActions: AdaptiveRowAction[] = stageActions.map((stage, idx) => ({
              id: stage,
              label: fulfillStageLabel(stage, t.status),
              onClick: () => setWorkspace({ id: t.id, stage }),
              tone: fulfillStageTone(stage),
              keepVisible: idx === 0,
            }));

            return (
              <div
                key={t.id}
                className="bg-white border rounded-lg shadow-sm p-4 md:p-5 flex flex-col md:flex-row md:items-center gap-4"
                data-fulfill-row={t.id}
              >
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-gray-900">{t.transferNumber}</div>
                  <div className="text-sm text-gray-600 mt-0.5">{t.routeLabel}</div>
                  <div className="mt-2">
                    <TransferStatusTimeline
                      status={t.status}
                      workflowMode={t.workflowMode ?? 'REQUEST'}
                      compact
                    />
                  </div>
                </div>
                {rowActions.length > 0 && (
                  <div className="shrink-0 w-full md:w-auto flex justify-end">
                    <AdaptiveRowActions actions={rowActions} />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <TransferNegotiationWorkspace
        transferId={workspace?.id ?? null}
        stage={workspace?.stage ?? 'approve'}
        open={!!workspace}
        onClose={() => setWorkspace(null)}
      />
    </div>
  );
}
