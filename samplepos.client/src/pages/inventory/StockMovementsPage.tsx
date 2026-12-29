import { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStockMovements, exportStockMovementsCSV } from '../../hooks/useStockMovements';
import { Can } from '../../authorization/Can';
import { useProducts } from '../../hooks/useProducts';
import { formatCurrency } from '../../utils/currency';
import { DatePicker } from '../../components/ui/date-picker';
import Decimal from 'decimal.js';
import { SortableTableHeader } from '../../components/ui/SortableTableHeader';
import { MobileSortSelect } from '../../components/ui/MobileSortSelect';
import { useServerTableSort } from '../../hooks/useServerTableSort';
import { WorkflowHelpTrigger } from '../../components/inventory/shared';
import { InventoryColumnPicker } from '../../components/inventory/InventoryColumnPicker';
import { useInventoryColumnPrefs } from '../../hooks/useInventoryColumnPrefs';
import {
  AdaptivePage,
  AdaptiveToolbar,
  AdaptiveSearch,
  AdaptiveKpiStrip,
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
import { useHistoryProfile } from '../../hooks/useHistoryProfile';
import { filterMovementTypesByProfile } from '@shared/inventory';

type MovementSortField =
  | 'dateTime'
  | 'product'
  | 'category'
  | 'type'
  | 'quantity'
  | 'unitCost'
  | 'totalValue'
  | 'balanceAfter'
  | 'reference'
  | 'notes';

// TIMEZONE STRATEGY: Display dates without conversion
// Backend returns DATE as YYYY-MM-DD string (no timezone)
// Frontend displays as-is without parsing to Date object
const formatDisplayDate = (dateString: string | null | undefined): string => {
  if (!dateString) return 'N/A';

  // If it's an ISO string, extract the date part
  if (dateString.includes('T')) {
    return dateString.split('T')[0];
  }

  return dateString;
};

// Movement types with colors and icons (matching backend types)
const MOVEMENT_TYPES = {
  GOODS_RECEIPT: { label: 'Goods Receipt', color: 'bg-green-100 text-green-800', icon: '📦', sign: '+' },
  SALE: { label: 'Sale', color: 'bg-blue-100 text-blue-800', icon: '🛒', sign: '-' },
  ADJUSTMENT_IN: { label: 'Adjustment In', color: 'bg-yellow-100 text-yellow-800', icon: '⚖️', sign: '+' },
  ADJUSTMENT_OUT: { label: 'Adjustment Out', color: 'bg-orange-100 text-orange-800', icon: '⚖️', sign: '-' },
  TRANSFER_IN: { label: 'Transfer In', color: 'bg-purple-100 text-purple-800', icon: '🔄', sign: '+' },
  TRANSFER_OUT: { label: 'Transfer Out', color: 'bg-pink-100 text-pink-800', icon: '🔄', sign: '-' },
  RETURN: { label: 'Customer Return', color: 'bg-indigo-100 text-indigo-800', icon: '↩️', sign: '+' },
  SUPPLIER_RETURN: { label: 'Supplier Return', color: 'bg-rose-100 text-rose-800', icon: '↩️', sign: '-' },
  DAMAGE: { label: 'Damage', color: 'bg-red-100 text-red-800', icon: '⚠️', sign: '-' },
  EXPIRY: { label: 'Expiry', color: 'bg-gray-100 text-gray-800', icon: '⏰', sign: '-' },
  OPENING_BALANCE: { label: 'Opening Balance', color: 'bg-cyan-100 text-cyan-800', icon: '📋', sign: '+' },
  GOODS_ISSUE: { label: 'Disbursement', color: 'bg-rose-100 text-rose-800', icon: '📤', sign: '-' },
  GOODS_ISSUE_REVERSAL: {
    label: 'Disburse reverse',
    color: 'bg-rose-50 text-rose-900',
    icon: '📥',
    sign: '+',
  },
} as const;

type MovementType = keyof typeof MOVEMENT_TYPES;


// Row shape returned by the stock movements API
interface StockMovementRow {
  id: string;
  productId: string;
  productName?: string;
  productCategory?: string | null;
  productUom?: string | null;
  movementType: string;
  quantity: number | string;
  unitCost: number | string;
  balanceAfter: number | string | null;
  batchNumber?: string;
  referenceId?: string;
  referenceType?: string;
  notes?: string;
  createdAt: string;
  saleNumber?: string;
  grNumber?: string;
  transferNumber?: string;
  supplierName?: string | null;
  userName?: string;
}

// Product row shape used in this page
interface ProductRow {
  id: string;
  name: string;
  sku?: string;
  category?: string;
  status?: string;
  unitOfMeasure?: string;
}

// Date range preset options
type DateRangePreset = 'today' | 'yesterday' | 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'custom';

// Helper to format date to YYYY-MM-DD in local timezone
const formatLocalDate = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

// Helper function to get date range based on preset
const getDateRange = (preset: DateRangePreset): { start: string; end: string } => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  switch (preset) {
    case 'today': {
      const start = formatLocalDate(today);
      const end = formatLocalDate(today);
      return { start, end };
    }
    case 'yesterday': {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const start = formatLocalDate(yesterday);
      const end = formatLocalDate(yesterday);
      return { start, end };
    }
    case 'this_week': {
      const weekStart = new Date(today);
      weekStart.setDate(today.getDate() - today.getDay()); // Start of week (Sunday)
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6); // End of week (Saturday)
      return {
        start: formatLocalDate(weekStart),
        end: formatLocalDate(weekEnd)
      };
    }
    case 'last_week': {
      const lastWeekStart = new Date(today);
      lastWeekStart.setDate(today.getDate() - today.getDay() - 7); // Last week Sunday
      const lastWeekEnd = new Date(lastWeekStart);
      lastWeekEnd.setDate(lastWeekStart.getDate() + 6); // Last week Saturday
      return {
        start: formatLocalDate(lastWeekStart),
        end: formatLocalDate(lastWeekEnd)
      };
    }
    case 'this_month': {
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return {
        start: formatLocalDate(monthStart),
        end: formatLocalDate(monthEnd)
      };
    }
    case 'last_month': {
      const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
      return {
        start: formatLocalDate(lastMonthStart),
        end: formatLocalDate(lastMonthEnd)
      };
    }
    case 'custom':
    default:
      return { start: '', end: '' };
  }
};

