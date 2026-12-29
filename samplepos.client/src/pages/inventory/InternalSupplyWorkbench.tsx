/**
 * Internal Supply workbench — one desk for request → fulfill → issue.
 * Under Store Network when requisition engine is on (no extra Inventory top tabs).
 *
 * Routes:
 *   /inventory/internal-supply/requests  → requisitions (REQUEST transfers)
 *   /inventory/internal-supply/fulfill   → approve / dispatch / receive
 *   /inventory/internal-supply/issue     → Store Issue (5150) when access on
 */
import { NavLink, Outlet, Navigate, useLocation } from 'react-router-dom';
import { useMemo } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { hasAnyPermission, hasWarehouseTransferAccess } from '@shared/utils/warehouseRbac';
import { useMultistoreEnabled } from '../../hooks/useMultistore';
import { useRequisitionEngineEnabled } from '../../hooks/useRequisitionEngineEnabled';
import { useStoreIssueAccessEnabled } from '../../hooks/useInternalIssueEngineEnabled';
import { useStoreTransfers } from '../../hooks/useWarehouse';
import {
  INTERNAL_SUPPLY_FULFILL_ROUTE,
  INTERNAL_SUPPLY_ISSUE_PERMISSIONS,
  INTERNAL_SUPPLY_ISSUE_ROUTE,
  INTERNAL_SUPPLY_REQUESTS_ROUTE,
  resolveInternalSupplyArea,
  type InternalSupplyArea,
} from '@shared/domain/internalSupplyWorkbenchSsot';
import type { StoreTransfer } from '../../../../shared/types/storeTransfer';
import { OPEN_STORE_TRANSFER_STATUSES } from '../../../../shared/utils/storeTransferStatusSsot';

export type InternalSupplyWorkbenchContext = {
  embedded: true;
  area: InternalSupplyArea;
};

export default function InternalSupplyWorkbench() {
  const location = useLocation();
  const { isMultistoreEnabled, isLoading: multiLoading } = useMultistoreEnabled();
  const { data: engineEnabled = false, isLoading: engineLoading } = useRequisitionEngineEnabled();
  const { data: storeIssueAccess = false, isLoading: issueLoading } = useStoreIssueAccessEnabled();
  const { permissions } = useAuth();
  const held = permissions ?? new Set<string>();
  const canRequest = hasWarehouseTransferAccess(held);
  const canFulfill = canRequest;
  const canIssue = storeIssueAccess && hasAnyPermission(held, INTERNAL_SUPPLY_ISSUE_PERMISSIONS);
  const { data: transfers = [] } = useStoreTransfers(Boolean(isMultistoreEnabled && engineEnabled && canFulfill));

  const area = resolveInternalSupplyArea(location.pathname);
  const fulfillOpen = useMemo(() => {
    return (transfers as StoreTransfer[]).filter(
      (t) =>
        t.workflowMode === 'REQUEST' &&
        (OPEN_STORE_TRANSFER_STATUSES as readonly string[]).includes(t.status),
    ).length;
  }, [transfers]);

  if (multiLoading || engineLoading || (issueLoading && !canRequest)) {
    return (
      <div className="p-6 text-sm text-gray-500" data-internal-supply-boot="true">
        Loading internal supply…
      </div>
    );
  }

  if (!isMultistoreEnabled || !engineEnabled) {
    return <Navigate to={canRequest ? '/inventory/store-transfers' : '/kitchen/store-issues'} replace />;
  }

  const areaAllowed = { requests: canRequest, fulfill: canFulfill, issue: canIssue }[area];
  if (!areaAllowed && (area !== 'issue' || !issueLoading)) {
    const fallback = canRequest ? INTERNAL_SUPPLY_REQUESTS_ROUTE : canIssue ? INTERNAL_SUPPLY_ISSUE_ROUTE : '/dashboard';
    return <Navigate to={fallback} replace />;
  }

  const outletCtx: InternalSupplyWorkbenchContext = {
    embedded: true,
    area,
  };

  const tabBase =
    'relative flex items-center gap-1.5 sm:gap-2 px-3 py-2 sm:px-3.5 sm:py-2 text-sm font-medium border-b-2 -mb-px transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 rounded-t-md min-h-[var(--layout-touch-target)] sm:min-h-0';
  const tabActive = 'border-indigo-600 text-indigo-900 bg-white';
  const tabIdle = 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300';

  return (
    <div className="flex flex-col min-h-0 flex-1" data-testid="internal-supply-workbench">
      <header
        className="border-b border-slate-200 bg-gradient-to-b from-slate-50 to-white"
        data-internal-supply-workbench-chrome="true"
      >
        <div className="px-3 sm:px-6 pt-2.5 sm:pt-3 pb-0">
          <div
            className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-4"
            data-internal-supply-workbench-title-row="true"
          >
            <div className="min-w-0 shrink-0">
              <p className="text-[10px] sm:text-xs font-semibold uppercase tracking-wide text-indigo-800/80">
                Store Network · custody
              </p>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight mt-0.5">
                Internal supply
              </h1>
              <p className="hidden lg:block text-xs text-slate-600 mt-0.5 max-w-md leading-snug">
                Request, fulfill, and issue from one desk — same Multistore + Store Issue engines.
              </p>
            </div>

            <nav
              className="flex min-w-0 flex-1 justify-start gap-1 overflow-x-auto sm:justify-end sm:gap-2"
              aria-label="Internal supply sections"
              role="tablist"
              data-internal-supply-workbench-tabs="true"
            >
              {canRequest && (
              <NavLink
                to={INTERNAL_SUPPLY_REQUESTS_ROUTE}
                end
                role="tab"
                className={({ isActive }) => `${tabBase} ${isActive ? tabActive : tabIdle}`}
                data-testid="internal-supply-tab-requests"
              >
                Requests
                <span className="text-[11px] font-normal text-slate-500 hidden sm:inline">
                  requisition
                </span>
              </NavLink>
              )}
              {canFulfill && (
              <NavLink
                to={INTERNAL_SUPPLY_FULFILL_ROUTE}
                role="tab"
                className={({ isActive }) => `${tabBase} ${isActive ? tabActive : tabIdle}`}
                data-testid="internal-supply-tab-fulfill"
              >
                Fulfill
                <span className="text-[11px] font-normal text-slate-500 hidden sm:inline">
                  approve · move
                </span>
                {fulfillOpen > 0 && (
                  <span
                    className="inline-flex min-w-[1.25rem] h-5 items-center justify-center rounded-full bg-indigo-600 text-white text-[11px] font-semibold px-1.5"
                    title={`${fulfillOpen} open fulfillment step(s)`}
                    aria-label={`${fulfillOpen} open`}
                  >
                    {fulfillOpen > 99 ? '99+' : fulfillOpen}
                  </span>
                )}
              </NavLink>
              )}
              {canIssue && (
                <NavLink
                  to={INTERNAL_SUPPLY_ISSUE_ROUTE}
                  role="tab"
                  className={({ isActive }) => `${tabBase} ${isActive ? tabActive : tabIdle}`}
                  data-testid="internal-supply-tab-issue"
                >
                  Issue
                  <span className="text-[11px] font-normal text-slate-500 hidden sm:inline">
                    expense 5150
                  </span>
                </NavLink>
              )}
            </nav>
          </div>
        </div>
      </header>

      <div className="flex-1 min-h-0 bg-slate-50/40">
        <Outlet context={outletCtx} />
      </div>
    </div>
  );
}
