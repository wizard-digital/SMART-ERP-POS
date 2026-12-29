/**
 * Partner Transfer Movements — outbound dispatches and inbound posted receipts.
 */

import { Can } from '../../../authorization/Can';
import { useEffect, useMemo, useState } from 'react';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import Layout from '../../../components/Layout';
import { DateRangeFilter } from '../../../components/ui/DateRangeFilter';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { ReportBackLink } from '../../../components/reports/ReportBackLink';
import {
  AdaptivePage,
  AdaptiveReportFilters,
  AdaptiveReportShell,
  AdaptiveReportSummary,
  type AdaptiveReportMetric,
  useAdaptiveLayoutOptional,
} from '../../../components/adaptive';
import {
  REPORT_FILTER_CONTROL_CLASS,
  REPORT_FILTER_LABEL_CLASS,
  REPORT_PAGE_FRAME_CLASS,
  resolveReportDatePickersMode,
} from '../../../lib/adaptiveReports';
import apiClient from '../../../utils/api';
import { downloadFile } from '../../../utils/download';
import { getBusinessDate } from '../../../utils/businessDate';
import { formatCurrency } from '../../../utils/currency';
import { formatQtyWithUom } from '@shared/store-issue/issuePlan';

type DirectionFilter = 'ALL' | 'OUTBOUND' | 'INBOUND';

type MovementRow = {
  documentId: string;
  documentNumber: string;
  postingDate: string;
  direction: 'OUTBOUND' | 'INBOUND';
  status: string;
  partnerName: string;
  storeName: string | null;
  productId: string | null;
  productName: string;
  sku: string | null;
  quantity: number;
  uomName: string | null;
  amount: number;
  postedByName: string | null;
  lotNumber: string | null;
};

type MovementTotals = {
  outboundAmount: number;
  inboundAmount: number;
  netAmount: number;
  outboundQty: number;
  inboundQty: number;
  outboundLines: number;
  inboundLines: number;
};

type MovementReport = {
  startDate: string;
  endDate: string;
  rows: MovementRow[];
  totals: MovementTotals;
};

function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function directionLabel(direction: string): string {
  if (direction === 'OUTBOUND') return 'Outbound';
  if (direction === 'INBOUND') return 'Inbound';
  return direction;
}

function rowKey(row: MovementRow, index: number): string {
  return `${row.documentId}:${row.direction}:${row.productId ?? row.sku ?? index}:${index}`;
}

