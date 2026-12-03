import { Button } from '@/components/ui/button';

/**
 * Approve-stage bulk qty helpers only.
 * Finalize CTAs live in the drawer footer (one primary: Generate transfer).
 * Complete-immediately override is footer-only + confirm — never a twin primary.
 */
export interface TransferApprovalToolbarProps {
  isPending: boolean;
  canSaveDraft: boolean;
  onApproveAll: () => void;
  onApproveAvailable: () => void;
  onRejectAll: () => void;
  onCancelRequest: () => void;
  onSaveDraft: () => void;
}

export function TransferApprovalToolbar({
  isPending,
  canSaveDraft,
  onApproveAll,
  onApproveAvailable,
  onRejectAll,
  onCancelRequest,
  onSaveDraft,
}: TransferApprovalToolbarProps) {
  return (
    <div
      className="relative z-0 -mx-1 px-1 py-3 bg-slate-50 border-y border-slate-200"
      data-approval-bulk-actions="true"
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
          Bulk quantity actions
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={onApproveAll}
            data-set-full-qty="true"
          >
            Set full qty
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={onApproveAvailable}
            data-set-available-qty="true"
          >
            Set available
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-red-700 border-red-200 hover:bg-red-50"
            disabled={isPending}
            onClick={onRejectAll}
          >
            Reject all
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-red-700 border-red-200 hover:bg-red-50"
            disabled={isPending}
            onClick={onCancelRequest}
          >
            Cancel entire request
          </Button>
          {canSaveDraft && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-slate-100"
              disabled={isPending}
              onClick={onSaveDraft}
            >
              Save draft
            </Button>
          )}
        </div>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Edit Approved Qty per line (zero rejects that line). These buttons only fill quantities —
        use <span className="font-medium text-gray-700">Generate transfer</span> below to finalize
        approval, then dispatch and receive in stages.
      </p>
    </div>
  );
}
