/**
 * Settings → Sales Departments — tenant-owned revenue centers + attribution policy.
 * Uses shared Settings chrome (Card / Switch / Button / Input / Table).
 */

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiClient, getErrorMessage } from '../../../utils/api';
import type { ApiResponse } from '../../../utils/api';
import { useHasPermission } from '../../../authorization/useAuthorization';
import SalesDepartmentSelect from '../../../components/sales-departments/SalesDepartmentSelect';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card';
import { Switch } from '../../../components/ui/switch';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Badge } from '../../../components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../../components/ui/table';

interface SalesDepartment {
  id: string;
  code: string;
  name: string;
  description: string | null;
  parentId: string | null;
  isActive: boolean;
  archivedAt: string | null;
}

interface Policy {
  reportingEnabled: boolean;
  stationMappingEnabled: boolean;
  mandatoryAttribution: boolean;
  fallbackDepartmentId: string | null;
}

function PolicyToggle({
  id,
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <Label htmlFor={id} className="text-sm font-normal text-gray-700 cursor-pointer">
        {label}
      </Label>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className={checked ? 'bg-blue-600' : 'bg-gray-300'}
      />
    </div>
  );
}

export default function SalesDepartmentsTab() {
  const qc = useQueryClient();
  const canManage = useHasPermission('sales_departments.manage');
  const canRead = useHasPermission('sales_departments.read');

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');

  const { data: departments = [], isLoading } = useQuery({
    queryKey: ['sales-departments'],
    enabled: canRead || canManage,
    queryFn: async () => {
      const res = await apiClient.get<ApiResponse>('sales-departments');
      return (res.data?.data ?? []) as SalesDepartment[];
    },
  });

  const { data: policy } = useQuery({
    queryKey: ['sales-departments', 'policy'],
    enabled: canRead || canManage,
    queryFn: async () => {
      const res = await apiClient.get<ApiResponse>('sales-departments/policy');
      return res.data?.data as Policy | undefined;
    },
  });

  const createMut = useMutation({
    mutationFn: async () => {
      await apiClient.post('sales-departments', {
        code,
        name,
        parentId: parentId || null,
      });
    },
    onSuccess: () => {
      setCode('');
      setName('');
      setParentId('');
      toast.success('Sales Department created');
      qc.invalidateQueries({ queryKey: ['sales-departments'] });
    },
    onError: (e: unknown) => {
      toast.error(getErrorMessage(e) || 'Failed to create department');
    },
  });

  const policyMut = useMutation({
    mutationFn: async (patch: Partial<Policy>) => {
      await apiClient.put('sales-departments/policy', patch);
    },
    onSuccess: () => {
      toast.success('Attribution policy updated');
      qc.invalidateQueries({ queryKey: ['sales-departments', 'policy'] });
    },
    onError: (e: unknown) => {
      toast.error(getErrorMessage(e) || 'Failed to update policy');
    },
  });

  const archiveMut = useMutation({
    mutationFn: async (id: string) => {
      await apiClient.post(`sales-departments/${id}/archive`, {});
    },
    onSuccess: () => {
      toast.success('Department archived');
      qc.invalidateQueries({ queryKey: ['sales-departments'] });
    },
    onError: (e: unknown) => {
      toast.error(getErrorMessage(e) || 'Failed to archive');
    },
  });

  const activeParents = useMemo(
    () => departments.filter((d) => d.isActive && !d.archivedAt),
    [departments]
  );

  if (!canRead && !canManage) {
    return (
      <div
        className="rounded-lg bg-white p-8 text-center text-gray-500 shadow-sm"
        data-testid="sales-departments-denied"
      >
        You do not have permission to view Sales Departments.
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="sales-departments-page">
      <div>
        <h2 className="text-xl font-semibold text-gray-900">Sales Departments</h2>
        <p className="mt-1 text-sm text-gray-600">
          Define your own revenue centers. Names are entirely tenant-owned — the system never seeds
          hotel, supermarket, pharmacy, or other business-type departments.
        </p>
      </div>

      {policy && (
        <Card data-testid="sales-departments-policy">
          <CardHeader>
            <CardTitle className="text-lg">Attribution policy</CardTitle>
            <CardDescription>
              Control reporting, station mapping, mandatory attribution, and the fallback department.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            <PolicyToggle
              id="sd-reporting"
              label="Enable Sales Department reporting"
              checked={policy.reportingEnabled}
              disabled={!canManage || policyMut.isPending}
              onCheckedChange={(checked) => policyMut.mutate({ reportingEnabled: checked })}
            />
            <PolicyToggle
              id="sd-station-mapping"
              label="Allow restaurant station → department mapping (off by default)"
              checked={policy.stationMappingEnabled}
              disabled={!canManage || policyMut.isPending}
              onCheckedChange={(checked) => policyMut.mutate({ stationMappingEnabled: checked })}
            />
            <PolicyToggle
              id="sd-mandatory"
              label="Require department attribution on every sale line"
              checked={policy.mandatoryAttribution}
              disabled={!canManage || policyMut.isPending}
              onCheckedChange={(checked) => policyMut.mutate({ mandatoryAttribution: checked })}
            />
            <div className="max-w-md space-y-2 pt-3">
              <Label htmlFor="sd-fallback">
                Fallback department (used when no product/category/register/station default matches)
              </Label>
              <SalesDepartmentSelect
                id="sd-fallback"
                value={policy.fallbackDepartmentId}
                onChange={(id) => policyMut.mutate({ fallbackDepartmentId: id })}
                allowEmpty
                emptyLabel="No fallback (Unassigned)"
                disabled={!canManage || policyMut.isPending}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm"
              />
            </div>
          </CardContent>
        </Card>
      )}

      {canManage && (
        <Card data-testid="sales-departments-create">
          <CardHeader>
            <CardTitle className="text-lg">New department</CardTitle>
            <CardDescription>Create a code and name; optional parent for hierarchy.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3 sm:grid-cols-4 sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                createMut.mutate();
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="sd-code">Code</Label>
                <Input
                  id="sd-code"
                  placeholder="e.g. FNB"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sd-name">Name</Label>
                <Input
                  id="sd-name"
                  placeholder="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sd-parent">Parent</Label>
                <select
                  id="sd-parent"
                  className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm"
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                >
                  <option value="">No parent</option>
                  {activeParents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.code} — {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <Button type="submit" disabled={createMut.isPending}>
                {createMut.isPending ? 'Creating…' : 'Create'}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card data-testid="sales-departments-list">
        <CardHeader>
          <CardTitle className="text-lg">Departments</CardTitle>
          <CardDescription>
            Historical sales keep their department snapshots after archive.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 sm:p-0">
          {isLoading ? (
            <div className="p-8 text-center text-gray-400">Loading…</div>
          ) : departments.length === 0 ? (
            <div className="p-8 text-center text-gray-400">
              No Sales Departments yet. Create any structure your business needs.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Parent</TableHead>
                  <TableHead>Status</TableHead>
                  {canManage && <TableHead>Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {departments.map((d) => {
                  const parent = departments.find((p) => p.id === d.parentId);
                  return (
                    <TableRow key={d.id}>
                      <TableCell className="font-mono text-xs">{d.code}</TableCell>
                      <TableCell className="font-medium text-gray-900">{d.name}</TableCell>
                      <TableCell className="text-gray-500">{parent?.name || '—'}</TableCell>
                      <TableCell>
                        {d.archivedAt ? (
                          <Badge variant="secondary">Archived</Badge>
                        ) : d.isActive ? (
                          <Badge variant="default" className="bg-blue-600 hover:bg-blue-600">
                            Active
                          </Badge>
                        ) : (
                          <Badge variant="outline">Inactive</Badge>
                        )}
                      </TableCell>
                      {canManage && (
                        <TableCell>
                          {!d.archivedAt && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="text-red-600 hover:text-red-700 hover:bg-red-50"
                              onClick={() => {
                                if (
                                  confirm(
                                    `Archive ${d.code}? Historical sales keep their snapshots.`
                                  )
                                ) {
                                  archiveMut.mutate(d.id);
                                }
                              }}
                            >
                              Archive
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
