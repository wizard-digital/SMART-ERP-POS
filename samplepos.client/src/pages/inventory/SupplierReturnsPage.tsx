/**
 * Supplier Returns worklist — all RGRNs across suppliers.
 * Nested under Receiving: Inventory → Goods Receipts → Returns.
 * Route: /inventory/goods-receipts/returns
 *
 * Chrome inherits AdaptivePage / AdaptiveToolbar / AdaptiveFacetChips SSOT
 * (same contract as Goods Receipts / Movement History).
 */
import { useHasPermission } from '../../authorization/useAuthorization';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { toast } from 'sonner';
import {
  useCreateCreditNoteFromReturn,
  usePostReturnGrn,
  useReturnGrns,
  unwrapReturnGrnListPayload,
  type ReturnGrnRecord,
} from '../../hooks/useReturnGrn';
import { formatCurrency } from '../../utils/currency';
import { handleApiError } from '../../utils/errorHandler';
import { Button } from '../../components/ui/button';
import { InventoryColumnPicker } from '../../components/inventory/InventoryColumnPicker';
import { useInventoryColumnPrefs } from '../../hooks/useInventoryColumnPrefs';
import {
  AdaptivePage,
  AdaptiveToolbar,
  AdaptiveSearch,
  AdaptiveFacetChips,
  AdaptiveKpiStrip,
  AdaptiveRowActions,
} from '../../components/adaptive';
import {
  ADAPTIVE_PAGE_PAD_CLASS,
  ADAPTIVE_TOOLBAR_CARD_CLASS,
  ADAPTIVE_WORKLIST_DENSITY,
  ADAPTIVE_WORKLIST_SEARCH_DEBOUNCE_MS,
  INVENTORY_WORKLIST_TABLE_CLASS,
  INVENTORY_COL_FILL_CLASS,
  INVENTORY_COL_FIT_CLASS,
} from '../../lib/adaptiveDashboard';
import {
  canCreateSupplierCreditNoteFromReturn,
  isSupplierReturnNeedsAttention,
  resolveSupplierReturnActionStatus,
  supplierReturnActionHint,
  supplierReturnActionLabel,
  SUPPLIER_RETURNS_DEFAULT_FILTER,
  type SupplierReturnActionStatus,
} from '@shared/domain/supplierReturnWorklist';
import type { ReceivingWorkbenchContext } from './ReceivingWorkbench';

type AttentionFilter = 'attention' | 'all' | 'draft' | 'posted';

function formatDate(d: string | null | undefined): string {
  if (!d) return '—';
  return d.includes('T') ? d.slice(0, 10) : d;
}

function actionBadge(row: ReturnGrnRecord): { label: string; className: string; hint: string } {
  const status: SupplierReturnActionStatus =
    row.actionStatus &&
    ['DRAFT', 'NEED_BILL', 'NEED_SCN', 'HAS_SCN', 'COMPLETE'].includes(row.actionStatus)
      ? row.actionStatus
      : resolveSupplierReturnActionStatus(row);

  const styles: Record<SupplierReturnActionStatus, string> = {
    DRAFT: 'bg-slate-100 text-slate-800',
    NEED_BILL: 'bg-amber-100 text-amber-900',
    NEED_SCN: 'bg-rose-100 text-rose-900',
    HAS_SCN: 'bg-blue-100 text-blue-900',
    COMPLETE: 'bg-emerald-100 text-emerald-900',
  };
  return {
    label: supplierReturnActionLabel(row, status),
    className: styles[status],
    hint: supplierReturnActionHint(row, status),
  };
}

