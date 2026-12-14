/**
 * Primary Inventory workspace navigation (Phase 1 — Store Network).
 * Multistore-only entries are flagged; InventoryLayout hides them when disabled.
 */

import {
  hasStockRequestAccess,
  hasTransferApprovalAccess,
  hasWarehouseNetworkAccess,
  WAREHOUSE_NETWORK_READ_PERMISSIONS,
} from '@shared/utils/warehouseRbac';
import { TRANSFER_PERMISSION_KEYS } from '@shared/types/transferWorkflow';
import { legacyRoleGrantsPermission } from '@shared/authorization/legacyRoleFallback';
import {
  INTERNAL_SUPPLY_ACCESS_PERMISSIONS,
  shouldAbsorbNavIdIntoInternalSupply,
} from '@shared/domain/internalSupplyWorkbenchSsot';

export type InventoryMoreNavGroup = 'master' | 'procurement' | 'operations' | 'audit';

export interface InventoryNavItem {
  id: string;
  label: string;
  path: string;
  icon: string;
  multistoreOnly?: boolean;
  description?: string;
  group?: InventoryMoreNavGroup;
  matchPrefix?: string;
  /** When set, tab is hidden unless the user holds any of these RBAC keys. */
  requiredPermissions?: readonly string[];
  /** Kitchen/store-issue family — hidden unless restaurant_mode_enabled. */
  restaurantOnly?: boolean;
  /**
   * Store Issue — visible when Restaurant OR Internal issue engine is on.
   * Restaurant tenants keep access without the new flag (OR).
   */
  storeIssueAccess?: boolean;
  /** Requisition hub — hidden unless requisition engine effective (flag ∧ Multistore). */
  requisitionEngineOnly?: boolean;
  /**
   * Absorbed by Internal Supply workbench when requisition engine is on
   * (avoid duplicate Store Network tabs for the same custody flow).
   */
  hideWhenInternalSupplyWorkbench?: boolean;
  /**
   * Plan L1 module required in addition to inventory hub access.
   * Hide the tab when the tenant plan does not include this feature (SSOT).
   */
  requiredPlanFeature?: string;
}

export const INVENTORY_MORE_GROUP_LABELS: Record<InventoryMoreNavGroup, string> = {
  master: 'Master data',
  procurement: 'Procurement',
  operations: 'Operations',
  audit: 'Audit & reports',
};

/** Routes that belong to the Store Network section (sub-nav + primary tab highlight). */
export const STORE_NETWORK_ROUTE_PREFIXES = [
  '/inventory/store-network',
  '/inventory/stores/',
  '/inventory/store-transfers',
  '/inventory/internal-supply',
  '/inventory/requisitions',
  '/inventory/stock-counts',
  '/inventory/transfer-approvals',
  '/inventory/quarantine',
] as const;

/** Core operational tabs — single-store and multistore. */
export const INVENTORY_PRIMARY_NAV: InventoryNavItem[] = [
  { id: 'dashboard', label: 'Dashboard', path: '/inventory', icon: '📊' },
  { id: 'products', label: 'Products', path: '/inventory/products', icon: '🏷️' },
  { id: 'stock', label: 'Stock', path: '/inventory/stock-levels', icon: '📦' },
  {
    id: 'goods-receipts',
    label: 'Goods Receipts',
    path: '/inventory/goods-receipts',
    icon: '📥',
    description: 'Receive stock and attend supplier returns from one desk',
  },
  {
    id: 'purchase-orders',
    label: 'Purchase Orders',
    path: '/inventory/purchase-orders',
    icon: '📝',
    requiredPlanFeature: 'purchase_orders',
  },
  {
    id: 'document-intelligence',
    label: 'Doc Intelligence',
    path: '/inventory/document-intelligence',
    icon: '📄',
    description:
      'Import supplier documents — review, correct, draft PO, then draft goods receipt',
    requiredPlanFeature: 'purchase_orders',
    requiredPermissions: ['purchasing.read', 'accounting.read', 'inventory.read'],
  },
  { id: 'adjustments', label: 'Adjustments', path: '/inventory/adjustments', icon: '⚖️' },
  {
    id: 'store-network',
    label: 'Store Network',
    path: '/inventory/store-network/stores',
    icon: '🏪',
    multistoreOnly: true,
    requiredPermissions: WAREHOUSE_NETWORK_READ_PERMISSIONS,
  },
];

