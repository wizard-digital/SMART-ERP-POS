/**
 * Document Intelligence lifecycle governance — filter bar, reason dialog and the governance panel
 * (cancellation, archive/restore, legal hold, retention, duplicates). Rules live in
 * @shared/domain/documentIntelligenceLifecycleSsot; the server re-checks every action.
 */
import { useEffect, useRef, useState } from 'react';
import {
  DOC_INT_LIFECYCLE_FILTERS,
  docIntActiveArchive,
  docIntDuplicateLabel,
  docIntLifecycleStageLabel,
  type DocIntDuplicateMatch,
  type DocIntLifecycleFilter,
  type DocIntLifecycleStage,
  type DocIntLifecycleState,
} from '@shared/domain/documentIntelligenceLifecycleSsot';
import type { DocIntelligenceReuseBlock } from '@shared/domain/documentIntelligenceSsot';
import type { DocIntGovernanceView } from '../../api/documentIntelligence';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { Alert, AlertDescription } from '../../components/ui/alert';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { cn } from '../../lib/utils';
import { DatePicker } from '@/components/ui/date-picker';
import { addDaysToDateString, datePickerBoundary } from '@/utils/businessDate';

export const LIFECYCLE_FILTER_LABEL: Record<DocIntLifecycleFilter, string> = {
  active: 'Active',
  completed: 'Goods received',
  cancelled: 'Cancelled',
  archived: 'Archived',
  all: 'All',
};

export const STAGE_CLASS: Record<DocIntLifecycleStage, string> = {
  ACTIVE: 'bg-blue-50 text-blue-800',
  COMPLETED: 'bg-green-100 text-green-900',
  CANCELLED: 'bg-gray-100 text-gray-700',
  ARCHIVED: 'bg-stone-200 text-stone-800',
  PURGED: 'bg-red-50 text-red-800',
};

export const REASON_MIN = 5;

export function DocIntLifecycleFilterBar({
  value,
  onChange,
}: {
  value: DocIntLifecycleFilter;
  onChange: (next: DocIntLifecycleFilter) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Document lifecycle"
      className="flex flex-wrap gap-1 border-b border-stone-100 px-2 py-1.5"
      data-docint-lifecycle-filter
    >
      {DOC_INT_LIFECYCLE_FILTERS.map((f) => (
        <button
          key={f}
          type="button"
          role="tab"
          aria-selected={value === f}
          data-docint-lifecycle={f}
          onClick={() => onChange(f)}
          className={cn(
            'rounded-md px-2.5 py-1 text-xs font-medium min-h-[2rem]',
            value === f ? 'bg-blue-600 text-white' : 'text-stone-600 hover:bg-stone-100',
          )}
        >
          {LIFECYCLE_FILTER_LABEL[f]}
        </button>
      ))}
    </div>
  );
}

export type ReasonDialogRequest = {
  key: string;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  /** Ask for a YYYY-MM-DD date (retention extension). */
  withDate?: { label: string; min: string | null };
  run: (input: { reason: string; date: string }) => Promise<void>;
};

