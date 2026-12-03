/**
 * Settings → Warehouse — history profile (visibility mask on one ledger).
 */

import {
  HISTORY_FAMILY_CATALOG,
  HISTORY_PROFILE_IDS,
  HISTORY_PROFILE_LABELS,
  HISTORY_PROFILE_PRESETS,
  resolveHistoryProfile,
  type HistoryFamilyId,
  type HistoryProfileId,
} from '@shared/inventory';

type Props = {
  historyProfile: HistoryProfileId;
  historyFamilies: HistoryFamilyId[] | null;
  onSave: (updates: {
    historyProfile?: HistoryProfileId;
    historyFamilies?: HistoryFamilyId[] | null;
  }) => void;
  isSaving: boolean;
};

export default function HistoryProfileSettingsPanel({
  historyProfile,
  historyFamilies,
  onSave,
  isSaving,
}: Props) {
  const resolved = resolveHistoryProfile(historyProfile, historyFamilies);
  const customOn = historyProfile === 'CUSTOM';

  return (
    <div
      className="border-t border-gray-200 pt-6"
      data-settings-history-profile="true"
    >
      <h3 className="text-lg font-semibold text-gray-900 mb-1">History &amp; visibility</h3>
      <p className="text-sm text-gray-500 mb-4">
        Choose which movement families appear in Movement History and Product History.
        One stock ledger — this only changes filters and default labels, never deletes
        history.
      </p>

      <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="history-profile">
        Business profile
      </label>
      <select
        id="history-profile"
        data-history-profile-select="true"
        className="w-full max-w-md px-3 py-2 border border-gray-300 rounded-lg text-sm"
        value={historyProfile}
        disabled={isSaving}
        onChange={(e) => {
          const next = e.target.value as HistoryProfileId;
          onSave({
            historyProfile: next,
            historyFamilies: next === 'CUSTOM' ? [...HISTORY_PROFILE_PRESETS.CUSTOM] : null,
          });
        }}
      >
        {HISTORY_PROFILE_IDS.map((id) => (
          <option key={id} value={id}>
            {HISTORY_PROFILE_LABELS[id]}
          </option>
        ))}
      </select>

      <p className="mt-2 text-xs text-gray-500" data-history-profile-resolved="true">
        Active families:{' '}
        <span className="font-medium text-gray-800">
          {resolved.families.map((f) => HISTORY_FAMILY_CATALOG.find((c) => c.id === f)?.label ?? f).join(', ')}
        </span>
        {!resolved.salesVisible ? (
          <span className="ml-1 text-amber-700">(Sale hidden)</span>
        ) : null}
      </p>

      {customOn ? (
        <div className="mt-4 space-y-2" data-history-families-custom="true">
          <p className="text-sm font-medium text-gray-800">Custom families</p>
          {HISTORY_FAMILY_CATALOG.map((fam) => {
            const checked = resolved.families.includes(fam.id);
            return (
              <label key={fam.id} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 text-blue-600 border-gray-300 rounded"
                  checked={checked}
                  disabled={isSaving}
                  data-history-family={fam.id}
                  onChange={(e) => {
                    const next = new Set(resolved.families);
                    if (e.target.checked) next.add(fam.id);
                    else next.delete(fam.id);
                    const list = HISTORY_FAMILY_CATALOG.map((f) => f.id).filter((id) =>
                      next.has(id),
                    );
                    onSave({
                      historyProfile: 'CUSTOM',
                      historyFamilies: list.length ? list : ['purchases'],
                    });
                  }}
                />
                <span>
                  <span className="font-medium text-gray-900">{fam.label}</span>
                  <span className="block text-xs text-gray-500">{fam.description}</span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <ul className="mt-3 text-xs text-gray-500 list-disc pl-5 space-y-0.5">
          {HISTORY_FAMILY_CATALOG.map((fam) => (
            <li key={fam.id}>
              {fam.label}:{' '}
              <span className={resolved.families.includes(fam.id) ? 'text-green-700' : 'text-gray-400'}>
                {resolved.families.includes(fam.id) ? 'ON' : 'off'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
