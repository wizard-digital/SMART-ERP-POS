/**
 * Internal Supply workbench SSOT (Phase H + integrity lock).
 *
 * One desk for inventory-distribution custody:
 *   Request (requisition) → Fulfill (approve/dispatch/receive) → Issue (5150).
 *
 * Reuses existing engines only — Multistore transfers + Store Issue.
 * No second stock mover. Nested under Store Network (like Receiving under Goods Receipts).
 */

export const INTERNAL_SUPPLY_ROOT = '/inventory/internal-supply' as const;

export const INTERNAL_SUPPLY_REQUESTS_ROUTE = `${INTERNAL_SUPPLY_ROOT}/requests` as const;
export const INTERNAL_SUPPLY_FULFILL_ROUTE = `${INTERNAL_SUPPLY_ROOT}/fulfill` as const;
export const INTERNAL_SUPPLY_ISSUE_ROUTE = `${INTERNAL_SUPPLY_ROOT}/issue` as const;

/** Legacy paths — redirect into the workbench (no duplicate top tabs). */
export const LEGACY_REQUISITIONS_ROUTE = '/inventory/requisitions' as const;
export const LEGACY_TRANSFER_APPROVALS_ROUTE = '/inventory/transfer-approvals' as const;

export type InternalSupplyArea = 'requests' | 'fulfill' | 'issue';

/** RBAC OR — transfer operators OR Store Issue operators can open the desk. */
export const INTERNAL_SUPPLY_ACCESS_PERMISSIONS = [
  'inventory.transfer.request',
  'inventory.transfer.approve',
  'inventory.transfer.dispatch',
  'inventory.transfer.receive',
  'inventory.transfer.direct',
  'inventory.transfer.override',
  'kitchen.production.read',
  'kitchen.production.create',
  'kitchen.production.post',
  'kitchen.production.reverse',
  'inventory.adjust',
] as const;

/** Issue section — operators and readers of the Store Issue engine. */
export const INTERNAL_SUPPLY_ISSUE_PERMISSIONS = [
  'inventory.read',
  'kitchen.production.read',
  'kitchen.production.create',
  'kitchen.production.post',
  'kitchen.production.reverse',
  'inventory.adjust',
] as const;

/**
 * Store Network / More tabs replaced by the workbench when it is active.
 * Transfers (DIRECT/emergency) stay as their own Store Network entry.
 */
export const INTERNAL_SUPPLY_ABSORBED_NAV_IDS = [
  'requisitions',
  'transfer-approvals',
  'store-issue',
] as const;

export type InternalSupplyTenantFlags = {
  isMultistoreEnabled: boolean;
  requisitionEngineEnabled: boolean;
  restaurantEnabled?: boolean;
  internalIssueEngineEnabled?: boolean;
};

/** Workbench chrome appears when Multistore ∧ requisition engine. */
export function isInternalSupplyWorkbenchActive(
  flags: Pick<InternalSupplyTenantFlags, 'isMultistoreEnabled' | 'requisitionEngineEnabled'>,
): boolean {
  return Boolean(flags.isMultistoreEnabled && flags.requisitionEngineEnabled);
}

/** Issue section on the desk — restaurant OR internal_issue (same Store Issue OR). */
export function isInternalSupplyIssueSectionLive(
  flags: InternalSupplyTenantFlags,
): boolean {
  if (!isInternalSupplyWorkbenchActive(flags)) return false;
  return Boolean(flags.restaurantEnabled || flags.internalIssueEngineEnabled);
}

/**
 * Hide a nav id because the workbench owns that surface.
 * - requisitions / transfer-approvals: whenever workbench is active
 * - store-issue (More): only when Issue section is live on the desk (no dead-end hide)
 */
export function shouldAbsorbNavIdIntoInternalSupply(
  navId: string,
  flags: InternalSupplyTenantFlags,
): boolean {
  if (!(INTERNAL_SUPPLY_ABSORBED_NAV_IDS as readonly string[]).includes(navId)) {
    return false;
  }
  if (navId === 'store-issue') {
    return isInternalSupplyIssueSectionLive(flags);
  }
  return isInternalSupplyWorkbenchActive(flags);
}

export function resolveInternalSupplyArea(pathname: string): InternalSupplyArea {
  const path = pathname.split('?')[0] ?? pathname;
  if (
    path === INTERNAL_SUPPLY_ISSUE_ROUTE ||
    path.startsWith(`${INTERNAL_SUPPLY_ISSUE_ROUTE}/`)
  ) {
    return 'issue';
  }
  if (
    path === INTERNAL_SUPPLY_FULFILL_ROUTE ||
    path.startsWith(`${INTERNAL_SUPPLY_FULFILL_ROUTE}/`)
  ) {
    return 'fulfill';
  }
  return 'requests';
}

/** Pending fulfill deep-link: workbench when engine on, else legacy Approvals. */
export function resolvePendingFulfillPath(requisitionEngineEnabled: boolean): string {
  return requisitionEngineEnabled
    ? INTERNAL_SUPPLY_FULFILL_ROUTE
    : LEGACY_TRANSFER_APPROVALS_ROUTE;
}

/**
 * Store Issue path SSOT — one desk when Internal Supply Issue is live;
 * otherwise kitchen standalone (restaurant-only tenants).
 */
export function resolveStoreIssuePath(flags: InternalSupplyTenantFlags): string {
  return isInternalSupplyIssueSectionLive(flags)
    ? INTERNAL_SUPPLY_ISSUE_ROUTE
    : '/kitchen/store-issues';
}
