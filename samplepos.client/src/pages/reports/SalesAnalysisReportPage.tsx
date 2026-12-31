/**
 * Sales Analysis — modern responsive designer.
 * Business logic: dimension presets, share-of-total, ranking, margin health, Pareto insight.
 */

import { Can } from '../../authorization/Can';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { shouldRestrictSalesToOwnUser } from '@shared/authorization/salesPolicy';
import Layout from '../../components/Layout';
import { api, apiClient } from '../../utils/api';
import type { ApiResponse } from '../../utils/api';
import { downloadFile } from '../../utils/download';
import { printReportDocument } from '../../lib/print';
import {
  AdaptiveReportShell,
  AdaptiveReportSummary,
  type AdaptiveReportMetric,
} from '../../components/adaptive';
import { CustomerReceiptsByDayPanel } from '../../components/reports/CustomerReceiptsByDayPanel';
import { ReportBackLink } from '../../components/reports/ReportBackLink';
import { DateRangeFilter } from '../../components/ui/DateRangeFilter';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { getBusinessDate } from '../../utils/businessDate';
import { formatCurrency } from '../../utils/currency';
import {
  AlertTriangle,
  ArrowDownWideNarrow,
  Columns3,
  FileSpreadsheet,
  FileText,
  HandCoins,
  Landmark,
  Lightbulb,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';

function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

type GroupBy =
  | 'day'
  | 'week'
  | 'month'
  | 'cashier'
  | 'payment_method'
  | 'product'
  | 'category'
  | 'customer';

type SortKey =
  | 'netRevenue'
  | 'totalSales'
  | 'grossProfit'
  | 'profitMargin'
  | 'totalQuantitySold'
  | 'transactionCount'
  | 'period';

type TopN = 'all' | '10' | '20';

type SalesRow = {
  period: string;
  category?: string | null;
  totalSales: number;
  totalDiscounts: number;
  netRevenue: number;
  totalCost: number;
  grossProfit: number;
  profitMargin: number;
  transactionCount: number;
  averageTransactionValue: number;
  totalQuantitySold: number;
};

type SalesSummary = {
  totalSales: number;
  totalDiscounts: number;
  netRevenue: number;
  totalCost: number;
  grossProfit: number;
  profitMargin: number;
  averageDiscountRate: number;
  totalTransactions: number;
  totalQuantitySold: number;
};

type ReceiptsBreakdown = {
  arCollections: {
    totalCollected: number;
    paymentCount: number;
    customerCount: number;
    byDay: Array<{
      businessDate: string;
      totalAmount: number;
      receiptCount: number;
      lines: Array<{
        businessDate: string;
        customerId: string;
        customerNumber: string;
        customerName: string;
        documentNumber: string;
        paymentMethod: string;
        amount: number;
      }>;
    }>;
  };
  customerDeposits: {
    totalDeposited: number;
    depositCount: number;
    customerCount: number;
    byDay: Array<{
      businessDate: string;
      totalAmount: number;
      receiptCount: number;
      lines: Array<{
        businessDate: string;
        customerId: string;
        customerNumber: string;
        customerName: string;
        documentNumber: string;
        paymentMethod: string;
        amount: number;
      }>;
    }>;
  };
};

type EnrichedRow = SalesRow & {
  shareOfNet: number;
  cumulativeShare: number;
  rank: number;
};

const STORAGE_KEY = 'sales-analysis-layout-v2';
const COST_COLUMN_IDS = new Set(['totalCost', 'grossProfit', 'profitMargin']);

const DIMENSIONS: Array<{
  id: GroupBy;
  label: string;
  short: string;
  periodLabel: string;
  group: 'Time' | 'People' | 'Payments' | 'Catalog';
  hint: string;
  defaultSort: SortKey;
}> = [
  {
    id: 'day',
    label: 'By day',
    short: 'Day',
    periodLabel: 'Date',
    group: 'Time',
    hint: 'Daily run-rate and trend',
    defaultSort: 'period',
  },
  {
    id: 'week',
    label: 'By week',
    short: 'Week',
    periodLabel: 'Week',
    group: 'Time',
    hint: 'Week-over-week rhythm',
    defaultSort: 'period',
  },
  {
    id: 'month',
    label: 'By month',
    short: 'Month',
    periodLabel: 'Month',
    group: 'Time',
    hint: 'Monthly close view',
    defaultSort: 'period',
  },
  {
    id: 'cashier',
    label: 'By user / cashier',
    short: 'Cashier',
    periodLabel: 'Cashier',
    group: 'People',
    hint: 'Who closed the sales',
    defaultSort: 'netRevenue',
  },
  {
    id: 'customer',
    label: 'By customer',
    short: 'Customer',
    periodLabel: 'Customer',
    group: 'People',
    hint: 'Who bought',
    defaultSort: 'netRevenue',
  },
  {
    id: 'payment_method',
    label: 'By payment type',
    short: 'Payment',
    periodLabel: 'Payment',
    group: 'Payments',
    hint: 'Cash / card / MoMo mix',
    defaultSort: 'netRevenue',
  },
  {
    id: 'category',
    label: 'By item category',
    short: 'Category',
    periodLabel: 'Category',
    group: 'Catalog',
    hint: 'What category sold',
    defaultSort: 'netRevenue',
  },
  {
    id: 'product',
    label: 'By product',
    short: 'Product',
    periodLabel: 'Product',
    group: 'Catalog',
    hint: 'SKU / item performance',
    defaultSort: 'netRevenue',
  },
];

const PRESETS: Array<{ id: string; label: string; groupBy: GroupBy; topN: TopN }> = [
  { id: 'daily', label: 'Daily pulse', groupBy: 'day', topN: 'all' },
  { id: 'mix', label: 'Payment mix', groupBy: 'payment_method', topN: 'all' },
  { id: 'cat', label: 'Category mix', groupBy: 'category', topN: 'all' },
  { id: 'top-sku', label: 'Top products', groupBy: 'product', topN: '10' },
  { id: 'team', label: 'Cashier score', groupBy: 'cashier', topN: 'all' },
];

const COLUMN_DEFS: Array<{
  id: keyof SalesRow | 'shareOfNet' | 'rank';
  label: string;
  money?: boolean;
  pct?: boolean;
  productOnly?: boolean;
  computed?: boolean;
}> = [
  { id: 'rank', label: '#', computed: true },
  { id: 'period', label: 'Group' },
  { id: 'category', label: 'Category', productOnly: true },
  { id: 'transactionCount', label: 'Tickets' },
  { id: 'totalQuantitySold', label: 'Qty' },
  { id: 'totalSales', label: 'Gross', money: true },
  { id: 'totalDiscounts', label: 'Discount', money: true },
  { id: 'netRevenue', label: 'Net', money: true },
  { id: 'shareOfNet', label: 'Share', pct: true, computed: true },
  { id: 'totalCost', label: 'Cost', money: true },
  { id: 'grossProfit', label: 'GP', money: true },
  { id: 'profitMargin', label: 'Margin', pct: true },
  { id: 'averageTransactionValue', label: 'Avg ticket', money: true },
];

const DEFAULT_COLUMNS: Array<(typeof COLUMN_DEFS)[number]['id']> = [
  'rank',
  'period',
  'category',
  'transactionCount',
  'totalQuantitySold',
  'netRevenue',
  'shareOfNet',
  'grossProfit',
  'profitMargin',
];

const LOW_MARGIN_PCT = 15;
const CONCENTRATION_PCT = 40;

function fmtQty(n: number): string {
  return Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 3 });
}