/** Secondary tools — overflow menu (More ▾). */
export const INVENTORY_MORE_NAV: InventoryNavItem[] = [
  {
    id: 'uoms',
    label: 'Units of Measure',
    path: '/inventory/uoms',
    icon: '📐',
    group: 'master',
    description: 'Define BOX, PCS, and conversion factors for MUoM products',
  },
  {
    id: 'batches',
    label: 'Batch Management',
    path: '/inventory/batches',
    icon: '🧪',
    group: 'operations',
    description: 'Lot numbers, expiry dates, and FEFO batch traceability',
  },
  {
    id: 'quarantine',
    label: 'Quarantine',
    path: '/inventory/quarantine',
    icon: '🚧',
    group: 'operations',
    description:
      'Expired / damaged quarantine aging (soft or hard) — still on inventory until dispose',
  },
  {
    id: 'store-issue',
    label: 'Store Issue',
    path: '/kitchen/store-issues',
    icon: '📤',
    group: 'operations',
    description:
      'Issue store goods to expense (5150) — kitchen/bar or department disbursement after custody',
    storeIssueAccess: true,
    /**
     * Absorbed into Internal supply Issue when workbench Issue section is live
     * (see shouldAbsorbNavIdIntoInternalSupply) — never hide without a replacement.
     */
    hideWhenInternalSupplyWorkbench: true,
    requiredPermissions: [
      'kitchen.production.read',
      'kitchen.production.create',
      'kitchen.production.post',
      'inventory.adjust',
    ],
  },
  {
    id: 'partner-transfers',
    label: 'Partner Transfers',
    path: '/inventory/partner-transfers',
    icon: '🤝',
    group: 'operations',
    description:
      'Dispatch goods to another company (signed .sptx export); inbound partner packages live under Goods Receipts',
    // Same gate as Stock Transfer dispatch (tenants whose RBAC catalog predates the transfer keys use legacy approve).
    requiredPermissions: [TRANSFER_PERMISSION_KEYS.DISPATCH, TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE],
  },
  {
    id: 'stock-movements',
    label: 'Movement History',
    path: '/inventory/stock-movements',
    icon: '📋',
    group: 'audit',
    description: 'Full stock ledger — sales, GRNs, adjustments, transfers',
  },
  {
    id: 'barcode-lookup',
    label: 'Barcode Lookup',
    path: '/inventory/barcode-lookup',
    icon: '📡',
    group: 'audit',
    description: 'Scan or search barcodes to find products quickly',
  },
  {
    id: 'reports',
    label: 'Inventory Reports',
    path: '/reports',
    icon: '📊',
    group: 'audit',
    matchPrefix: '/reports',
    description: 'Valuation, reconciliation, margins, and store network KPIs',
    requiredPlanFeature: 'reports',
  },
];

/** Sub-navigation inside Store Network (multistore ON only). */
export const STORE_NETWORK_NAV: InventoryNavItem[] = [
  {
    id: 'stores',
    label: 'Stores',
    path: '/inventory/store-network/stores',
    icon: '🏪',
    requiredPermissions: WAREHOUSE_NETWORK_READ_PERMISSIONS,
  },
  {
    id: 'assortment',
    label: 'Assortment',
    path: '/inventory/store-network/assortment',
    icon: '🧩',
    requiredPermissions: ['inventory.manage', TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE],
  },
  {
    id: 'transfers',
    label: 'Transfers',
    path: '/inventory/store-transfers',
    icon: '🚚',
    requiredPermissions: [
      TRANSFER_PERMISSION_KEYS.REQUEST,
      TRANSFER_PERMISSION_KEYS.DIRECT,
      TRANSFER_PERMISSION_KEYS.OVERRIDE,
      TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE,
    ],
  },
  {
    id: 'internal-supply',
    label: 'Internal supply',
    path: '/inventory/internal-supply/requests',
    icon: '📋',
    multistoreOnly: true,
    requisitionEngineOnly: true,
    description:
      'One desk: request → fulfill → issue (Multistore transfers + Store Issue; no second engine)',
    requiredPermissions: [...INTERNAL_SUPPLY_ACCESS_PERMISSIONS],
  },
  {
    id: 'stock-counts',
    label: 'Stock Counts',
    path: '/inventory/stock-counts',
    icon: '🔢',
    requiredPermissions: WAREHOUSE_NETWORK_READ_PERMISSIONS,
  },
  {
    id: 'quarantine',
    label: 'Quarantine',
    path: '/inventory/quarantine',
    icon: '🚧',
    requiredPermissions: WAREHOUSE_NETWORK_READ_PERMISSIONS,
  },
  {
    id: 'transfer-approvals',
    label: 'Approvals',
    path: '/inventory/transfer-approvals',
    icon: '✅',
    /** When requisition engine on → Internal supply Fulfill; keep for non-requisition Multistore */
    hideWhenInternalSupplyWorkbench: true,
    requiredPermissions: [
      TRANSFER_PERMISSION_KEYS.APPROVE,
      TRANSFER_PERMISSION_KEYS.DISPATCH,
      TRANSFER_PERMISSION_KEYS.RECEIVE,
      TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE,
    ],
  },
  {
    id: 'locations',
    label: 'Locations',
    path: '/inventory/store-network/locations',
    icon: '📍',
    requiredPermissions: WAREHOUSE_NETWORK_READ_PERMISSIONS,
  },
  {
    id: 'settings',
    label: 'Settings',
    path: '/inventory/store-network/settings',
    icon: '⚙️',
    requiredPermissions: ['settings.update', TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE],
  },
];