export default function StockMovementsPage() {
  const navigate = useNavigate();
  const columnPrefs = useInventoryColumnPrefs('stock-movements');
  const { show: showCol } = columnPrefs;
  const { resolved: historyProfile } = useHistoryProfile();
  const visibleMovementTypes = useMemo(
    () =>
      filterMovementTypesByProfile(
        Object.keys(MOVEMENT_TYPES) as MovementType[],
        historyProfile,
      ),
    [historyProfile],
  );
  const visibleTypeSet = useMemo(() => new Set(visibleMovementTypes), [visibleMovementTypes]);

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedType, setSelectedType] = useState<MovementType | 'ALL'>('ALL');
  const [dateRangePreset, setDateRangePreset] = useState<DateRangePreset>('today');
  const [startDate, setStartDate] = useState(() => getDateRange('today').start);
  const [endDate, setEndDate] = useState(() => getDateRange('today').end);
  const [page, setPage] = useState(1);
  const limit = 50;
  const [filterQtyOnly, setFilterQtyOnly] = useState(false);
  const [filterBalanceOnly, setFilterBalanceOnly] = useState(false);
  const {
    sortField,
    sortOrder,
    handleColumnSort: baseColumnSort,
    setSortOrder,
    serverListParams,
  } = useServerTableSort<MovementSortField>({
    defaultField: 'dateTime',
    defaultOrder: 'desc',
    onQueryChange: () => setPage(1),
  });

  // Debounce search (worklist SSOT) so we don't fire a request on every keystroke
  useEffect(() => {
    const timer = setTimeout(
      () => setDebouncedSearch(searchTerm.trim()),
      ADAPTIVE_WORKLIST_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, selectedType, startDate, endDate]);

  useEffect(() => {
    if (selectedType !== 'ALL' && !visibleTypeSet.has(selectedType)) {
      setSelectedType('ALL');
    }
  }, [selectedType, visibleTypeSet]);

  // API queries
  const { data: movementsData, isLoading, isFetching, error, refetch } = useStockMovements({
    page,
    limit,
    movementType: selectedType !== 'ALL' ? selectedType : undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    search: debouncedSearch || undefined,
    ...serverListParams,
  });

  const { data: productsData } = useProducts();

  // Extract movements from API response; mask by history profile when type=ALL
  const movements = useMemo(() => {
    let rows: StockMovementRow[] = [];
    if (!movementsData) rows = [];
    else if (movementsData.data && Array.isArray(movementsData.data)) {
      rows = movementsData.data;
    } else if (Array.isArray(movementsData)) {
      rows = movementsData;
    }
    if (selectedType !== 'ALL') return rows;
    return rows.filter((m) => visibleTypeSet.has(m.movementType as MovementType));
  }, [movementsData, selectedType, visibleTypeSet]);

  // Total count from API pagination (for accurate "showing X of Y" display)
  const totalCount: number = useMemo(() => {
    if (!movementsData) return 0;
    return movementsData.pagination?.total ?? movements.length;
  }, [movementsData, movements.length]);

  const products = useMemo(() => {
    if (!productsData) return [];
    if (productsData.data && Array.isArray(productsData.data)) {
      return productsData.data;
    }
    return Array.isArray(productsData) ? productsData : [];
  }, [productsData]);

  // Create product map for quick lookup
  const productMap = useMemo(() => {
    const map = new Map<string, ProductRow>();
    products.forEach((p: ProductRow) => {
      map.set(p.id, p);
    });
    return map;
  }, [products]);

  // Server already filtered by search — use movements directly
  const filteredMovements = movements;

  const handleColumnSort = (field: string) => {
    const f = field as MovementSortField;
    if (f === 'quantity') {
      setFilterQtyOnly(true);
      setFilterBalanceOnly(false);
    } else if (f === 'balanceAfter') {
      setFilterBalanceOnly(true);
      setFilterQtyOnly(false);
    } else {
      setFilterQtyOnly(false);
      setFilterBalanceOnly(false);
    }
    baseColumnSort(field);
  };

  const mobileSortOptions = [
    { value: 'dateTime', label: 'Sort by Date' },
    { value: 'product', label: 'Sort by Product' },
    { value: 'category', label: 'Sort by Category' },
    { value: 'type', label: 'Sort by Type' },
    { value: 'quantity', label: 'Sort by Quantity' },
    { value: 'unitCost', label: 'Sort by Unit Cost' },
    { value: 'totalValue', label: 'Sort by Total Value' },
    { value: 'balanceAfter', label: 'Sort by Balance After' },
    { value: 'reference', label: 'Sort by Reference' },
    { value: 'notes', label: 'Sort by Notes' },
  ];

  const displayMovements = useMemo(() => {
    let rows = [...filteredMovements];
    if (filterQtyOnly) {
      rows = rows.filter((m) => Math.abs(Number(m.quantity) || 0) > 0);
    }
    if (filterBalanceOnly) {
      rows = rows.filter((m) => m.balanceAfter != null && Number(m.balanceAfter) > 0);
    }
    return rows;
  }, [filteredMovements, filterQtyOnly, filterBalanceOnly]);

  // Calculate summary statistics (for filtered movements)
  const stats = useMemo(() => {
    const totalMovements = filteredMovements.length;
    const byType: Record<string, number> = {};
    let totalValue = new Decimal(0);
    let totalQuantityIn = new Decimal(0);
    let totalQuantityOut = new Decimal(0);

    filteredMovements.forEach((m: StockMovementRow) => {
      const type = m.movementType as MovementType;
      byType[type] = (byType[type] || 0) + 1;

      const qty = new Decimal(m.quantity || 0);
      const cost = new Decimal(m.unitCost || 0);
      const value = qty.times(cost);

      // Determine if this movement increases or decreases stock using movement type config
      const movementConfig = MOVEMENT_TYPES[type];
      const isInbound = movementConfig?.sign === '+';

      if (isInbound) {
        totalQuantityIn = totalQuantityIn.plus(qty.abs());
        totalValue = totalValue.plus(value.abs());
      } else {
        totalQuantityOut = totalQuantityOut.plus(qty.abs());
      }
    });

    return {
      total: totalMovements,
      byType,
      totalValue: totalValue.toNumber(),
      totalQuantityIn: totalQuantityIn.toNumber(),
      totalQuantityOut: totalQuantityOut.toNumber(),
      netQuantity: totalQuantityIn.minus(totalQuantityOut).toNumber(),
    };
  }, [filteredMovements]);

  // Calculate movement counts by type for ALL movements (date-filtered only)
  const allMovementsByType = useMemo(() => {
    const byType: Record<string, number> = {};

    movements.forEach((m: StockMovementRow) => {
      const type = m.movementType as MovementType;
      byType[type] = (byType[type] || 0) + 1;
    });

    return byType;
  }, [movements]);

  // Export to CSV
  const handleExportCSV = async () => {
    try {
      const url = await exportStockMovementsCSV({
        movementType: selectedType !== 'ALL' ? selectedType : undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });

      // Trigger download
      const link = document.createElement('a');
      link.href = url;
      link.download = `stock-movements-${new Date().toLocaleDateString('en-CA')}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Export failed:', error);
      alert('Failed to export CSV. Please try again.');
    }
  };

  // Reset filters
  const handleResetFilters = () => {
    setSearchTerm('');
    setDebouncedSearch('');
    setSelectedType('ALL');
    setDateRangePreset('today');
    const todayRange = getDateRange('today');
    setStartDate(todayRange.start);
    setEndDate(todayRange.end);
    setPage(1);
  };

  // Handle date range preset change
  const handleDateRangePresetChange = (preset: DateRangePreset) => {
    setDateRangePreset(preset);
    if (preset !== 'custom') {
      const range = getDateRange(preset);
      setStartDate(range.start);
      setEndDate(range.end);
    }
    setPage(1);
  };

  // Handle custom date change
  const handleCustomDateChange = (start: string, end: string) => {
    setDateRangePreset('custom');
    setStartDate(start);
    setEndDate(end);
    setPage(1);
  };

  // Initial load only — never show while user is typing a search term
  const hasData = !!movementsData;
  if (isLoading && !hasData) {
    return (
      <div className="p-6">
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
          <p className="text-blue-800">Loading stock movements...</p>
        </div>
      </div>
    );
  }

  // Error state (only when no previous data to show)
  if (error && !hasData) {
    return (
      <div className="p-6">
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <p className="text-red-800">Failed to load stock movements. Please try again.</p>
          <button
            onClick={() => refetch()}
            className="mt-2 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div data-stock-movements-page="true">
      {isFetching && (
        <div className="fixed top-0 left-0 right-0 h-1 bg-blue-500 animate-pulse z-50" />
      )}
      <AdaptivePage
        className={ADAPTIVE_PAGE_PAD_CLASS}
        title={
          <span className="inline-flex items-center gap-2">
            Movement History
            <WorkflowHelpTrigger title="About Movement History">
              <ul className="space-y-1">
                <li>• <strong>Audit Trail:</strong> Read-only view of ALL inventory movements (immutable records)</li>
                <li>• All stock movements are immutable — they cannot be edited or deleted once recorded</li>
                <li>• Each movement updates the running balance automatically</li>
                <li>• <strong>Stock Increases (+):</strong> GOODS_RECEIPT, ADJUSTMENT_IN, TRANSFER_IN, RETURN</li>
                <li>• <strong>Stock Decreases (-):</strong> SALE, ADJUSTMENT_OUT, TRANSFER_OUT, DAMAGE, EXPIRY</li>
                <li>• All movements are linked to source documents (PO, Sales, etc.) for full traceability</li>
                <li>• To create adjustments, record damages, or run a physical count, go to <strong>Adjustments &amp; Stock Count</strong></li>
              </ul>
            </WorkflowHelpTrigger>
          </span>
        }
        description="Complete audit trail of all inventory movements"
        densityOverride={ADAPTIVE_WORKLIST_DENSITY}
        toolbarInline
        toolbar={
          <div className={ADAPTIVE_TOOLBAR_CARD_CLASS} data-movements-filters="true">
            <AdaptiveToolbar
              modeOverride="compact"
              actionsBeforeLeading
              leading={
                <AdaptiveSearch
                  value={searchTerm}
                  onChange={(v) => {
                    setSearchTerm(v);
                    setPage(1);
                  }}
                  placeholder="Product, batch, reference…"
                  label="Search stock movements"
                  presentationOverride="compact"
                />
              }
              secondaryLabel="Filters"
              secondary={({ close }) => (
                <div className="space-y-3 w-full" data-movements-filter-panel="true">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="movement-type" className="block text-sm font-medium text-gray-700 mb-1">
                        Movement Type
                      </label>
                      <select
                        id="movement-type"
                        value={selectedType}
                        onChange={(e) => {
                          setSelectedType(e.target.value as MovementType | 'ALL');
                          setPage(1);
                          close();
                        }}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent min-h-[var(--layout-touch-target)]"
                      >
                        <option value="ALL">All Types</option>
                        {visibleMovementTypes.map((key) => {
                          const { label, icon } = MOVEMENT_TYPES[key];
                          return (
                            <option key={key} value={key}>
                              {icon} {label}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="date-preset" className="block text-sm font-medium text-gray-700 mb-1">
                        Date Range
                      </label>
                      <select
                        id="date-preset"
                        value={dateRangePreset}
                        onChange={(e) => {
                          const preset = e.target.value as DateRangePreset;
                          handleDateRangePresetChange(preset);
                          if (preset !== 'custom') close();
                        }}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent min-h-[var(--layout-touch-target)]"
                      >
                        <option value="today">Today</option>
                        <option value="yesterday">Yesterday</option>
                        <option value="this_week">This Week</option>
                        <option value="last_week">Last Week</option>
                        <option value="this_month">This Month</option>
                        <option value="last_month">Last Month</option>
                        <option value="custom">Custom Range</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="start-date" className="block text-sm font-medium text-gray-700 mb-1">
                        Start Date
                      </label>
                      <DatePicker
                        value={startDate}
                        onChange={(date) => handleCustomDateChange(date, endDate)}
                        placeholder="Select start date"
                        maxDate={endDate ? new Date(endDate) : undefined}
                      />
                    </div>
                    <div>
                      <label htmlFor="end-date" className="block text-sm font-medium text-gray-700 mb-1">
                        End Date
                      </label>
                      <DatePicker
                        value={endDate}
                        onChange={(date) => handleCustomDateChange(startDate, date)}
                        placeholder="Select end date"
                        minDate={startDate ? new Date(startDate) : undefined}
                      />
                    </div>
                  </div>
                  {startDate && endDate ? (
                    <p className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                      Showing {formatDisplayDate(startDate)} → {formatDisplayDate(endDate)}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleResetFilters();
                        close();
                      }}
                      className="px-4 py-2 text-sm text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 min-h-[var(--layout-touch-target)]"
                    >
                      Reset Filters
                    </button>
                    {dateRangePreset === 'custom' ? (
                      <button
                        type="button"
                        onClick={() => close()}
                        className="px-4 py-2 text-sm font-medium text-white bg-stone-900 rounded-lg min-h-[var(--layout-touch-target)]"
                      >
                        Done
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
              more={
                <>
                  <MobileSortSelect
                    presentation="menu"
                    sortField={sortField}
                    sortOrder={sortOrder}
                    options={mobileSortOptions}
                    onFieldChange={handleColumnSort}
                    onToggleOrder={() => setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
                  />
                  <Can permission="inventory.export">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleExportCSV}
                    data-movements-export="true"
                  >
                    Export CSV
                  </button>
                  </Can>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => refetch()}
                    data-movements-refresh="true"
                  >
                    Refresh
                  </button>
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
            >
              <Can anyOf={['inventory.adjust', 'inventory.approve']}>
                <button
                  type="button"
                  onClick={() => navigate('/inventory/adjustments')}
                  className="inline-flex items-center justify-center rounded-lg bg-amber-600 px-3 py-2 text-sm font-medium text-white hover:bg-amber-700 min-h-[var(--layout-touch-target)]"
                  data-movements-primary-cta="true"
                >
                  Adjustments
                </button>
              </Can>
              <span
                className="text-[11px] sm:text-xs text-stone-500 tabular-nums whitespace-nowrap"
                data-movements-result-count="true"
              >
                {displayMovements.length}/{totalCount}
              </span>
            </AdaptiveToolbar>
          </div>
        }
      >

      <AdaptiveKpiStrip
        items={[
          { id: 'total', label: 'Total Movements', value: stats.total },
          {
            id: 'qty-in',
            label: 'Quantity In',
            value: `+${stats.totalQuantityIn.toFixed(2)}`,
            valueClassName: 'text-green-600',
          },
          {
            id: 'qty-out',
            label: 'Quantity Out',
            value: `-${stats.totalQuantityOut.toFixed(2)}`,
            valueClassName: 'text-red-600',
          },
          {
            id: 'net',
            label: 'Net Change',
            value: `${stats.netQuantity >= 0 ? '+' : ''}${stats.netQuantity.toFixed(2)}`,
            valueClassName: stats.netQuantity >= 0 ? 'text-green-600' : 'text-red-600',
          },
        ]}
      />

      {/* Movement Type Summary - Shows ALL types from date-filtered data */}
      {movements.length > 0 && (
        <div className="bg-white rounded-lg shadow p-4 mb-6">
          <h3 className="text-sm font-medium text-gray-700 mb-3">
            Movements by Type
            <span className="ml-2 text-xs text-gray-500 font-normal">
              (for selected date range)
            </span>
          </h3>
          <div className="flex flex-wrap gap-3">
            {visibleMovementTypes.map((key) => {
              const { label, color, icon } = MOVEMENT_TYPES[key];
              const count = allMovementsByType[key] || 0;
              const filteredCount = stats.byType[key] || 0;
              const isFiltered = selectedType !== 'ALL' || searchTerm;

              // Show types that have data in the date range (profile-masked)
              if (count === 0) return null;

              return (
                <div
                  key={key}
                  className={`px-3 py-2 rounded-lg ${color} flex items-center gap-2 ${isFiltered && filteredCount === 0 ? 'opacity-50' : ''
                    }`}
                >
                  <span>{icon}</span>
                  <span className="font-medium">{label}</span>
                  <span className="font-bold">
                    {isFiltered && filteredCount !== count ? (
                      <>
                        <span className="text-sm">×{filteredCount}</span>
                        <span className="text-xs opacity-60"> / {count}</span>
                      </>
                    ) : (
                      <>×{count}</>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          {selectedType !== 'ALL' && (
            <div className="mt-3 text-xs text-gray-600">
              <span className="font-medium">Note:</span> Showing filtered count / total count for selected date range
            </div>
          )}
        </div>
      )}

      {/* Movements Table */}
      <div className="bg-white rounded-lg shadow overflow-hidden">
        <div className="overflow-x-auto">
          {(filterQtyOnly || filterBalanceOnly) && (
            <div className="px-4 py-2 bg-amber-50 border-b border-amber-100 text-xs text-amber-900 flex items-center justify-between">
              <span>
                {filterQtyOnly
                  ? `Showing movements with quantity only (${displayMovements.length})`
                  : `Showing movements with balance after > 0 (${displayMovements.length})`}
              </span>
              <button
                type="button"
                className="text-amber-800 underline"
                onClick={() => {
                  setFilterQtyOnly(false);
                  setFilterBalanceOnly(false);
                  baseColumnSort('dateTime');
                }}
              >
                Clear filter
              </button>
            </div>
          )}
          <table className={INVENTORY_WORKLIST_TABLE_CLASS} data-inventory-worklist-table="true">
            <thead className="bg-gray-50">
              <tr>
                {showCol('dateTime') ? (
                  <SortableTableHeader label="Date & Time" field="dateTime" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} className={INVENTORY_COL_FILL_CLASS} />
                ) : null}
                {showCol('product') ? (
                  <SortableTableHeader label="Product" field="product" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} className={INVENTORY_COL_FILL_CLASS} />
                ) : null}
                {showCol('category') ? (
                  <SortableTableHeader label="Category" field="category" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('type') ? (
                  <SortableTableHeader label="Type" field="type" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('quantity') ? (
                  <SortableTableHeader label="Quantity" field="quantity" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} align="right" filtered={filterQtyOnly} className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('unitCost') ? (
                  <SortableTableHeader label="Unit Cost" field="unitCost" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} align="right" className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('totalValue') ? (
                  <SortableTableHeader label="Total Value" field="totalValue" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} align="right" className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('balanceAfter') ? (
                  <SortableTableHeader label="Balance After" field="balanceAfter" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} align="right" filtered={filterBalanceOnly} className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('reference') ? (
                  <SortableTableHeader label="Reference" field="reference" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
                {showCol('notes') ? (
                  <SortableTableHeader label="Notes" field="notes" activeField={sortField} direction={sortOrder} onSort={handleColumnSort} className={INVENTORY_COL_FIT_CLASS} />
                ) : null}
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {displayMovements.length === 0 ? (
                <tr>
                  <td colSpan={columnPrefs.visibleCount} className="px-6 py-8 text-center text-gray-500">
                    {searchTerm || selectedType !== 'ALL' || startDate || endDate
                      ? 'No movements match your filters'
                      : 'No stock movements recorded yet'}
                  </td>
                </tr>
              ) : (
                displayMovements.map((movement: StockMovementRow) => {
                  const product = productMap.get(movement.productId);
                  const movementConfig = MOVEMENT_TYPES[movement.movementType as MovementType] || {
                    label: movement.movementType,
                    color: 'bg-gray-100 text-gray-800',
                    icon: '📋',
                    sign: '+',
                  };

                  const quantity = new Decimal(movement.quantity || 0);
                  const unitCost = new Decimal(movement.unitCost || 0);
                  const totalValue = quantity.abs().times(unitCost);

                  return (
                    <tr key={movement.id} className="hover:bg-gray-50">
                      {showCol('dateTime') ? (
                      <td className={`px-4 py-4 ${INVENTORY_COL_FILL_CLASS}`}>
                        <div className="text-sm text-gray-900 truncate min-w-0">
                          {formatDisplayDate(movement.createdAt)}
                        </div>
                        <div className="text-xs text-gray-500 truncate min-w-0">
                          {movement.createdAt?.includes('T') ? movement.createdAt.split('T')[1].substring(0, 8) : 'N/A'}
                        </div>
                      </td>
                      ) : null}

                      {showCol('product') ? (
                      <td className={`px-4 py-4 ${INVENTORY_COL_FILL_CLASS}`}>
                        <div className="text-sm font-medium text-gray-900 truncate min-w-0">
                          {movement.productName || product?.name || 'Unknown'}
                        </div>
                        {product && (
                          <div className="text-xs text-gray-500 truncate min-w-0">
                            SKU: {product.sku}
                          </div>
                        )}
                        {movement.batchNumber && (
                          <div className="text-xs text-gray-500 truncate min-w-0">
                            Batch: {movement.batchNumber}
                          </div>
                        )}
                      </td>
                      ) : null}

                      {showCol('category') ? (
                      <td className={`px-4 py-4 ${INVENTORY_COL_FIT_CLASS}`}>
                        {(() => {
                          const cat = movement.productCategory || product?.category;
                          return (
                            <span className={`inline-flex px-2 py-1 text-xs font-medium rounded-full ${cat ? 'bg-blue-50 text-blue-700' : 'text-gray-400'
                              }`}>
                              {cat || '\u2014'}
                            </span>
                          );
                        })()}
                      </td>
                      ) : null}

                      {showCol('type') ? (
                      <td className={`px-4 py-4 ${INVENTORY_COL_FIT_CLASS}`}>
                        <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${movementConfig.color}`}>
                          {movementConfig.icon} {movementConfig.label}
                        </span>
                      </td>
                      ) : null}

                      {showCol('quantity') ? (
                      <td className={`px-4 py-4 text-right ${INVENTORY_COL_FIT_CLASS}`}>
                        <div className={`text-sm font-medium ${movementConfig.sign === '+' ? 'text-green-600' : 'text-red-600'
                          }`}>
                          {movementConfig.sign}{quantity.abs().toFixed(2)}
                        </div>
                        <div className="text-xs text-gray-500">
                          {movement.productUom || product?.unitOfMeasure || 'PCS'}
                        </div>
                      </td>
                      ) : null}

                      {showCol('unitCost') ? (
                      <td className={`px-4 py-4 text-right text-sm text-gray-900 ${INVENTORY_COL_FIT_CLASS}`}>
                        {unitCost.greaterThan(0) ? formatCurrency(unitCost.toNumber()) : '-'}
                      </td>
                      ) : null}

                      {showCol('totalValue') ? (
                      <td className={`px-4 py-4 text-right text-sm font-medium text-gray-900 ${INVENTORY_COL_FIT_CLASS}`}>
                        {totalValue.greaterThan(0) ? formatCurrency(totalValue.toNumber()) : '-'}
                      </td>
                      ) : null}

                      {showCol('balanceAfter') ? (
                      <td className={`px-4 py-4 text-right ${INVENTORY_COL_FIT_CLASS}`}>
                        {movement.balanceAfter != null ? (
                          <>
                            <div className="text-sm font-medium text-gray-900">
                              {new Decimal(movement.balanceAfter).toFixed(2)}
                            </div>
                            <div className="text-xs text-gray-500">
                              after movement
                            </div>
                          </>
                        ) : (
                          <div className="text-sm text-gray-400">—</div>
                        )}
                      </td>
                      ) : null}

                      {showCol('reference') ? (
                      <td className={`px-4 py-4 ${INVENTORY_COL_FIT_CLASS}`}>
                        {movement.referenceType && movement.referenceId ? (
                          <div className="text-sm text-blue-600">
                            {movement.referenceType === 'SALE' && movement.saleNumber
                              ? movement.saleNumber
                              : movement.referenceType === 'GOODS_RECEIPT' && movement.grNumber
                                ? movement.grNumber
                                : movement.referenceType === 'STORE_TRANSFER' && movement.transferNumber
                                  ? movement.transferNumber
                                  : movement.referenceType
                                    ? movement.referenceType.replace(/_/g, ' ')
                                    : '-'}
                          </div>
                        ) : (
                          <div className="text-sm text-gray-400">-</div>
                        )}
                        {movement.referenceType === 'GOODS_RECEIPT' && movement.supplierName && (
                          <div className="text-xs text-indigo-600 font-medium">
                            {movement.supplierName}
                          </div>
                        )}
                        {movement.userName && (
                          <div className="text-xs text-gray-500">
                            by {movement.userName}
                          </div>
                        )}
                      </td>
                      ) : null}

                      {showCol('notes') ? (
                      <td className={`px-4 py-4 ${INVENTORY_COL_FIT_CLASS}`}>
                        <div className="text-sm text-gray-600 truncate">
                          {movement.notes || '-'}
                        </div>
                      </td>
                      ) : null}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination Controls */}
      {totalCount > 0 && (
        <div className="mt-6 flex justify-between items-center">
          <div className="text-sm text-gray-600">
            Page {page} • Showing {((page - 1) * limit) + 1}–{Math.min(page * limit, totalCount)} of {totalCount}
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => setPage(Math.max(1, page - 1))}
              disabled={page === 1}
              className="px-4 py-2 text-sm bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              ← Previous
            </button>
            <button
              onClick={() => setPage(page + 1)}
              disabled={page * limit >= totalCount}
              className="px-4 py-2 text-sm bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Next →
            </button>
          </div>
        </div>
      )}

      </AdaptivePage>
    </div>
  );
}