export default function SupplierReturnsPage() {
  const navigate = useNavigate();
  const workbench = useOutletContext<ReceivingWorkbenchContext | null>();
  const embedded = Boolean(workbench?.embedded);
  const columnPrefs = useInventoryColumnPrefs('supplier-returns');
  const { show: showCol } = columnPrefs;

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filter, setFilter] = useState<AttentionFilter>(SUPPLIER_RETURNS_DEFAULT_FILTER);
  const limit = 50;

  useEffect(() => {
    const timer = setTimeout(
      () => setDebouncedSearch(search.trim()),
      ADAPTIVE_WORKLIST_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const listParams = useMemo(() => {
    const base: {
      page: number;
      limit: number;
      search?: string;
      status?: string;
      needsAttention?: boolean;
    } = { page, limit };
    if (debouncedSearch) base.search = debouncedSearch;
    if (filter === 'attention') base.needsAttention = true;
    if (filter === 'draft') base.status = 'DRAFT';
    if (filter === 'posted') base.status = 'POSTED';
    return base;
  }, [page, debouncedSearch, filter]);

  const { data, isLoading, isFetching, error, refetch } = useReturnGrns(listParams);
  const postRgrn = usePostReturnGrn();
  const canPostReturn = useHasPermission('inventory.create');
  const canRaiseCreditNote = useHasPermission('suppliers.create');
  const canOpenCreditNotes = useHasPermission('accounting.read');
  const createCn = useCreateCreditNoteFromReturn();

  const { rows, pagination: listPagination } = useMemo(
    () => unwrapReturnGrnListPayload(data),
    [data],
  );
  const total = Number(listPagination?.total) || rows.length;
  const totalPages = Math.max(
    1,
    Number(listPagination?.totalPages) || Math.ceil(total / limit) || 1,
  );
  const attentionCount = rows.filter((r) => isSupplierReturnNeedsAttention(r)).length;

  return (
    <div data-testid="supplier-returns-worklist" data-supplier-returns-page="true">
      <AdaptivePage
        className={ADAPTIVE_PAGE_PAD_CLASS}
        hideTitle={embedded}
        title={embedded ? undefined : 'Supplier returns'}
        description={
          embedded
            ? undefined
            : 'All return-to-supplier documents (RGRN) across suppliers.'
        }
        densityOverride={ADAPTIVE_WORKLIST_DENSITY}
        toolbarInline={!embedded}
        toolbar={
          <div className={ADAPTIVE_TOOLBAR_CARD_CLASS} data-returns-filters="true">
            <AdaptiveToolbar
              modeOverride="compact"
              leading={
                <AdaptiveSearch
                  value={search}
                  onChange={setSearch}
                  placeholder="RGRN #, GR #, supplier, reason…"
                  label="Search supplier returns"
                  presentationOverride="compact"
                />
              }
              facets={
                <AdaptiveFacetChips
                  aria-label="Return status"
                  items={[
                    {
                      id: 'attention',
                      label: 'Needs credit note',
                      tone: 'amber',
                      active: filter === 'attention',
                      onSelect: () => {
                        setFilter('attention');
                        setPage(1);
                      },
                    },
                    {
                      id: 'all',
                      label: 'All returns',
                      tone: 'neutral',
                      active: filter === 'all',
                      onSelect: () => {
                        setFilter('all');
                        setPage(1);
                      },
                    },
                    {
                      id: 'posted',
                      label: 'Posted',
                      tone: 'emerald',
                      active: filter === 'posted',
                      onSelect: () => {
                        setFilter('posted');
                        setPage(1);
                      },
                    },
                    {
                      id: 'draft',
                      label: 'Draft',
                      tone: 'slate',
                      active: filter === 'draft',
                      onSelect: () => {
                        setFilter('draft');
                        setPage(1);
                      },
                    },
                  ]}
                />
              }
              more={
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => refetch()}
                    disabled={isFetching}
                    data-returns-refresh="true"
                  >
                    Refresh
                  </button>
                  <Link to="/accounting/credit-debit-notes" role="menuitem">
                    Credit notes
                  </Link>
                  <InventoryColumnPicker
                    presentation="menu"
                    catalog={columnPrefs.catalog}
                    visibleIds={columnPrefs.visibleIds}
                    visibleCount={columnPrefs.visibleCount}
                    totalCount={columnPrefs.totalCount}
                    onToggle={columnPrefs.toggle}
                    onResetDefaults={columnPrefs.resetDefaults}
                  />
                </>
              }
            />
          </div>
        }
      >
        <AdaptiveKpiStrip
          items={[
            { id: 'page-rows', label: 'Rows (page)', value: rows.length },
            { id: 'total', label: 'Total matching', value: total },
            {
              id: 'open-scn',
              label: 'Open (no SCN)',
              value: attentionCount,
              valueClassName: 'text-rose-800',
            },
          ]}
        />

        {error && (
          <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-100 rounded-md px-3 py-2">
            {(error as Error).message || 'Failed to load supplier returns'}
          </p>
        )}

        <div className="bg-white border rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className={`${INVENTORY_WORKLIST_TABLE_CLASS} text-sm`} data-inventory-worklist-table="true">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  {showCol('return') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FILL_CLASS}`}>Return</th>
                  ) : null}
                  {showCol('date') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FIT_CLASS}`}>Date</th>
                  ) : null}
                  {showCol('supplier') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FIT_CLASS}`}>Supplier</th>
                  ) : null}
                  {showCol('sourceGr') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FIT_CLASS}`}>Source GR</th>
                  ) : null}
                  {showCol('amount') ? (
                    <th className={`px-3 py-3 font-medium text-right ${INVENTORY_COL_FIT_CLASS}`}>Amount</th>
                  ) : null}
                  {showCol('nextStep') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FIT_CLASS}`}>Next step</th>
                  ) : null}
                  {showCol('billScn') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FIT_CLASS}`}>Bill / SCN</th>
                  ) : null}
                  {showCol('actions') ? (
                    <th className={`px-3 py-3 font-medium ${INVENTORY_COL_FIT_CLASS}`}>Actions</th>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {isLoading && (
                  <tr>
                    <td colSpan={columnPrefs.visibleCount} className="px-3 py-10 text-center text-gray-500">
                      Loading supplier returns…
                    </td>
                  </tr>
                )}
                {!isLoading && rows.length === 0 && (
                  <tr>
                    <td colSpan={columnPrefs.visibleCount} className="px-3 py-10 text-center text-gray-500">
                      {filter === 'attention'
                        ? 'No posted returns waiting for a credit note.'
                        : 'No supplier returns match these filters.'}
                    </td>
                  </tr>
                )}
                {rows.map((row) => {
                  const badge = actionBadge(row);
                  const canCreateCn = canCreateSupplierCreditNoteFromReturn(row);
                  const rowActions = [
                    ...(canPostReturn && row.status === 'DRAFT'
                      ? [
                          {
                            id: 'post',
                            label: 'Post return',
                            tone: 'warning' as const,
                            appearance: 'link' as const,
                            disabled: postRgrn.isPending,
                            onClick: () =>
                              postRgrn.mutate(row.id, {
                                onSuccess: () => toast.success(`${row.returnGrnNumber} posted`),
                                onError: (err) =>
                                  handleApiError(err, { fallback: 'Failed to post return' }),
                              }),
                          },
                        ]
                      : []),
                    ...(canRaiseCreditNote && canCreateCn
                      ? [
                          {
                            id: 'scn',
                            label: 'Create credit note',
                            tone: 'primary' as const,
                            appearance: 'link' as const,
                            disabled: createCn.isPending,
                            onClick: () =>
                              createCn.mutate(row.id, {
                                onSuccess: (res) => {
                                  const num = (
                                    res as {
                                      data?: { data?: { creditNoteNumber?: string } };
                                    }
                                  )?.data?.data?.creditNoteNumber;
                                  toast.success(
                                    `Credit note ${num ?? ''} created. Apply it under Credit Notes if needed.`,
                                    { duration: 6000 },
                                  );
                                },
                                onError: (err) =>
                                  handleApiError(err, {
                                    fallback: 'Failed to create credit note',
                                  }),
                              }),
                          },
                        ]
                      : []),
                    ...(canOpenCreditNotes && row.hasCreditNote
                      ? [
                          {
                            id: 'open-cn',
                            label: 'Open credit notes',
                            tone: 'muted' as const,
                            appearance: 'link' as const,
                            onClick: () => {
                              navigate('/accounting/credit-debit-notes');
                            },
                          },
                        ]
                      : []),
                  ];
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-50/80"
                      data-testid={`rgrn-row-${row.returnGrnNumber}`}
                    >
                      {showCol('return') ? (
                        <td className={`px-3 py-3 ${INVENTORY_COL_FILL_CLASS}`}>
                          <div className="font-medium text-slate-900 truncate min-w-0">{row.returnGrnNumber}</div>
                          <div className="text-xs text-slate-500 truncate min-w-0" title={row.reason}>
                            {row.reason || '—'}
                          </div>
                        </td>
                      ) : null}
                      {showCol('date') ? (
                        <td className={`px-3 py-3 ${INVENTORY_COL_FIT_CLASS}`}>{formatDate(row.returnDate)}</td>
                      ) : null}
                      {showCol('supplier') ? (
                        <td className={`px-3 py-3 ${INVENTORY_COL_FIT_CLASS}`}>{row.supplierName || '—'}</td>
                      ) : null}
                      {showCol('sourceGr') ? (
                        <td className={`px-3 py-3 ${INVENTORY_COL_FIT_CLASS}`}>
                          <Link
                            to="/inventory/goods-receipts"
                            className="text-teal-700 hover:underline font-medium"
                            title="Open Receipts tab for this GR"
                          >
                            {row.grNumber || row.grnNumber || '—'}
                          </Link>
                        </td>
                      ) : null}
                      {showCol('amount') ? (
                        <td className={`px-3 py-3 text-right tabular-nums ${INVENTORY_COL_FIT_CLASS}`}>
                          {formatCurrency(Number(row.totalAmount) || 0)}
                        </td>
                      ) : null}
                      {showCol('nextStep') ? (
                        <td className={`px-3 py-3 ${INVENTORY_COL_FIT_CLASS}`}>
                          <span
                            className={`inline-flex text-xs font-medium px-2 py-1 rounded-full ${badge.className}`}
                            title={badge.hint}
                          >
                            {badge.label}
                          </span>
                        </td>
                      ) : null}
                      {showCol('billScn') ? (
                        <td className={`px-3 py-3 text-xs text-slate-600 ${INVENTORY_COL_FIT_CLASS}`}>
                          <div>Bill: {row.supplierBillNumber || (row.hasSupplierBill ? 'yes' : '—')}</div>
                          <div>
                            SCN:{' '}
                            {row.creditNoteNumber
                              ? `${row.creditNoteNumber}${row.creditNoteStatus ? ` (${row.creditNoteStatus})` : ''}`
                              : '—'}
                          </div>
                        </td>
                      ) : null}
                      {showCol('actions') ? (
                        <td className={`px-3 py-3 ${INVENTORY_COL_FIT_CLASS}`}>
                          <AdaptiveRowActions actions={rowActions} />
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
          <span>
            Page {page} of {totalPages}
            {isFetching ? ' · updating…' : ''}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      </AdaptivePage>
    </div>
  );
}
