import SlideDrawer from '@/components/ui/SlideDrawer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useCancelStoreTransfer, useStoreTransfer, useTransferWorkflowCapabilities } from '../../hooks/useWarehouse';
import { TransferStatusTimeline } from './TransferStatusTimeline';
import { resolveStoreLabel } from './storeLocationUtils';
import { getTransferHubLabels } from '../../utils/transferWorkflowUx';
import type { StoreTransferLine } from '../../../../shared/types/storeTransfer';
import { summarizeTransferLineStatus } from '../../../../shared/utils/transferNegotiation';
import { presentStoreTransferAudit } from '../../../../shared/utils/storeTransferAuditSsot';
import {
  displayQtyFromBase,
  formatBaseQtyInEntryUom,
} from '../../../../shared/utils/po-line-uom';
import { canonicalizeEntryUomLabel } from '../../../../shared/utils/entryUomSsot';
import toast from 'react-hot-toast';
import type { TransferNegotiationStage } from './TransferNegotiationWorkspace';
import {
  fulfillStageLabel,
  nextFulfillStages,
} from '../../utils/transferFulfillStages';
import { downloadFile } from '../../utils/download';

function entryFactor(line: StoreTransferLine): string {
  const f = line.conversionFactor;
  return f && Number(f) > 0 ? String(f) : '1';
}

function lineUom(line: StoreTransferLine): string {
  return canonicalizeEntryUomLabel(line.uomName);
}

function requestedEntryDisplay(line: StoreTransferLine): string {
  return formatBaseQtyInEntryUom(line.quantity, entryFactor(line), lineUom(line));
}

function approvedEntryDisplay(line: StoreTransferLine): string {
  if (line.quantityApproved == null) return '—';
  const f = entryFactor(line);
  const u = lineUom(line);
  return `${displayQtyFromBase(line.quantityApproved, f)} / ${displayQtyFromBase(line.quantity, f)} ${u}`;
}

function dispatchedEntryDisplay(line: StoreTransferLine): string {
  if (line.quantityApproved == null && line.quantityDispatched === 0) return '—';
  const target = line.quantityApproved ?? line.quantity;
  const f = entryFactor(line);
  const u = lineUom(line);
  return `${displayQtyFromBase(line.quantityDispatched, f)} / ${displayQtyFromBase(target, f)} ${u}`;
}

function receivedEntryDisplay(line: StoreTransferLine): string {
  if (line.quantityDispatched === 0) return '—';
  const f = entryFactor(line);
  const u = lineUom(line);
  return `${displayQtyFromBase(line.quantityReceived, f)} / ${displayQtyFromBase(line.quantityDispatched, f)} ${u}`;
}

interface TransferRequestDetailDrawerProps {
  transferId: string | null;
  storeLabelMap: ReadonlyMap<string, string>;
  open: boolean;
  onClose: () => void;
  /** When set, show continue-to-approve/dispatch/receive from detail (Internal Supply). */
  onContinueFulfill?: (transferId: string, stage: TransferNegotiationStage) => void;
}

function lineStatusBadge(line: StoreTransferLine) {
  const { tone, label } = summarizeTransferLineStatus(line);
  const styles = {
    FULL: 'bg-green-100 text-green-800',
    PARTIAL: 'bg-amber-100 text-amber-800',
    NONE: 'bg-red-100 text-red-800',
    PENDING: 'bg-slate-100 text-slate-600',
  } as const;
  return (
    <Badge className={styles[tone]} data-line-status={tone}>
      {label}
    </Badge>
  );
}

