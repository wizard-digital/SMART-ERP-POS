/**
 * Warehouse / store-network RBAC helpers (shared client + server).
 * Use TRANSFER_PERMISSION_KEYS — do not duplicate permission strings in UI routes.
 */
import { TRANSFER_PERMISSION_KEYS } from '../types/transferWorkflow.js';

/** Browse store network, locations, dashboards (not POS). */
export const WAREHOUSE_NETWORK_READ_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.REQUEST,
  TRANSFER_PERMISSION_KEYS.APPROVE,
  TRANSFER_PERMISSION_KEYS.DISPATCH,
  TRANSFER_PERMISSION_KEYS.RECEIVE,
  TRANSFER_PERMISSION_KEYS.DIRECT,
  TRANSFER_PERMISSION_KEYS.OVERRIDE,
  'inventory.approve',
  'inventory.manage',
] as const;

/** Pick a store on receipts, adjustments, counts, transfers, and store issues. */
export const STORE_LOCATION_LOOKUP_PERMISSIONS = [
  ...WAREHOUSE_NETWORK_READ_PERMISSIONS,
  'inventory.read',
  'inventory.create',
  'inventory.update',
  'inventory.adjust',
  'inventory.transfer.import',
  'purchasing.read',
  'purchasing.create',
  'purchasing.update',
  'purchasing.post',
  'kitchen.production.read',
  'kitchen.production.create',
  'kitchen.production.post',
  'kitchen.production.reverse',
] as const;

/** List or view transfer documents and workflow capabilities. */
export const WAREHOUSE_TRANSFER_READ_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.REQUEST,
  TRANSFER_PERMISSION_KEYS.APPROVE,
  TRANSFER_PERMISSION_KEYS.DISPATCH,
  TRANSFER_PERMISSION_KEYS.RECEIVE,
  TRANSFER_PERMISSION_KEYS.DIRECT,
  TRANSFER_PERMISSION_KEYS.OVERRIDE,
] as const;

export const WAREHOUSE_TRANSFER_CREATE_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.REQUEST,
  TRANSFER_PERMISSION_KEYS.DIRECT,
  TRANSFER_PERMISSION_KEYS.OVERRIDE,
] as const;

export const WAREHOUSE_TRANSFER_APPROVE_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.APPROVE,
] as const;

export const WAREHOUSE_TRANSFER_DISPATCH_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.DISPATCH,
] as const;

export const WAREHOUSE_TRANSFER_RECEIVE_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.RECEIVE,
] as const;

/** Act on pending transfers. */
export const WAREHOUSE_TRANSFER_FULFILL_PERMISSIONS = [
  TRANSFER_PERMISSION_KEYS.APPROVE,
  TRANSFER_PERMISSION_KEYS.DISPATCH,
  TRANSFER_PERMISSION_KEYS.RECEIVE,
] as const;

export function hasAnyPermission(
  permissions: Iterable<string>,
  keys: readonly string[],
): boolean {
  const set = permissions instanceof Set ? permissions : new Set(permissions);
  return keys.some((key) => set.has(key));
}

export function hasWarehouseNetworkAccess(permissions: Iterable<string>): boolean {
  return hasAnyPermission(permissions, WAREHOUSE_NETWORK_READ_PERMISSIONS);
}

export function hasWarehouseTransferAccess(permissions: Iterable<string>): boolean {
  return hasAnyPermission(permissions, WAREHOUSE_TRANSFER_READ_PERMISSIONS);
}

export function hasStockRequestAccess(permissions: Iterable<string>): boolean {
  return hasAnyPermission(permissions, [
    TRANSFER_PERMISSION_KEYS.REQUEST,
    TRANSFER_PERMISSION_KEYS.DIRECT,
    TRANSFER_PERMISSION_KEYS.OVERRIDE,
  ]);
}

export function hasTransferApprovalAccess(permissions: Iterable<string>): boolean {
  return hasAnyPermission(permissions, WAREHOUSE_TRANSFER_FULFILL_PERMISSIONS);
}

/** Route prefixes cashiers must never open (POS lockdown — UI guard). */
export const WAREHOUSE_ROUTE_PREFIXES = [
  '/inventory/store-network',
  '/inventory/stores',
  '/inventory/store-transfers',
  '/inventory/transfer-approvals',
  '/inventory/internal-supply',
  '/inventory/requisitions',
] as const;

export function isWarehouseRoutePath(pathname: string): boolean {
  return WAREHOUSE_ROUTE_PREFIXES.some(
    (prefix) =>
      pathname === prefix ||
      pathname.startsWith(`${prefix}/`) ||
      pathname.startsWith(prefix),
  );
}
