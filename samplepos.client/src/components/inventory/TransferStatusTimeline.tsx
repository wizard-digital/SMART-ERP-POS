import type { StoreTransferStatus } from '../../../../shared/types/storeTransfer';
import type { TransferWorkflowMode } from '../../../../shared/types/transferWorkflow';
import {
  REQUEST_TIMELINE_STEPS,
  storeTransferStatusLabel,
} from '../../../../shared/utils/storeTransferStatusSsot';

interface TimelineStep {
  key: string;
  label: string;
}

const DIRECT_STEPS: TimelineStep[] = [
  { key: 'CREATED', label: 'Created' },
  { key: 'DEDUCTED', label: 'Inventory Deducted' },
  { key: 'RECEIVED_STEP', label: 'Inventory Received' },
  { key: 'COMPLETED', label: 'Completed' },
];

const EMERGENCY_STEPS: TimelineStep[] = [
  { key: 'CREATED', label: 'Created' },
  { key: 'OVERRIDE', label: 'Override Executed' },
  { key: 'COMPLETED', label: 'Completed' },
];

const REQUEST_STEPS: TimelineStep[] = REQUEST_TIMELINE_STEPS.map((s) => ({
  key: s.key,
  label: s.label,
}));

function stepsForMode(mode: TransferWorkflowMode): TimelineStep[] {
  if (mode === 'DIRECT') return DIRECT_STEPS;
  if (mode === 'EMERGENCY_OVERRIDE') return EMERGENCY_STEPS;
  return REQUEST_STEPS;
}

function currentStepIndex(mode: TransferWorkflowMode, status: StoreTransferStatus): number {
  if (status === 'CANCELLED') return -1;

  if (mode === 'DIRECT') {
    if (status === 'RECEIVED') return DIRECT_STEPS.length - 1;
    if (status === 'IN_TRANSIT' || status === 'DISPATCHED') return 2;
    if (status === 'APPROVED') return 1;
    return 0;
  }

  if (mode === 'EMERGENCY_OVERRIDE') {
    if (status === 'RECEIVED') return EMERGENCY_STEPS.length - 1;
    return 0;
  }

  if (status === 'DRAFT') return 0;
  if (status === 'APPROVED' || status === 'PARTIALLY_APPROVED') return 1;
  if (
    status === 'DISPATCHED' ||
    status === 'IN_TRANSIT' ||
    status === 'PARTIALLY_DISPATCHED' ||
    status === 'PARTIALLY_RECEIVED'
  ) {
    return 2;
  }
  if (status === 'RECEIVED') return 3;
  return 0;
}

interface TransferStatusTimelineProps {
  status: StoreTransferStatus;
  workflowMode?: TransferWorkflowMode;
  compact?: boolean;
}

/**
 * Workflow-aware lifecycle timeline (REQUEST / DIRECT / EMERGENCY_OVERRIDE).
 */
export function TransferStatusTimeline({
  status,
  workflowMode = 'REQUEST',
  compact = false,
}: TransferStatusTimelineProps) {
  if (status === 'CANCELLED') {
    return (
      <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-red-100 text-red-800">
        {storeTransferStatusLabel('CANCELLED')}
      </span>
    );
  }

  const partialLabel = storeTransferStatusLabel(status);
  const showPartialBadge =
    status === 'PARTIALLY_APPROVED' ||
    status === 'PARTIALLY_DISPATCHED' ||
    status === 'PARTIALLY_RECEIVED';

  const steps = stepsForMode(workflowMode);
  const active = currentStepIndex(workflowMode, status);

  if (compact) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-flex px-2 py-0.5 text-xs font-semibold rounded-full bg-blue-100 text-blue-800">
          {partialLabel}
        </span>
      </span>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2" data-transfer-timeline={workflowMode}>
      {steps.map((step, idx) => {
        const done = idx < active;
        const current = idx === active;
        return (
          <span
            key={step.key}
            className={`inline-flex px-2.5 py-1 text-xs font-medium rounded-full border ${
              current
                ? 'bg-blue-600 text-white border-blue-600'
                : done
                  ? 'bg-white text-green-800 border-green-500'
                  : 'bg-white text-gray-400 border-gray-200'
            }`}
          >
            {step.label}
          </span>
        );
      })}
      {showPartialBadge && (
        <span className="inline-flex px-2 py-0.5 text-[10px] font-semibold rounded-full bg-amber-100 text-amber-900">
          {partialLabel}
        </span>
      )}
    </div>
  );
}
