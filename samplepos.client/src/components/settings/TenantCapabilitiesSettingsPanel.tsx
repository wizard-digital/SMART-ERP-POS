/**
 * Settings → Optional modules — catalog-driven toggles (SSOT).
 * Live engines write existing system_settings fields; planned engines are visible but disabled.
 * Multistore toggle stays in the warehouse section (catalog settingsPanel=warehouse).
 */

import {
  buildCapabilityTogglePatch,
  listTenantCapabilities,
  snapshotFlagsFromSettings,
  type TenantCapabilityDef,
} from '@shared/capabilities';
import { useSettingAccessAllows } from '../../hooks/useSettingAccess';

export type CapabilitySettingsSlice = {
  isMultistoreEnabled?: boolean;
  requisitionEngineEnabled?: boolean;
  internalIssueEngineEnabled?: boolean;
  restaurantModeEnabled?: boolean;
  restaurantAllowOversell?: boolean;
  kitchenProductionEnabled?: boolean;
  salesTargetsEnabled?: boolean;
  multiPriceEnabled?: boolean;
  multiPriceMissingPolicy?: 'FALLBACK_RETAIL' | 'STRICT';
  treasuryDocumentEnabled?: boolean;
  badDebtWriteoffEnabled?: boolean;
  lossQuarantineDocumentEnabled?: boolean;
};

type Props = {
  settings: CapabilitySettingsSlice;
  onSave: (updates: Partial<CapabilitySettingsSlice>) => void;
  isSaving: boolean;
};

function isFlagOn(settings: CapabilitySettingsSlice, def: TenantCapabilityDef): boolean {
  if (!def.settingsKey) return false;
  return Boolean(settings[def.settingsKey as keyof CapabilitySettingsSlice]);
}

function dependencySatisfied(
  settings: CapabilitySettingsSlice,
  def: TenantCapabilityDef,
): boolean {
  const flags = snapshotFlagsFromSettings(settings);
  for (const reqId of def.requires) {
    const parent = listTenantCapabilities().find((c) => c.id === reqId);
    if (!parent?.settingsKey) return false;
    if (!flags[parent.settingsKey]) return false;
  }
  return true;
}

export default function TenantCapabilitiesSettingsPanel({
  settings,
  onSave,
  isSaving,
}: Props) {
  const planAllowsSetting = useSettingAccessAllows();
  const rows = listTenantCapabilities({ settingsPanel: 'optional_modules' }).filter((def) =>
    planAllowsSetting(def.id),
  );
  const multistoreOn = Boolean(settings.isMultistoreEnabled);

  return (
    <div className="space-y-4" data-settings-optional-modules="true">
      <div>
        <h3 className="text-lg font-semibold text-gray-900">Modules &amp; engines</h3>
        <p className="mt-1 text-sm text-gray-500">
          Each live switch saves immediately into this tenant&apos;s settings only. Only
          engines included in your plan appear here. Multistore is controlled under Warehouse
          / Multistore — not duplicated here.
        </p>
        <p className="mt-2 text-xs text-gray-500" data-capability-multistore-status="true">
          Multistore foundation:{' '}
          <span className="font-medium text-gray-800">
            {multistoreOn ? 'ON' : 'OFF'}
          </span>
          {!multistoreOn && (
            <span> — enable Multistore (Warehouse settings) before Requisition can be turned on.</span>
          )}
        </p>
      </div>

      {rows.length === 0 && (
        <p className="text-sm text-gray-500" data-settings-plan-empty="true">
          No optional engines are included in this plan. Contact your platform administrator
          if you need additional settings unlocked.
        </p>
      )}

      {rows.map((def) => {
        const planned = def.lifecycle === 'planned';
        const depsOk = dependencySatisfied(settings, def);
        const checked = !planned && isFlagOn(settings, def) && depsOk;
        const disabled = isSaving || planned || (!depsOk && def.requires.length > 0);
        const inputId = def.settingsKey ?? `capability-${def.id}`;

        return (
          <div
            key={def.id}
            className="rounded-md border border-gray-200 bg-gray-50 px-3 py-3"
            data-capability-id={def.id}
            data-capability-lifecycle={def.lifecycle}
          >
            <div className="flex items-start">
              <input
                type="checkbox"
                id={inputId}
                checked={checked}
                disabled={disabled}
                data-sales-targets-enabled-toggle={
                  def.id === 'sales_targets' ? 'true' : undefined
                }
                data-requisition-engine-enabled-toggle={
                  def.id === 'requisition' ? 'true' : undefined
                }
                data-internal-issue-engine-enabled-toggle={
                  def.id === 'internal_issue' ? 'true' : undefined
                }
                data-bad-debt-writeoff-enabled-toggle={
                  def.id === 'bad_debt_writeoff' ? 'true' : undefined
                }
                data-restaurant-allow-oversell-toggle={
                  def.id === 'restaurant_allow_oversell' ? 'true' : undefined
                }
                onChange={(e) => {
                  if (planned || !def.settingsKey) return;
                  const patch = buildCapabilityTogglePatch(
                    def.id,
                    e.target.checked,
                    snapshotFlagsFromSettings(settings),
                  );
                  if (!patch) return;
                  onSave(patch);
                }}
                className="mt-0.5 h-4 w-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 disabled:opacity-50"
              />
              <div className="ml-2">
                <label
                  htmlFor={inputId}
                  className={`block text-sm font-medium ${
                    disabled && !isSaving ? 'text-gray-400' : 'text-gray-900'
                  }`}
                >
                  {def.label}
                  {planned ? (
                    <span className="ml-2 text-xs font-normal text-amber-700">
                      (planned — not active yet)
                    </span>
                  ) : null}
                </label>
                <p className="mt-0.5 text-xs text-gray-600">{def.description}</p>
                {!depsOk && def.requires.length > 0 && !planned ? (
                  <p className="mt-1 text-xs text-amber-700">
                    Requires: {def.requires.join(', ')}
                  </p>
                ) : null}
                {def.requires.includes('multistore') && !multistoreOn ? (
                  <p className="mt-1 text-xs text-amber-700">
                    Turn on Multistore in Warehouse settings first.
                  </p>
                ) : null}
                {def.id === 'multi_price' && checked ? (
                  <div className="mt-3">
                    <label
                      htmlFor="multiPriceMissingPolicy"
                      className="block text-xs font-medium text-gray-700"
                    >
                      Missing alternative-list price
                    </label>
                    <select
                      id="multiPriceMissingPolicy"
                      value={settings.multiPriceMissingPolicy === 'STRICT' ? 'STRICT' : 'FALLBACK_RETAIL'}
                      disabled={isSaving}
                      onChange={(e) => {
                        onSave({
                          multiPriceMissingPolicy:
                            e.target.value === 'STRICT' ? 'STRICT' : 'FALLBACK_RETAIL',
                        });
                      }}
                      className="mt-1 w-full max-w-md px-2 py-1.5 text-sm border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="FALLBACK_RETAIL">Fall back to Retail and warn</option>
                      <option value="STRICT">Block the sale until a list price exists</option>
                    </select>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
