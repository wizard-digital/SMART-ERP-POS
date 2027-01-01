/**
 * Resolve effective tenant capabilities from settings flags (pure SSOT).
 * No DB I/O — callers pass the already-loaded system_settings snapshot.
 */

import {
  TENANT_CAPABILITY_CATALOG,
  getTenantCapability,
  type TenantCapabilityDef,
  type TenantCapabilitySettingsKey,
} from './tenantCapabilityCatalog.js';

export type TenantCapabilityFlagSnapshot = Partial<
  Record<TenantCapabilitySettingsKey, boolean | null | undefined>
>;

export type CapabilityBlockReason =
  | 'planned'
  | 'flag_off'
  | 'dependency_off'
  | 'missing_settings_key';

export interface ResolvedTenantCapability {
  id: string;
  def: TenantCapabilityDef;
  /** Raw flag on (ignores deps) — false for planned */
  flagOn: boolean;
  /** Effective: live + flag on + all requires effective */
  enabled: boolean;
  /** Why not enabled (empty when enabled) */
  blockedBy: CapabilityBlockReason[];
  /** Dependency ids that are not effective */
  missingRequires: string[];
}

function rawFlagOn(
  def: TenantCapabilityDef,
  flags: TenantCapabilityFlagSnapshot,
): boolean {
  if (def.lifecycle === 'planned' || !def.settingsKey) return false;
  return Boolean(flags[def.settingsKey]);
}

/**
 * Resolve all catalog capabilities. Dependencies are evaluated against
 * other capabilities' effective state (topo-friendly: catalog order must
 * list parents before children — enforced by catalog test).
 */
export function resolveTenantCapabilities(
  flags: TenantCapabilityFlagSnapshot,
): Record<string, ResolvedTenantCapability> {
  const out: Record<string, ResolvedTenantCapability> = {};

  for (const def of TENANT_CAPABILITY_CATALOG) {
    const flagOn = rawFlagOn(def, flags);
    const blockedBy: CapabilityBlockReason[] = [];
    const missingRequires: string[] = [];

    if (def.lifecycle === 'planned') {
      blockedBy.push('planned');
    } else if (!def.settingsKey) {
      blockedBy.push('missing_settings_key');
    } else if (!flagOn) {
      blockedBy.push('flag_off');
    }

    for (const reqId of def.requires) {
      const parent = out[reqId];
      if (!parent?.enabled) {
        missingRequires.push(reqId);
        if (!blockedBy.includes('dependency_off')) {
          blockedBy.push('dependency_off');
        }
      }
    }

    const enabled =
      def.lifecycle === 'live' &&
      Boolean(def.settingsKey) &&
      flagOn &&
      missingRequires.length === 0;

    out[def.id] = {
      id: def.id,
      def,
      flagOn,
      enabled,
      blockedBy: enabled ? [] : blockedBy,
      missingRequires,
    };
  }

  return out;
}

export function isCapabilityEnabled(
  flags: TenantCapabilityFlagSnapshot,
  id: string,
): boolean {
  return Boolean(resolveTenantCapabilities(flags)[id]?.enabled);
}

/**
 * Build a system_settings patch when the user toggles a live capability.
 * Applies disablesWhenOff cascade. Returns null if toggle is not writable.
 */
export function buildCapabilityTogglePatch(
  capabilityId: string,
  nextEnabled: boolean,
  currentFlags: TenantCapabilityFlagSnapshot,
): Partial<Record<TenantCapabilitySettingsKey, boolean>> | null {
  const def = getTenantCapability(capabilityId);
  if (!def || def.lifecycle !== 'live' || !def.settingsKey) {
    return null;
  }

  if (nextEnabled) {
    for (const reqId of def.requires) {
      if (!isCapabilityEnabled(currentFlags, reqId)) {
        return null;
      }
    }
  }

  const patch: Partial<Record<TenantCapabilitySettingsKey, boolean>> = {
    [def.settingsKey]: nextEnabled,
  };

  if (!nextEnabled) {
    for (const childId of def.disablesWhenOff) {
      const child = getTenantCapability(childId);
      if (child?.lifecycle === 'live' && child.settingsKey) {
        patch[child.settingsKey] = false;
      }
    }
  }

  return patch;
}

export function snapshotFlagsFromSettings(settings: {
  isMultistoreEnabled?: boolean | null;
  requisitionEngineEnabled?: boolean | null;
  internalIssueEngineEnabled?: boolean | null;
  restaurantModeEnabled?: boolean | null;
  restaurantAllowOversell?: boolean | null;
  kitchenProductionEnabled?: boolean | null;
  salesTargetsEnabled?: boolean | null;
  multiPriceEnabled?: boolean | null;
  treasuryDocumentEnabled?: boolean | null;
  badDebtWriteoffEnabled?: boolean | null;
  lossQuarantineDocumentEnabled?: boolean | null;
}): TenantCapabilityFlagSnapshot {
  return {
    isMultistoreEnabled: settings.isMultistoreEnabled,
    requisitionEngineEnabled: settings.requisitionEngineEnabled,
    internalIssueEngineEnabled: settings.internalIssueEngineEnabled,
    restaurantModeEnabled: settings.restaurantModeEnabled,
    restaurantAllowOversell: settings.restaurantAllowOversell,
    kitchenProductionEnabled: settings.kitchenProductionEnabled,
    salesTargetsEnabled: settings.salesTargetsEnabled,
    multiPriceEnabled: settings.multiPriceEnabled,
    treasuryDocumentEnabled: settings.treasuryDocumentEnabled,
    badDebtWriteoffEnabled: settings.badDebtWriteoffEnabled,
    lossQuarantineDocumentEnabled: settings.lossQuarantineDocumentEnabled,
  };
}