function fmtPct(n: number): string {
  return `${Number(n || 0).toFixed(1)}%`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadLayout(): {
  groupBy?: GroupBy;
  columns?: Array<(typeof COLUMN_DEFS)[number]['id']>;
  sortKey?: SortKey;
  topN?: TopN;
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function marginTone(margin: number): string {
  if (margin < LOW_MARGIN_PCT) return 'text-red-700';
  if (margin < 25) return 'text-amber-700';
  return 'text-emerald-700';
}

export default function SalesAnalysisReportPage() {
  const { permissions } = useAuth();
  const canViewCost = permissions.has('inventory.cost_view');
  const ownSalesOnly = shouldRestrictSalesToOwnUser(permissions);
  const today = getBusinessDate();
  const saved = useMemo(() => loadLayout(), []);
  const [startDate, setStartDate] = useState(() => monthStart(today));
  const [endDate, setEndDate] = useState(today);
  const [groupBy, setGroupBy] = useState<GroupBy>(saved.groupBy || 'day');
  const [selectedColumns, setSelectedColumns] = useState(saved.columns || DEFAULT_COLUMNS);
  const [sortKey, setSortKey] = useState<SortKey>(saved.sortKey || 'netRevenue');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [topN, setTopN] = useState<TopN>(saved.topN || 'all');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<SalesRow[]>([]);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [receipts, setReceipts] = useState<ReceiptsBreakdown | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<'pdf' | 'csv' | 'print' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ recordCount?: number; executionTimeMs?: number }>({});

  const dimension = DIMENSIONS.find((d) => d.id === groupBy) ?? DIMENSIONS[0]!;

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ groupBy, columns: selectedColumns, sortKey, topN }),
      );
    } catch {
      /* ignore quota */
    }
  }, [groupBy, selectedColumns, sortKey, topN]);

  const availableCols = useMemo(
    () =>
      COLUMN_DEFS.filter(
        (c) =>
          (!c.productOnly || groupBy === 'product') &&
          (canViewCost || !COST_COLUMN_IDS.has(String(c.id))),
      ),
    [groupBy, canViewCost],
  );
  const visibleCols = useMemo(
    () => availableCols.filter((c) => selectedColumns.includes(c.id)),
    [availableCols, selectedColumns],
  );

  const applyDimension = (id: GroupBy) => {
    const dim = DIMENSIONS.find((d) => d.id === id);
    setGroupBy(id);
    if (dim) {
      setSortKey(dim.defaultSort);
      setSortDir(dim.defaultSort === 'period' ? 'asc' : 'desc');
    }
  };

  const applyPreset = (presetId: string) => {
    const p = PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    applyDimension(p.groupBy);
    setTopN(p.topN);
  };

  const toggleColumn = (id: (typeof COLUMN_DEFS)[number]['id']) => {
    setSelectedColumns((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 2) return prev;
        return prev.filter((c) => c !== id);
      }
      return [...prev, id];
    });
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const salesRes = await apiClient.get<
        ApiResponse<{
          data: SalesRow[];
          summary: SalesSummary;
          recordCount: number;
          executionTimeMs: number;
        }>
      >('reports/sales', {
        params: {
          start_date: startDate,
          end_date: endDate,
          group_by: groupBy,
        },
      });
      const payload = salesRes.data?.data;
      setRows(Array.isArray(payload?.data) ? payload.data : []);
      setSummary(payload?.summary ?? null);
      setMeta({
        recordCount: payload?.recordCount,
        executionTimeMs: payload?.executionTimeMs,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sales report');
      setRows([]);
      setSummary(null);
    }

    if (!ownSalesOnly) {
      try {
        const receiptsRes = await api.reports.customerReceiptsByDay({
          start_date: startDate,
          end_date: endDate,
        });
        setReceipts((receiptsRes.data?.data ?? null) as ReceiptsBreakdown | null);
      } catch {
        // Additive panel only — never block sales analysis if receipts fail
        setReceipts(null);
      }
    } else {
      setReceipts(null);
    }
    setLoading(false);
  }, [startDate, endDate, groupBy, ownSalesOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const enriched: EnrichedRow[] = useMemo(() => {
    const netBase = Math.abs(Number(summary?.netRevenue || 0)) > 0.0001
      ? Number(summary!.netRevenue)
      : rows.reduce((a, r) => a + Number(r.netRevenue || 0), 0);

    const q = query.trim().toLowerCase();
    let list = rows.filter((r) => {
      if (!q) return true;
      return (
        String(r.period).toLowerCase().includes(q) ||
        String(r.category || '')
          .toLowerCase()
          .includes(q)
      );
    });

    list = [...list].sort((a, b) => {
      if (sortKey === 'period') {
        const cmp = String(a.period).localeCompare(String(b.period), undefined, {
          numeric: true,
          sensitivity: 'base',
        });
        return sortDir === 'asc' ? cmp : -cmp;
      }
      const av = Number(a[sortKey] || 0);
      const bv = Number(b[sortKey] || 0);
      return sortDir === 'asc' ? av - bv : bv - av;
    });

    let running = 0;
    const withShare = list.map((r) => {
      const share = netBase === 0 ? 0 : (Number(r.netRevenue) / netBase) * 100;
      running += share;
      return { ...r, shareOfNet: share, cumulativeShare: running, rank: 0 };
    });

    // Rank by net revenue contribution (business ranking), independent of current sort for clarity
    const byNet = [...withShare].sort(
      (a, b) => Number(b.netRevenue) - Number(a.netRevenue),
    );
    const rankMap = new Map(byNet.map((r, i) => [`${r.period}|${r.category ?? ''}`, i + 1]));
    const ranked = withShare.map((r) => ({
      ...r,
      rank: rankMap.get(`${r.period}|${r.category ?? ''}`) ?? 0,
    }));

    if (topN === '10') return ranked.slice(0, 10);
    if (topN === '20') return ranked.slice(0, 20);
    return ranked;
  }, [rows, summary, query, sortKey, sortDir, topN]);

  const insights = useMemo(() => {
    if (!summary || rows.length === 0) return [];
    const tips: Array<{ tone: 'info' | 'warn' | 'ok'; text: string }> = [];
    const byNet = [...rows].sort((a, b) => Number(b.netRevenue) - Number(a.netRevenue));
    const top = byNet[0];
    if (top) {
      const share =
        summary.netRevenue === 0
          ? 0
          : (Number(top.netRevenue) / Number(summary.netRevenue)) * 100;
      tips.push({
        tone: share >= CONCENTRATION_PCT ? 'warn' : 'ok',
        text: `Top ${dimension.periodLabel.toLowerCase()}: ${top.period} · ${fmtPct(share)} of net (${formatCurrency(top.netRevenue)})`,
      });
    }
    if (canViewCost) {
      const lowMargin = rows.filter((r) => Number(r.profitMargin) < LOW_MARGIN_PCT && Number(r.netRevenue) > 0);
      if (lowMargin.length > 0) {
        tips.push({
          tone: 'warn',
          text: `${lowMargin.length} group${lowMargin.length === 1 ? '' : 's'} below ${LOW_MARGIN_PCT}% margin — review pricing or mix`,
        });
      }
    }
    if (Number(summary.averageDiscountRate) > 5) {
      tips.push({
        tone: 'warn',
        text: `Average discount ${fmtPct(summary.averageDiscountRate)} — check promo leakage`,
      });
    } else if (summary.totalTransactions > 0) {
      tips.push({
        tone: 'info',
        text: `Avg ticket ${formatCurrency(summary.netRevenue / summary.totalTransactions)} across ${summary.totalTransactions} sales`,
      });
    }
    return tips.slice(0, 3);
  }, [rows, summary, dimension.periodLabel, canViewCost]);

  const buildExportPath = (format: 'pdf' | 'csv') => {
    const params = new URLSearchParams();
    params.set('start_date', startDate);
    params.set('end_date', endDate);
    params.set('group_by', groupBy);
    params.set('format', format);
    params.set('columns', visibleCols.map((c) => c.id).join(','));
    params.set('sort_by', sortKey);
    params.set('sort_dir', sortDir);
    params.set('top_n', topN);
    return `/reports/sales?${params.toString()}`;
  };

  const exportReport = async (format: 'pdf' | 'csv') => {
    setExporting(format);
    setError(null);
    try {
      await downloadFile(
        buildExportPath(format),
        `sales-analysis-${startDate}_${endDate}-${groupBy}.${format}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}`);
    } finally {
      setExporting(null);
    }
  };

  const canExport = !loading && exporting == null;

  const kpiMetrics = useMemo((): AdaptiveReportMetric[] => {
    if (!summary) return [];
    return [
      {
        id: 'net',
        label: 'Net revenue',
        value: formatCurrency(summary.netRevenue),
        sub: `Gross ${formatCurrency(summary.totalSales)}`,
        accent: true,
        priority: 'primary',
      },
      ...(canViewCost
        ? [
            {
              id: 'gp',
              label: 'Gross profit',
              value: formatCurrency(summary.grossProfit),
              sub: `Cost ${formatCurrency(summary.totalCost)}`,
              priority: 'primary' as const,
            },
            {
              id: 'margin',
              label: 'Margin',
              value: fmtPct(summary.profitMargin),
              sub: Number(summary.profitMargin) < LOW_MARGIN_PCT ? 'Below target' : 'Healthy',
              toneClassName: marginTone(summary.profitMargin),
              priority: 'primary' as const,
            },
          ]
        : []),
      {
        id: 'discounts',
        label: 'Discounts',
        value: formatCurrency(summary.totalDiscounts),
        sub: `Avg ${fmtPct(summary.averageDiscountRate)}`,
        priority: 'secondary',
      },
      {
        id: 'qty',
        label: 'Quantity',
        value: fmtQty(summary.totalQuantitySold),
        sub: `${summary.totalTransactions} tickets`,
        priority: 'secondary',
      },
      {
        id: 'avg',
        label: 'Avg ticket',
        value:
          summary.totalTransactions > 0
            ? formatCurrency(summary.netRevenue / summary.totalTransactions)
            : formatCurrency(0),
        sub: dimension.short,
        priority: 'secondary',
      },
    ];
  }, [summary, dimension.short, canViewCost]);

  const printOnScreen = async () => {
    if (!summary) return;
    setExporting('print');
    setError(null);
    try {
      const rowsHtml = enriched
        .slice(0, 40)
        .map(
          (row) =>
            `<tr>
              <td>${escapeHtml(String(row.rank))}</td>
              <td>${escapeHtml(String(row.period))}</td>
              <td style="text-align:right">${escapeHtml(formatCurrency(row.netRevenue))}</td>
              ${canViewCost ? `<td style="text-align:right">${escapeHtml(formatCurrency(row.grossProfit))}</td>
              <td style="text-align:right">${escapeHtml(fmtPct(row.profitMargin))}</td>` : ''}
            </tr>`,
        )
        .join('');
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Sales Analysis</title>
        <style>
          body{font-family:system-ui,sans-serif;padding:16px;color:#0f172a}
          h1{font-size:18px;margin:0 0 4px} .meta{color:#64748b;font-size:12px;margin-bottom:16px}
          .kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:16px}
          .kpi{border:1px solid #e2e8f0;border-radius:8px;padding:8px}
          .kpi .l{font-size:10px;text-transform:uppercase;color:#64748b}
          .kpi .v{font-size:14px;font-weight:600}
          table{width:100%;border-collapse:collapse;font-size:12px}
          th,td{border-bottom:1px solid #e2e8f0;padding:6px 4px;text-align:left}
          th{font-size:10px;text-transform:uppercase;color:#64748b}
        </style></head><body>
        <h1>Sales Analysis</h1>
        <div class="meta">${escapeHtml(startDate)} → ${escapeHtml(endDate)} · ${escapeHtml(dimension.label)}</div>
        <div class="kpis">
          <div class="kpi"><div class="l">Net revenue</div><div class="v">${escapeHtml(formatCurrency(summary.netRevenue))}</div></div>
          ${canViewCost ? `<div class="kpi"><div class="l">Gross profit</div><div class="v">${escapeHtml(formatCurrency(summary.grossProfit))}</div></div>
          <div class="kpi"><div class="l">Margin</div><div class="v">${escapeHtml(fmtPct(summary.profitMargin))}</div></div>` : ''}
        </div>
        <table><thead><tr><th>#</th><th>${escapeHtml(dimension.periodLabel)}</th><th style="text-align:right">Net</th>${canViewCost ? '<th style="text-align:right">GP</th><th style="text-align:right">Margin</th>' : ''}</tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="5">No rows</td></tr>'}</tbody></table>
        <p style="margin-top:12px;font-size:11px;color:#64748b">Printed via PrintService (bridge or browser). Archival PDF: Export PDF.</p>
        </body></html>`;
      await printReportDocument(html);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Print failed');
    } finally {
      setExporting(null);
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'period' ? 'asc' : 'desc');
    }
  };

  const cellValue = (row: EnrichedRow, col: (typeof COLUMN_DEFS)[number]) => {
    if (col.id === 'rank') return String(row.rank);
    if (col.id === 'shareOfNet') return fmtPct(row.shareOfNet);
    const v = row[col.id as keyof SalesRow];
    if (col.id === 'period' || col.id === 'category') return String(v ?? '—');
    if (col.money) return formatCurrency(Number(v));
    if (col.pct) return fmtPct(Number(v));
    if (col.id === 'totalQuantitySold') return fmtQty(Number(v));
    return String(v ?? '');
  };

  useEffect(() => {
    if (ownSalesOnly && groupBy === 'cashier') {
      setGroupBy('day');
    }
    if (!canViewCost && (sortKey === 'grossProfit' || sortKey === 'profitMargin')) {
      setSortKey('netRevenue');
    }
  }, [ownSalesOnly, groupBy, canViewCost, sortKey]);

  const visiblePresets = useMemo(
    () => PRESETS.filter((p) => !ownSalesOnly || p.groupBy !== 'cashier'),
    [ownSalesOnly],
  );

  const groups = useMemo(() => {
    const map = new Map<string, typeof DIMENSIONS>();
    for (const d of DIMENSIONS) {
      if (ownSalesOnly && d.id === 'cashier') continue;
      const list = map.get(d.group) || [];
      list.push(d);
      map.set(d.group, list);
    }
    return [...map.entries()];
  }, [ownSalesOnly]);

  return (
    <Layout>
      <div className="mx-auto max-w-[1440px] space-y-4 p-3 sm:p-6">
        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <ReportBackLink className="mb-1" />
            <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
                <ShoppingCart className="h-5 w-5" />
              </span>
              Sales Analysis
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-500">
              {ownSalesOnly
                ? 'Your sales by time, payment, category, product, or customer — with share of net and ranking.'
                : 'Slice sales by time, team, payment, category, or product — with share of net, ranking, and margin health. Day breakdown also shows receivable collections and customer deposits received.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Can permission="reports.export">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void exportReport('csv')}
              disabled={!canExport}
            >
              {exporting === 'csv' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-4 w-4" />
              )}
              <span className="ml-1.5">Export CSV</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void exportReport('pdf')}
              disabled={!canExport}
              className="border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
            >
              {exporting === 'pdf' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileText className="h-4 w-4" />
              )}
              <span className="ml-1.5">Export PDF</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void printOnScreen()}
              disabled={!canExport || !summary}
              title="Print via PrintService (bridge or browser)"
            >
              {exporting === 'print' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Printer className="h-4 w-4" />
              )}
              <span className="ml-1.5">Print</span>
            </Button>
            </Can>
            <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              <span className="ml-1.5">Refresh</span>
            </Button>
          </div>
        </div>

        {/* Controls — Date Range + dropdowns (same responsive pattern) */}
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
          <DateRangeFilter
            startDate={startDate}
            endDate={endDate}
            onStartDateChange={setStartDate}
            onEndDateChange={setEndDate}
            pickersMode="custom"
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Smart views — dropdown like Date Range */}
            <div className="flex flex-col gap-2 min-w-0">
              <label
                htmlFor="sales-smart-view"
                className="text-xs font-semibold uppercase tracking-wide text-slate-500"
              >
                Smart views
              </label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <select
                  id="sales-smart-view"
                  value={
                    visiblePresets.find((p) => p.groupBy === groupBy && p.topN === topN)?.id ?? 'custom'
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'custom') return;
                    applyPreset(v);
                  }}
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm focus:border-indigo-300 focus:outline-none focus:ring-2 focus:ring-indigo-100 sm:max-w-xs"
                  aria-label="Select smart view"
                >
                  {visiblePresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                  <option value="custom">Custom layout</option>
                </select>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 sm:h-10">
                  <span className="truncate text-sm font-medium text-slate-700">
                    {visiblePresets.find((p) => p.groupBy === groupBy && p.topN === topN)?.label ??
                      `${dimension.label}${topN !== 'all' ? ` · Top ${topN}` : ''}`}
                  </span>
                </div>
              </div>
            </div>

            {/* Analyse by — dropdown with grouped options */}
            <div className="flex flex-col gap-2 min-w-0">
              <label
                htmlFor="sales-analyse-by"
                className="text-xs font-semibold uppercase tracking-wide text-slate-500"
              >
                Analyse by
              </label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <select
                  id="sales-analyse-by"
                  value={groupBy}
                  onChange={(e) => applyDimension(e.target.value as GroupBy)}
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 shadow-sm focus:border-indigo-300 focus:outline-none focus:ring-2 focus:ring-indigo-100 sm:max-w-xs"
                  aria-label="Select analysis dimension"
                >
                  {groups.map(([group, dims]) => (
                    <optgroup key={group} label={group}>
                      {dims.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 sm:h-10">
                  <span className="truncate text-sm text-slate-600">{dimension.hint}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Rank / search / columns */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Filter ${dimension.periodLabel.toLowerCase()}…`}
                className="pl-9"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs">
                {(
                  [
                    ['all', 'All'],
                    ['10', 'Top 10'],
                    ['20', 'Top 20'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTopN(id)}
                    className={`rounded-md px-2.5 py-1.5 ${
                      topN === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm">
                    <ArrowDownWideNarrow className="mr-1.5 h-4 w-4" />
                    Sort
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-56 space-y-1 p-2">
                  {(
                    [
                      ['netRevenue', 'Net revenue'],
                      ...(canViewCost
                        ? ([
                            ['grossProfit', 'Gross profit'],
                            ['profitMargin', 'Margin %'],
                          ] as Array<[SortKey, string]>)
                        : []),
                      ['totalQuantitySold', 'Quantity'],
                      ['transactionCount', 'Tickets'],
                      ['period', dimension.periodLabel],
                    ] as Array<[SortKey, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => toggleSort(key)}
                      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-sm ${
                        sortKey === key ? 'bg-blue-50 text-blue-800' : 'hover:bg-slate-50'
                      }`}
                    >
                      <span>{label}</span>
                      {sortKey === key && (
                        <span className="text-xs text-slate-500">
                          {sortDir === 'asc' ? '↑' : '↓'}
                        </span>
                      )}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm">
                    <Columns3 className="mr-1.5 h-4 w-4" />
                    Columns
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 space-y-2 p-3">
                  <p className="text-xs font-medium uppercase text-slate-500">Show columns</p>
                  {availableCols.map((c) => (
                    <label key={c.id} className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={selectedColumns.includes(c.id)}
                        onChange={() => toggleColumn(c.id)}
                        className="rounded border-slate-300"
                      />
                      {c.id === 'period' ? dimension.periodLabel : c.label}
                    </label>
                  ))}
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </div>
        )}

        <AdaptiveReportShell
          detailLabel="Sales detail"
          summary={
            summary ? <AdaptiveReportSummary metrics={kpiMetrics} /> : null
          }
          insights={
            insights.length > 0 ? (
              <div className="grid gap-2 sm:grid-cols-3">
                {insights.map((tip, i) => (
                  <div
                    key={i}
                    className={`flex gap-2 rounded-xl border px-3 py-2.5 text-sm ${
                      tip.tone === 'warn'
                        ? 'border-amber-200 bg-amber-50 text-amber-950'
                        : tip.tone === 'ok'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                          : 'border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    {tip.tone === 'warn' ? (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : tip.tone === 'ok' ? (
                      <TrendingUp className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <Lightbulb className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>{tip.text}</span>
                  </div>
                ))}
              </div>
            ) : null
          }
          table={
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 text-xs text-slate-500">
                <span>
                  Showing {enriched.length}
                  {topN !== 'all' || query ? ` of ${rows.length}` : ''} groups
                  {meta.executionTimeMs != null ? ` · ${meta.executionTimeMs}ms` : ''}
                </span>
                <Badge variant="outline" className="font-normal">
                  {dimension.label} · sorted by {sortKey} {sortDir === 'asc' ? '↑' : '↓'}
                </Badge>
              </div>
              {error && (
                <div className="border-b border-red-100 bg-red-50 px-3 py-2 text-sm text-red-800">
                  {error}
                </div>
              )}
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-20 text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  Loading…
                </div>
              ) : enriched.length === 0 ? (
                <div className="py-20 text-center text-sm text-slate-500">No sales in this period</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                      <tr>
                        {visibleCols.map((c) => {
                          const sortable =
                            c.id === 'period' ||
                            c.id === 'netRevenue' ||
                            c.id === 'grossProfit' ||
                            c.id === 'profitMargin' ||
                            c.id === 'totalQuantitySold' ||
                            c.id === 'transactionCount' ||
                            c.id === 'totalSales';
                          const right =
                            c.money ||
                            c.pct ||
                            c.id === 'totalQuantitySold' ||
                            c.id === 'transactionCount' ||
                            c.id === 'rank' ||
                            c.id === 'shareOfNet';
                          return (
                            <th
                              key={c.id}
                              className={`whitespace-nowrap px-3 py-2.5 ${right ? 'text-right' : 'text-left'} ${
                                sortable ? 'cursor-pointer select-none hover:text-slate-800' : ''
                              }`}
                              onClick={() =>
                                sortable ? toggleSort(c.id as SortKey) : undefined
                              }
                            >
                              {c.id === 'period' ? dimension.periodLabel : c.label}
                              {sortKey === c.id ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {enriched.map((row, i) => (
                        <tr key={`${row.period}-${row.category}-${i}`} className="hover:bg-slate-50/80">
                          {visibleCols.map((c) => {
                            const right =
                              c.money ||
                              c.pct ||
                              c.id === 'totalQuantitySold' ||
                              c.id === 'transactionCount' ||
                              c.id === 'rank' ||
                              c.id === 'shareOfNet';
                            const isMargin = c.id === 'profitMargin';
                            return (
                              <td
                                key={c.id}
                                className={`whitespace-nowrap px-3 py-2 tabular-nums ${
                                  right ? 'text-right' : 'text-left'
                                } ${isMargin ? marginTone(Number(row.profitMargin)) : ''}`}
                              >
                                {c.id === 'shareOfNet' ? (
                                  <div className="inline-flex min-w-[5.5rem] flex-col items-end gap-1">
                                    <span>{fmtPct(row.shareOfNet)}</span>
                                    <span className="h-1 w-16 overflow-hidden rounded-full bg-slate-100">
                                      <span
                                        className="block h-full rounded-full bg-blue-500"
                                        style={{
                                          width: `${Math.min(100, Math.max(0, row.shareOfNet))}%`,
                                        }}
                                      />
                                    </span>
                                  </div>
                                ) : (
                                  cellValue(row, c)
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          }
          reducedTable={
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-16 text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  Loading…
                </div>
              ) : enriched.length === 0 ? (
                <div className="py-16 text-center text-sm text-slate-500">No sales in this period</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5 text-left">#</th>
                        <th className="px-3 py-2.5 text-left">{dimension.periodLabel}</th>
                        <th className="px-3 py-2.5 text-right">Net</th>
                        {canViewCost ? (
                          <>
                            <th className="px-3 py-2.5 text-right">GP</th>
                            <th className="px-3 py-2.5 text-right">Margin</th>
                          </>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {enriched.map((row, i) => (
                        <tr key={`reduced-${row.period}-${i}`} className="hover:bg-slate-50/80">
                          <td className="px-3 py-2 tabular-nums text-slate-500">{row.rank}</td>
                          <td className="px-3 py-2 font-medium">{row.period}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(row.netRevenue)}</td>
                          {canViewCost ? (
                            <>
                              <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(row.grossProfit)}</td>
                              <td className={`px-3 py-2 text-right tabular-nums ${marginTone(row.profitMargin)}`}>
                                {fmtPct(row.profitMargin)}
                              </td>
                            </>
                          ) : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          }
          cards={
            <div className="space-y-2">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-16 text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  Loading…
                </div>
              ) : enriched.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white py-16 text-center text-sm text-slate-500">
                  No sales in this period
                </div>
              ) : (
                enriched.map((row, i) => (
                  <div
                    key={`${row.period}-${i}`}
                    className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-600">
                            {row.rank}
                          </span>
                          <div className="truncate font-medium text-slate-900">{row.period}</div>
                        </div>
                        {groupBy === 'product' && row.category && (
                          <div className="mt-0.5 pl-8 text-xs text-slate-500">{row.category}</div>
                        )}
                      </div>
                      <div className="text-right">
                        <div className="font-semibold tabular-nums text-slate-900">
                          {formatCurrency(row.netRevenue)}
                        </div>
                        <div className="text-[11px] text-slate-500">{fmtPct(row.shareOfNet)} of net</div>
                      </div>
                    </div>
                    <div className={`mt-3 grid gap-2 border-t border-slate-100 pt-2 text-xs ${canViewCost ? 'grid-cols-3' : 'grid-cols-1'}`}>
                      <div>
                        <div className="text-slate-400">Qty</div>
                        <div className="font-medium tabular-nums">{fmtQty(row.totalQuantitySold)}</div>
                      </div>
                      {canViewCost ? (
                        <>
                          <div>
                            <div className="text-slate-400">GP</div>
                            <div className="font-medium tabular-nums">
                              {formatCurrency(row.grossProfit)}
                            </div>
                          </div>
                          <div>
                            <div className="text-slate-400">Margin</div>
                            <div className={`font-medium tabular-nums ${marginTone(row.profitMargin)}`}>
                              {fmtPct(row.profitMargin)}
                            </div>
                          </div>
                        </>
                      ) : null}
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-blue-500"
                        style={{ width: `${Math.min(100, Math.max(0, row.shareOfNet))}%` }}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>
          }
        />

        {/* Additive: cash into Undeposited Funds — does not alter sales totals above */}
        {receipts && (
          <div className="space-y-4">
            {(receipts.arCollections.paymentCount > 0 ||
              receipts.arCollections.byDay.length > 0) && (
              <CustomerReceiptsByDayPanel
                title="Receivable collections (by day)"
                description="Customers who paid against receivables in this period. Cash posts to Undeposited Funds (1015) until banked."
                accentClass="text-teal-700"
                icon={<HandCoins className="h-5 w-5 text-teal-600" />}
                summaryCards={[
                  {
                    label: 'Collected from AR',
                    value: formatCurrency(receipts.arCollections.totalCollected),
                    sub: `${receipts.arCollections.paymentCount} payment(s)`,
                    tone: 'bg-teal-50',
                  },
                  {
                    label: 'Customers paid',
                    value: String(receipts.arCollections.customerCount),
                    sub: 'in period',
                    tone: 'bg-blue-50',
                  },
                  {
                    label: 'Days',
                    value: String(receipts.arCollections.byDay.length),
                    sub: 'with collections',
                    tone: 'bg-slate-50',
                  },
                ]}
                byDay={receipts.arCollections.byDay}
              />
            )}
            {(receipts.customerDeposits.depositCount > 0 ||
              receipts.customerDeposits.byDay.length > 0) && (
              <CustomerReceiptsByDayPanel
                title="Customer deposits taken (by day)"
                description="Prepayments received in this period (Undeposited Funds → Customer Deposits liability)."
                accentClass="text-purple-700"
                icon={<Landmark className="h-5 w-5 text-purple-600" />}
                summaryCards={[
                  {
                    label: 'Deposits received',
                    value: formatCurrency(receipts.customerDeposits.totalDeposited),
                    sub: `${receipts.customerDeposits.depositCount} deposit(s)`,
                    tone: 'bg-purple-50',
                  },
                  {
                    label: 'Customers',
                    value: String(receipts.customerDeposits.customerCount),
                    sub: 'who deposited',
                    tone: 'bg-blue-50',
                  },
                  {
                    label: 'Days',
                    value: String(receipts.customerDeposits.byDay.length),
                    sub: 'with deposits',
                    tone: 'bg-slate-50',
                  },
                ]}
                byDay={receipts.customerDeposits.byDay}
              />
            )}
          </div>
        )}
      </div>
    </Layout>
  );
}