export function isStoreNetworkSectionPath(pathname: string): boolean {
  return STORE_NETWORK_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(prefix),
  );
}

export function isInventoryNavActive(pathname: string, path: string): boolean {
  if (path === '/inventory') {
    return pathname === '/inventory';
  }
  if (path === '/inventory/stock-levels') {
    return pathname === '/inventory/stock-levels';
  }
  // Receiving workbench: highlight Goods Receipts for receipts + returns sub-routes
  if (path === '/inventory/goods-receipts') {
    return (
      pathname === '/inventory/goods-receipts' ||
      pathname.startsWith('/inventory/goods-receipts/')
    );
  }
  if (path.startsWith('/inventory/store-network')) {
    return isStoreNetworkSectionPath(pathname);
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

export function isStoreNetworkNavActive(pathname: string, path: string): boolean {
  if (path === '/inventory/store-network/stores') {
    return (
      pathname === '/inventory/store-network/stores' ||
      pathname.startsWith('/inventory/stores/') ||
      pathname === '/inventory/store-network'
    );
  }
  if (path.startsWith('/inventory/internal-supply')) {
    return (
      pathname.startsWith('/inventory/internal-supply') ||
      pathname.startsWith('/inventory/requisitions') ||
      pathname.startsWith('/inventory/transfer-approvals')
    );
  }
  return pathname === path || pathname.startsWith(`${path}/`);
}

export function isInventoryMoreNavActive(pathname: string, tab: InventoryNavItem): boolean {
  if (tab.matchPrefix) {
    return pathname.startsWith(tab.matchPrefix);
  }
  return isInventoryNavActive(pathname, tab.path);
}

export function groupInventoryMoreNav(tabs: InventoryNavItem[]): Array<{
  group: InventoryMoreNavGroup;
  label: string;
  items: InventoryNavItem[];
}> {
  const order: InventoryMoreNavGroup[] = ['master', 'procurement', 'operations', 'audit'];
  return order
    .map((group) => ({
      group,
      label: INVENTORY_MORE_GROUP_LABELS[group],
      items: tabs.filter((t) => t.group === group),
    }))
    .filter((section) => section.items.length > 0);
}

function canSeeNavItem(
  tab: InventoryNavItem,
  permissions: Set<string>,
  userRole?: string,
): boolean {
  if (!tab.requiredPermissions?.length) return true;
  const useLegacy = permissions.size === 0;
  return tab.requiredPermissions.some(
    (key) => permissions.has(key) || (useLegacy && legacyRoleGrantsPermission(userRole, key)),
  );
}

/** Filter nav items by RBAC permission keys (manager/admin legacy fallback). */
export function filterInventoryNavByPermissions(
  tabs: InventoryNavItem[],
  permissions: Set<string>,
  userRole?: string,
): InventoryNavItem[] {
  return tabs.filter((tab) => canSeeNavItem(tab, permissions, userRole));
}

/** Hide multistore / restaurant / store-issue / requisition tabs when those flags are off. */
export function filterInventoryNavByTenantFlags(
  tabs: InventoryNavItem[],
  flags: {
    isMultistoreEnabled: boolean;
    restaurantEnabled: boolean;
    requisitionEngineEnabled?: boolean;
    internalIssueEngineEnabled?: boolean;
  },
): InventoryNavItem[] {
  const supplyFlags = {
    isMultistoreEnabled: flags.isMultistoreEnabled,
    requisitionEngineEnabled: Boolean(flags.requisitionEngineEnabled),
    restaurantEnabled: flags.restaurantEnabled,
    internalIssueEngineEnabled: flags.internalIssueEngineEnabled,
  };
  return tabs.filter((tab) => {
    if (tab.multistoreOnly && !flags.isMultistoreEnabled) return false;
    if (tab.restaurantOnly && !flags.restaurantEnabled) return false;
    if (
      tab.storeIssueAccess &&
      !flags.restaurantEnabled &&
      !flags.internalIssueEngineEnabled
    ) {
      return false;
    }
    if (tab.requisitionEngineOnly && !flags.requisitionEngineEnabled) return false;
    if (
      tab.hideWhenInternalSupplyWorkbench &&
      shouldAbsorbNavIdIntoInternalSupply(tab.id, supplyFlags)
    ) {
      return false;
    }
    return true;
  });
}

/** Hide nested tabs the tenant plan does not entitle (fail-closed). */
export function filterInventoryNavByPlanFeatures(
  tabs: InventoryNavItem[],
  planFeatures: readonly string[] | null | undefined,
): InventoryNavItem[] {
  return tabs.filter((tab) => {
    if (!tab.requiredPlanFeature) return true;
    // Lazy import avoided — call shared allow with reports←basic_reports alias
    const feats = planFeatures ?? [];
    if (feats.includes(tab.requiredPlanFeature)) return true;
    if (tab.requiredPlanFeature === 'reports' && feats.includes('basic_reports')) return true;
    return false;
  });
}

export {
  hasStockRequestAccess,
  hasTransferApprovalAccess,
  hasWarehouseNetworkAccess,
};
