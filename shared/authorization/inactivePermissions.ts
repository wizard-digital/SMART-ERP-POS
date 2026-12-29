/**
 * Catalog keys that no screen or endpoint enforces.
 * They stay valid so existing roles still save, but the role editor hides them.
 */
export const INACTIVE_PERMISSION_KEYS: readonly string[] = [
  'sales.delete',
  'sales.export',
  'pos.void',
  'reports.read',
  'reports.create',
  'reports.hr_view',
  'banking.export',
  'crm.manage',
  'distribution.delete',
  'distribution.approve',
];

const INACTIVE = new Set(INACTIVE_PERMISSION_KEYS);

export function isInactivePermission(key: string): boolean {
  return INACTIVE.has(key);
}