export function DocIntReasonDialog({
  request,
  busy,
  onClose,
}: {
  request: ReasonDialogRequest | null;
  busy: boolean;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  // `busy` arrives a render late; a double click must not send the action twice.
  const submitting = useRef(false);
  const submit = async () => {
    if (!request || submitting.current) return;
    submitting.current = true;
    try {
      await request.run({ reason: reason.trim(), date });
    } finally {
      submitting.current = false;
    }
  };
  useEffect(() => {
    setReason('');
    setDate('');
  }, [request?.key]);
  const reasonOk = reason.trim().length >= REASON_MIN;
  const dateOk = !request?.withDate || (/^\d{4}-\d{2}-\d{2}$/.test(date) && (!request.withDate.min || date > request.withDate.min));
  return (
    <Dialog open={request != null} onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-md" data-docint-reason-dialog={request?.key}>
        <DialogHeader>
          <DialogTitle>{request?.title}</DialogTitle>
          <DialogDescription>{request?.description}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {request?.withDate ? (
            <div>
              <Label htmlFor="docint-governance-date">{request.withDate.label}</Label>
              <DatePicker id="docint-governance-date" value={date} onChange={setDate} placeholder={request.withDate.label} aria-label={request.withDate.label} className="mt-1" minDate={request.withDate.min ? datePickerBoundary(addDaysToDateString(request.withDate.min, 1)) : undefined} />
              {request.withDate.min ? (
                <p className="text-xs text-stone-500 mt-1">Must be after {request.withDate.min}.</p>
              ) : null}
            </div>
          ) : null}
          <div>
            <Label htmlFor="docint-governance-reason">Reason (required)</Label>
            <Textarea
              id="docint-governance-reason"
              className="mt-1"
              value={reason}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why — this is kept in the document history"
            />
            {!reasonOk && reason.length > 0 ? (
              <p className="text-xs text-red-700 mt-1">At least {REASON_MIN} characters.</p>
            ) : null}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Back
          </Button>
          <Button
            type="button"
            className={request?.destructive ? 'bg-red-700 hover:bg-red-800' : undefined}
            disabled={busy || !reasonOk || !dateOk}
            data-docint-reason-confirm
            onClick={() => void submit()}
          >
            {busy ? 'Saving…' : request?.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function day(iso: string | null | undefined) {
  return iso ? iso.slice(0, 10) : '—';
}

const RETENTION_CATEGORY_LABEL: Record<string, string> = {
  FAILED_NON_BUSINESS: 'Failed upload (not a business record)',
  ACCIDENTAL_DUPLICATE: 'Accidental duplicate',
  TAX_RECORD: 'Tax / business record',
  GENERAL: 'General supplier document',
  LINKED_BUSINESS: 'Linked to purchase order / goods receipt',
};

export function DocIntGovernancePanel({
  governance,
  lifecycle,
  duplicateMatches,
  reuseBlock,
  canGovern,
  busy,
  onArchive,
  onRestore,
  onPlaceHold,
  onReleaseHold,
  onExtend,
  onOverrideDuplicate,
  onOpenDocument,
}: {
  governance: DocIntGovernanceView;
  lifecycle: DocIntLifecycleState | null | undefined;
  duplicateMatches: DocIntDuplicateMatch[];
  reuseBlock: DocIntelligenceReuseBlock | null | undefined;
  canGovern: boolean;
  busy: boolean;
  onArchive: () => void;
  onRestore: () => void;
  onPlaceHold: () => void;
  onReleaseHold: () => void;
  onExtend: () => void;
  onOverrideDuplicate: (otherDocumentId: string) => void;
  onOpenDocument: (id: string) => void;
}) {
  const { stage, gates, retention, dependencies, purgeBlockers } = governance;
  const lc = lifecycle ?? {};
  const showRecords = stage !== 'ACTIVE' || lc.legalHold || duplicateMatches.length > 0;
  if (!showRecords && !canGovern) return null;
  const purge = lc.purge?.status === 'COMPLETED' ? lc.purge : null;
  const archive = docIntActiveArchive({ lifecycle: lc });

  return (
    <div className="rounded-lg border border-stone-200 p-3 space-y-2 text-sm" data-docint-governance data-stage={stage}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', STAGE_CLASS[stage])} data-docint-stage>
          {docIntLifecycleStageLabel(stage)}
        </span>
        {lc.legalHold ? (
          <span className="rounded-full bg-purple-100 px-2 py-0.5 text-xs font-semibold text-purple-900" data-docint-legal-hold>
            Legal hold
          </span>
        ) : null}
      </div>

      {stage === 'ARCHIVED' || stage === 'PURGED' ? (
        <Alert data-docint-readonly>
          <AlertDescription>
            {stage === 'PURGED'
              ? 'Purged under the retention policy — the original file and extracted data were destroyed. Identity and history are kept as evidence.'
              : 'Archived — read-only and hidden from the daily lists. Nothing can be edited.'}
          </AlertDescription>
        </Alert>
      ) : null}

      {lc.cancellation ? (
        <p data-docint-cancel-reason>
          <span className="font-medium text-stone-900">Cancelled</span> {day(lc.cancellation.at)}
          {lc.cancellation.reason ? <span className="text-stone-600"> — {lc.cancellation.reason}</span> : null}
        </p>
      ) : null}
      {archive ? (
        <p data-docint-archive-record>
          <span className="font-medium text-stone-900">Archived</span> {day(archive.archivedAt)} from{' '}
          {String(archive.previousStatus ?? '').toLowerCase()} — <span className="text-stone-600">{archive.reason}</span>
        </p>
      ) : null}
      {lc.legalHold ? (
        <p>
          <span className="font-medium text-stone-900">Legal hold</span> since {day(lc.legalHold.placedAt)} —{' '}
          <span className="text-stone-600">{lc.legalHold.reason}</span>
        </p>
      ) : null}
      {purge ? (
        <p data-docint-purge-record>
          <span className="font-medium text-stone-900">Purged</span> {day(purge.completedAt)} ·{' '}
          {purge.fileRemoved ? 'file removed' : `file kept (shared with ${purge.fileSharedWith.length} other record(s))`} ·
          SHA-256 {purge.evidence.contentHash.slice(0, 12)}…
        </p>
      ) : null}

      {stage !== 'ACTIVE' ? (
        <div className="text-xs text-stone-600 space-y-0.5" data-docint-retention>
          <p>
            <span className="font-medium text-stone-800">Retention:</span>{' '}
            {RETENTION_CATEGORY_LABEL[retention.category] ?? retention.category} ·{' '}
            {retention.expiresOn ? `kept until ${retention.expiresOn}` : 'kept with its business record'}
            {retention.expired && stage !== 'PURGED' ? ' · retention period ended' : ''}
          </p>
          <p>{retention.explanation}</p>
        </div>
      ) : null}

      {dependencies.length ? (
        <ul className="text-xs text-amber-900 list-disc pl-4" data-docint-dependencies>
          {dependencies.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      ) : null}
      {stage === 'ARCHIVED' && purgeBlockers?.length ? (
        <div className="text-xs text-stone-600" data-docint-purge-blockers>
          <span className="font-medium text-stone-800">Not eligible for purge:</span> {purgeBlockers.join(' · ')}
        </div>
      ) : null}

      {duplicateMatches.length ? (
        <div className="space-y-1" data-docint-duplicates>
          <p className="text-xs font-semibold text-stone-900">Possible duplicates</p>
          <ul className="space-y-1 text-xs">
            {duplicateMatches.map((m) => {
              const overridable =
                canGovern &&
                reuseBlock?.match === 'PROBABLE_INVOICE' &&
                reuseBlock.otherDocumentId === m.otherDocumentId;
              return (
                <li key={m.otherDocumentId} className="flex flex-wrap items-center gap-2 rounded-md border border-stone-100 px-2 py-1">
                  <button
                    type="button"
                    className="font-medium text-blue-700 underline-offset-2 hover:underline truncate max-w-[14rem]"
                    onClick={() => onOpenDocument(m.otherDocumentId)}
                  >
                    {m.otherFilename ?? m.otherDocumentId}
                  </button>
                  <span className="text-stone-600">
                    {docIntDuplicateLabel(m)} · {docIntLifecycleStageLabel(m.otherStage)}
                    {m.otherInUse ? ' · in use' : ''}
                  </span>
                  {overridable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      data-docint-duplicate-override
                      onClick={() => onOverrideDuplicate(m.otherDocumentId)}
                    >
                      Confirm different invoice
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {canGovern ? (
        <div className="flex flex-wrap gap-2 pt-1" data-docint-governance-actions>
          {gates.archive.allowed ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onArchive} title={gates.archive.reason} data-docint-archive>
              Archive
            </Button>
          ) : null}
          {gates.restore.allowed ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRestore} title={gates.restore.reason} data-docint-restore>
              Restore
            </Button>
          ) : null}
          {stage !== 'ACTIVE' && gates.placeHold.allowed ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onPlaceHold} data-docint-hold>
              Legal hold
            </Button>
          ) : null}
          {gates.releaseHold.allowed ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onReleaseHold} data-docint-release-hold>
              Release hold
            </Button>
          ) : null}
          {stage !== 'ACTIVE' && stage !== 'COMPLETED' && gates.extendRetention.allowed ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onExtend} data-docint-extend>
              Extend retention
            </Button>
          ) : null}
          {stage === 'CANCELLED' && !gates.archive.allowed ? (
            <p className="text-xs text-stone-500 self-center" data-docint-archive-blocked>
              {gates.archive.reason}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
