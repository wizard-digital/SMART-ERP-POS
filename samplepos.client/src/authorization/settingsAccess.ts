import { DATA_MANAGEMENT_PERMISSIONS, GL_REPAIR_PERMISSIONS } from '@shared/authorization/accessGroups';

export const SETTINGS_TABS = [
  'invoice',
  'company',
  'users',
  'system',
  'branding',
  'printing',
  'notifications',
  'partners',
  'sales-departments',
  'data',
  'offline',
  'gl-integrity',
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export function isSettingsTab(value: string | null): value is SettingsTab {
  return !!value && (SETTINGS_TABS as readonly string[]).includes(value);
}

/** Settings tabs the user may open. Each tab follows the permission its data needs. */
export function visibleSettingsTabs(permissions: ReadonlySet<string>): Record<SettingsTab, boolean> {
  const has = (...keys: readonly string[]) => keys.some((key) => permissions.has(key));
  const system = has('system.read');
  return {
    invoice: system,
    company: system,
    users: has('system.users_read'),
    system,
    branding: system || has('settings.update'),
    printing: system,
    notifications: system || has('settings.update'),
    partners: has('system.trading_partners') || (system && has('settings.read')),
    'sales-departments': has('sales_departments.read', 'sales_departments.manage'),
    data: has(...DATA_MANAGEMENT_PERMISSIONS),
    offline: system,
    'gl-integrity': GL_REPAIR_PERMISSIONS.every((key) => permissions.has(key)),
  };
}

export function resolveSettingsTab(requested: string, visible: Record<SettingsTab, boolean>): SettingsTab | null {
  if (isSettingsTab(requested) && visible[requested]) return requested;
  return SETTINGS_TABS.find((tab) => visible[tab]) ?? null;
}