export default function PartnerTransferMovementsReportPage() {
  const today = getBusinessDate();
  const layout = useAdaptiveLayoutOptional();
  const datePickersMode = resolveReportDatePickersMode(layout?.tier ?? 'desktop');
  const [startDate, setStartDate] = useState(monthStart(today));
  const [endDate, setEndDate] = useState(today);
  const [direction, setDirection] = useState<DirectionFilter>('ALL');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [data, setData] = useState<MovementReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const handle = window.setTimeout(() => setAppliedSearch(search.trim()), 250);
    return () => window.clearTimeout(handle);
  }, [search]);

  useEffect(() => {
    const ac = new AbortController();
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiClient
      .get('/reports/inventory/partner-transfers', {
        signal: ac.signal,
        params: {
          startDate,
          endDate,
          direction,
          search: appliedSearch || undefined,
        },
      })
      .then((r) => {
        if (!cancelled) setData(r.data?.data as MovementReport);
      })
      .catch((e) => {
        if (cancelled || e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError' || e?.name === 'AbortError') {
          return;
        }
        setError(e?.response?.data?.error || e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [startDate, endDate, direction, appliedSearch, reloadKey]);

  const metrics: AdaptiveReportMetric[] = useMemo(() => {
    const totals = data?.totals;
    if (!totals) return [];
    return [
      {
        id: 'outbound',
        label: 'Outbound',
        value: formatCurrency(totals.outboundAmount),
        sub: `${totals.outboundLines.toLocaleString()} line(s)`,
        priority: 'primary',
      },
      {
        id: 'inbound',
        label: 'Inbound',
        value: formatCurrency(totals.inboundAmount),
        sub: `${totals.inboundLines.toLocaleString()} line(s)`,
        priority: 'primary',
      },
      {
        id: 'net',
        label: 'Net out',
        value: formatCurrency(totals.netAmount),
        sub: 'Outbound minus inbound',
        priority: 'primary',
        accent: true,
      },
      {
        id: 'qty',
        label: 'Qty moved',
        value: `${(totals.outboundQty + totals.inboundQty).toLocaleString()}`,
        sub: `${totals.outboundQty.toLocaleString()} out · ${totals.inboundQty.toLocaleString()} in`,
        priority: 'primary',
      },
    ];
  }, [data]);

  const exportQuery = useMemo(() => {
    const params = new URLSearchParams({ startDate, endDate, direction });
    if (appliedSearch) params.set('search', appliedSearch);
    return params.toString();
  }, [startDate, endDate, direction, appliedSearch]);

  const table = (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm" data-partner-transfer-movements="table">
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 backdrop-blur">
            <tr>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">Date</th>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">Document</th>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">Direction</th>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">Partner</th>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">Product</th>
              <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-slate-500">Qty</th>
              <th className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-slate-500">Amount</th>
              <th className="px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">Posted by</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(data?.rows || []).map((row, i) => {
              const inbound = row.direction === 'INBOUND';
              return (
                <tr key={rowKey(row, i)} className={inbound ? 'bg-emerald-50/40' : 'hover:bg-slate-50'}>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-700">{row.postingDate}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-medium text-slate-900">{row.documentNumber}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                        inbound ? 'bg-emerald-100 text-emerald-800' : 'bg-violet-100 text-violet-900'
                      }`}
                    >
                      {directionLabel(row.direction)}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-700">{row.partnerName}</td>
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-900">{row.productName}</div>
                    <div className="text-xs text-slate-500">
                      {row.sku || '—'}
                      {row.storeName ? ` · ${row.storeName}` : ''}
                      {row.lotNumber ? ` · Lot ${row.lotNumber}` : ''}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono">
                    {formatQtyWithUom(row.quantity, row.uomName)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-medium">
                    {formatCurrency(row.amount)}
                  </td>
                  <td className="px-3 py-2 text-slate-700">{row.postedByName || '—'}</td>
                </tr>
              );
            })}
            {data && data.rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-slate-500">
                  No partner transfer movements in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  const cards = (
    <div className="space-y-3" data-partner-transfer-movements="cards">
      {(data?.rows || []).map((row, i) => {
        const inbound = row.direction === 'INBOUND';
        return (
          <div
            key={rowKey(row, i)}
            className={`rounded-xl border bg-white p-4 shadow-sm ${
              inbound ? 'border-emerald-200' : 'border-slate-200'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-slate-900">{row.documentNumber}</div>
                <div className="text-xs text-slate-500">{row.postingDate} · {row.partnerName}</div>
              </div>
              <span
                className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${
                  inbound ? 'bg-emerald-100 text-emerald-800' : 'bg-violet-100 text-violet-900'
                }`}
              >
                {directionLabel(row.direction)}
              </span>
            </div>
            <div className="mt-2 text-sm font-medium text-slate-900">{row.productName}</div>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
              <span>{formatQtyWithUom(row.quantity, row.uomName)}</span>
              <span className="font-medium text-slate-900">{formatCurrency(row.amount)}</span>
            </div>
            <div className="mt-2 text-xs text-slate-500">Posted by {row.postedByName || '—'}</div>
          </div>
        );
      })}
      {data && data.rows.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          No partner transfer movements in this period.
        </div>
      ) : null}
    </div>
  );

  return (
    <Layout>
      <AdaptivePage
        className={REPORT_PAGE_FRAME_CLASS}
        title="Partner Transfer Movements"
        description="Stock that left via partner dispatch and arrived via partner import — by document, product, and cost."
        backLink={<ReportBackLink />}
        primaryActions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
              className="min-h-[var(--layout-touch-target)]"
            >
              {loading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
              Refresh
            </Button>
            <Can permission="reports.export">
            {data && (
              <Button
                variant="outline"
                size="sm"
                className="min-h-[var(--layout-touch-target)]"
                onClick={() => {
                  const headers = [
                    'Date',
                    'Document',
                    'Direction',
                    'Partner',
                    'Product',
                    'SKU',
                    'Qty',
                    'UoM',
                    'Amount',
                    'Posted by',
                    'Lot',
                  ];
                  const rows = data.rows.map((r) => [
                    r.postingDate,
                    r.documentNumber,
                    directionLabel(r.direction),
                    r.partnerName,
                    r.productName,
                    r.sku ?? '',
                    r.quantity,
                    r.uomName ?? '',
                    r.amount,
                    r.postedByName ?? '',
                    r.lotNumber ?? '',
                  ]);
                  const csv = [headers, ...rows].map((row) => row.map((v) => JSON.stringify(v)).join(',')).join('\n');
                  const a = Object.assign(document.createElement('a'), {
                    href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
                    download: `partner_transfer_movements_${startDate}_${endDate}.csv`,
                  });
                  a.click();
                }}
              >
                <Download className="mr-1.5 h-4 w-4" />
                CSV
              </Button>
            )}
            {data && (
              <Button
                variant="outline"
                size="sm"
                className="min-h-[var(--layout-touch-target)]"
                onClick={async () => {
                  try {
                    await downloadFile(
                      `/reports/inventory/partner-transfers?${exportQuery}&format=pdf`,
                      `partner_transfer_movements_${startDate}_${endDate}.pdf`,
                    );
                  } catch (err) {
                    alert(err instanceof Error ? err.message : 'Failed to export PDF');
                  }
                }}
              >
                <Download className="mr-1.5 h-4 w-4" />
                PDF
              </Button>
            )}
            </Can>
          </div>
        }
        toolbar={
          <AdaptiveReportFilters
            primary={
              <div className="space-y-3">
                <DateRangeFilter
                  startDate={startDate}
                  endDate={endDate}
                  onStartDateChange={setStartDate}
                  onEndDateChange={setEndDate}
                  defaultPreset="THIS_MONTH"
                  pickersMode={datePickersMode}
                />
                <div className="min-w-0">
                  <label className={REPORT_FILTER_LABEL_CLASS} htmlFor="pt-movements-direction">
                    Direction
                  </label>
                  <select
                    id="pt-movements-direction"
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as DirectionFilter)}
                    className={REPORT_FILTER_CONTROL_CLASS}
                    data-pt-movements-direction="true"
                  >
                    <option value="ALL">All directions</option>
                    <option value="OUTBOUND">Outbound</option>
                    <option value="INBOUND">Inbound</option>
                  </select>
                </div>
              </div>
            }
            secondary={
              <div className="min-w-0">
                <label className={REPORT_FILTER_LABEL_CLASS} htmlFor="pt-movements-search">
                  Search
                </label>
                <Input
                  id="pt-movements-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Document, partner, product, lot"
                  className={REPORT_FILTER_CONTROL_CLASS}
                />
              </div>
            }
          />
        }
      >
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>
        )}

        {loading && !data && (
          <div className="flex items-center justify-center gap-2 py-16 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
            Loading report…
          </div>
        )}

        {data && (
          <AdaptiveReportShell
            detailLabel="Partner transfer movements"
            summary={<AdaptiveReportSummary metrics={metrics} />}
            table={table}
            cards={cards}
            reducedTable={table}
          />
        )}
      </AdaptivePage>
    </Layout>
  );
}