export function TransferRequestDetailDrawer({
  transferId,
  storeLabelMap,
  open,
  onClose,
  onContinueFulfill,
}: TransferRequestDetailDrawerProps) {
  const { data: transfer, isLoading } = useStoreTransfer(transferId ?? '');
  const { data: capabilities } = useTransferWorkflowCapabilities(open);
  const labels = getTransferHubLabels(capabilities);
  const cancelTransfer = useCancelStoreTransfer();

  const canAct = (stage: TransferNegotiationStage): boolean => {
    if (stage === 'approve') return !!capabilities?.canApprove;
    if (stage === 'dispatch') return !!capabilities?.canDispatch;
    return !!capabilities?.canReceive;
  };

  const nextStages =
    transfer && onContinueFulfill
      ? nextFulfillStages(transfer.status).filter((s) => canAct(s))
      : [];
  const primaryStage = nextStages[0];

  const route =
    transfer &&
    `${resolveStoreLabel(storeLabelMap, transfer.sourceStoreId)} → ${resolveStoreLabel(storeLabelMap, transfer.destinationStoreId)}`;

  const auditRows = presentStoreTransferAudit(transfer?.auditEvents);

  const handleCancel = async () => {
    if (!transfer) return;
    try {
      await cancelTransfer.mutateAsync({
        id: transfer.id,
        reason: 'Withdrawn by requesting store',
      });
      toast.success('Transfer request withdrawn');
      onClose();
    } catch {
      toast.error('Could not cancel transfer');
    }
  };

  const handlePdf = () => {
    if (!transfer) return;
    void downloadFile(
      `/documents/STORE_TRANSFER/${transfer.id}`,
      `${transfer.transferNumber}.pdf`,
    ).catch((err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'PDF export failed');
    });
  };

  return (
    <SlideDrawer
      open={open}
      onClose={onClose}
      title={transfer?.transferNumber ?? labels.detailDrawerTitle}
      subtitle={route ?? 'Request status'}
      width="full"
    >
      {isLoading || !transfer ? (
        <p className="text-gray-500">Loading transfer…</p>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3">
            <TransferStatusTimeline
              status={transfer.status}
              workflowMode={transfer.workflowMode}
            />
            <span className="text-sm text-gray-500">
              Created {new Date(transfer.createdAt).toLocaleString()}
            </span>
          </div>

          <div
            className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm border rounded-lg p-3 bg-slate-50"
            data-transfer-actors="true"
          >
            <div>
              <div className="text-[11px] uppercase text-gray-500">Requested by</div>
              <div className="font-medium text-gray-900">{transfer.createdByName || '—'}</div>
            </div>
            <div>
              <div className="text-[11px] uppercase text-gray-500">Approved by</div>
              <div className="font-medium text-gray-900">{transfer.approvedByName || '—'}</div>
            </div>
            <div>
              <div className="text-[11px] uppercase text-gray-500">Dispatched by</div>
              <div className="font-medium text-gray-900">{transfer.dispatchedByName || '—'}</div>
            </div>
            <div>
              <div className="text-[11px] uppercase text-gray-500">Received by</div>
              <div className="font-medium text-gray-900">{transfer.receivedByName || '—'}</div>
            </div>
          </div>

          {transfer.notes && (
            <p className="text-sm text-gray-600 border-l-4 border-slate-200 pl-3">{transfer.notes}</p>
          )}

          <p className="text-sm text-gray-600">
            {labels.requestOnly
              ? 'Track your stock request from submission through warehouse review, dispatch, and receipt.'
              : 'Quantities show actual / requested at each stage. Partial approval is recorded before dispatch.'}
          </p>

          <div className="overflow-x-auto rounded-lg border">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2 text-right">Requested</th>
                  <th className="px-3 py-2 text-right">Approved</th>
                  <th className="px-3 py-2 text-right">Dispatched</th>
                  <th className="px-3 py-2 text-right">Received</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(transfer.lines ?? []).map((line) => (
                  <tr key={line.id}>
                    <td className="px-3 py-3">
                      <div className="font-medium text-gray-900">
                        {line.productName ?? `Line ${line.lineNumber}`}
                      </div>
                      <div className="text-xs text-gray-500">
                        {line.sku && <>SKU {line.sku}</>}
                        {line.lotNumber && <> · Lot {line.lotNumber}</>}
                      </div>
                      {line.approvalComment && (
                        <p className="text-xs text-amber-800 mt-1">{line.approvalComment}</p>
                      )}
                      {line.receiveComment && (
                        <p className="text-xs text-gray-500 mt-1">{line.receiveComment}</p>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right font-mono" data-requested-entry>
                      {requestedEntryDisplay(line)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono font-semibold text-indigo-700">
                      {approvedEntryDisplay(line)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono">{dispatchedEntryDisplay(line)}</td>
                    <td className="px-3 py-3 text-right font-mono">{receivedEntryDisplay(line)}</td>
                    <td className="px-3 py-3 align-middle">
                      <div className="flex flex-col gap-1 items-start">
                        {lineStatusBadge(line)}
                        {line.quantityShortage > 0 && (
                          <span className="text-[10px] text-amber-700">
                            Shortage {line.quantityShortage}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {auditRows.length > 0 && (
            <div data-transfer-audit="true">
              <h4 className="text-xs font-medium text-gray-500 uppercase mb-2">Audit history</h4>
              <ul className="text-xs text-gray-700 space-y-2 border rounded-md p-3 bg-slate-50 max-h-48 overflow-y-auto">
                {auditRows.map((ev) => (
                  <li key={ev.id} className="flex flex-col sm:flex-row sm:items-baseline sm:gap-2">
                    <span className="font-semibold text-gray-900">{ev.label}</span>
                    <span className="text-gray-600">
                      {ev.userName || 'Unknown user'}
                      {ev.userRole ? ` (${ev.userRole})` : ''}
                    </span>
                    <span className="text-gray-500 sm:ml-auto">
                      {new Date(ev.createdAt).toLocaleString()}
                    </span>
                    {ev.detail && (
                      <span className="text-amber-800 w-full sm:w-auto">{ev.detail}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t">
            <Button
              type="button"
              variant="outline"
              data-transfer-pdf="true"
              onClick={handlePdf}
            >
              PDF
            </Button>
            {primaryStage && onContinueFulfill && transfer && (
              <Button
                type="button"
                data-continue-fulfill={primaryStage}
                onClick={() => onContinueFulfill(transfer.id, primaryStage)}
              >
                {fulfillStageLabel(primaryStage, transfer.status)}
              </Button>
            )}
            {transfer.status === 'DRAFT' && transfer.workflowMode === 'REQUEST' && (
              <Button
                type="button"
                variant="outline"
                className="text-red-700 border-red-200 hover:bg-red-50"
                disabled={cancelTransfer.isPending}
                onClick={() => void handleCancel()}
              >
                {cancelTransfer.isPending ? 'Cancelling…' : 'Withdraw request'}
              </Button>
            )}
          </div>
        </div>
      )}
    </SlideDrawer>
  );
}
