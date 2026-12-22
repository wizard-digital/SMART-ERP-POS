/**
 * Searchable Sales Department picker — tenant-owned list, no hardcoded names.
 */

import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../utils/api';
import type { ApiResponse } from '../../utils/api';

export interface SalesDepartmentOption {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  archivedAt: string | null;
}

interface SalesDepartmentSelectProps {
  value: string | null | undefined;
  onChange: (departmentId: string | null) => void;
  disabled?: boolean;
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
  id?: string;
}

export default function SalesDepartmentSelect({
  value,
  onChange,
  disabled = false,
  allowEmpty = true,
  emptyLabel = 'No default (Unassigned if no other rule)',
  className = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm',
  id,
}: SalesDepartmentSelectProps) {
  const { data: departments = [], isLoading } = useQuery({
    queryKey: ['sales-departments', 'active'],
    queryFn: async () => {
      const res = await apiClient.get<ApiResponse>('sales-departments', {
        params: { activeOnly: true },
      });
      return (res.data?.data ?? []) as SalesDepartmentOption[];
    },
    staleTime: 60_000,
  });

  return (
    <select
      id={id}
      className={className}
      disabled={disabled || isLoading}
      value={value || ''}
      onChange={(e) => onChange(e.target.value ? e.target.value : null)}
    >
      {allowEmpty && <option value="">{emptyLabel}</option>}
      {departments.map((d) => (
        <option key={d.id} value={d.id}>
          {d.code} — {d.name}
        </option>
      ))}
    </select>
  );
}
