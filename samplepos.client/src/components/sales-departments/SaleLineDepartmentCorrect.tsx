/**
 * Authorized Sales Department attribution correction on a sale line.
 * Requires sales_departments.correct. Writes history — never silent rewrite.
 */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, getErrorMessage } from '../../utils/api';
import type { ApiResponse } from '../../utils/api';
import { useHasPermission } from '../../authorization/useAuthorization';
import SalesDepartmentSelect from './SalesDepartmentSelect';
import { toast } from 'react-hot-toast';

export type SaleLineDeptFields = {
  id?: string;
  salesDepartmentId?: string | null;
  sales_department_id?: string | null;
  salesDepartmentCode?: string | null;
  sales_department_code?: string | null;
  salesDepartmentName?: string | null;
  sales_department_name?: string | null;
  salesDepartmentAttributionSource?: string | null;
  sales_department_attribution_source?: string | null;
};

function deptLabel(item: SaleLineDeptFields): string {
  const name = item.salesDepartmentName || item.sales_department_name;
  const code = item.salesDepartmentCode || item.sales_department_code;
  const source =
    item.salesDepartmentAttributionSource || item.sales_department_attribution_source;
  if (name || code) {
    return `${code || '—'}${name ? ` — ${name}` : ''}${source ? ` (${source})` : ''}`;
  }
  return source === 'LEGACY' || !source ? 'Unassigned (Legacy)' : 'Unassigned';
}

type Props = {
  item: SaleLineDeptFields;
  onCorrected?: () => void;
};

export default function SaleLineDepartmentCorrect({ item, onCorrected }: Props) {
  const canCorrect = useHasPermission('sales_departments.correct');
  const saleItemId = item.id;
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [newDepartmentId, setNewDepartmentId] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const historyQuery = useQuery({
    queryKey: ['sales-department-corrections', saleItemId],
    enabled: open && !!saleItemId && canCorrect,
    queryFn: async () => {
      const res = await apiClient.get<ApiResponse>('sales-departments/corrections', {
        params: { saleItemId },
      });
      return (res.data?.data ?? []) as Array<{
        id: string;
        oldSalesDepartmentCode: string | null;
        newSalesDepartmentCode: string | null;
        reason: string;
        correctedByName: string | null;
        correctedAt: string;
      }>;
    },
  });

  const correctMut = useMutation({
    mutationFn: async () => {
      if (!saleItemId || !newDepartmentId || !reason.trim()) {
        throw new Error('Department and reason are required');
      }
      await apiClient.post('sales-departments/corrections', {
        saleItemId,
        newDepartmentId,
        reason: reason.trim(),
      });
    },
    onSuccess: () => {
      toast.success('Department attribution corrected');
      setOpen(false);
      setReason('');
      setNewDepartmentId(null);
      void qc.invalidateQueries({ queryKey: ['sales-department-corrections', saleItemId] });
      onCorrected?.();
    },
    onError: (e: unknown) => toast.error(getErrorMessage(e) || 'Correction failed'),
  });

  return (
    <div className="text-xs text-gray-700 space-y-1">
      <div>{deptLabel(item)}</div>
      {canCorrect && saleItemId && (
        <button
          type="button"
          className="text-indigo-700 hover:underline"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? 'Cancel' : 'Correct department'}
        </button>
      )}
      {open && (
        <div className="mt-2 p-3 border border-indigo-200 rounded-lg bg-indigo-50 space-y-2 max-w-sm">
          <SalesDepartmentSelect
            value={newDepartmentId}
            onChange={setNewDepartmentId}
            allowEmpty
            emptyLabel="Select department"
          />
          <textarea
            className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
            rows={2}
            placeholder="Reason (required)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button
            type="button"
            disabled={correctMut.isPending || !newDepartmentId || !reason.trim()}
            className="px-3 py-1.5 rounded bg-indigo-700 text-white text-xs font-medium disabled:opacity-40"
            onClick={() => correctMut.mutate()}
          >
            Save correction
          </button>
          {historyQuery.data && historyQuery.data.length > 0 && (
            <div className="pt-2 border-t border-indigo-100 space-y-1">
              <div className="font-medium text-gray-600">History</div>
              {historyQuery.data.map((h) => (
                <div key={h.id} className="text-[11px] text-gray-600">
                  {h.oldSalesDepartmentCode || 'UNASSIGNED'} → {h.newSalesDepartmentCode} ·{' '}
                  {h.correctedByName || 'user'} · {new Date(h.correctedAt).toLocaleString()}
                  <div className="italic">{h.reason}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
