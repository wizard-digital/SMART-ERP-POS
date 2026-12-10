/**
 * Platform Plans — create named plans; assign modules, reports, and settings.
 * Pattern: Stripe Products/Entitlements + Salesforce Editions.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  platformApi,
  type PlanFeatureMatrix,
  type PlatformPlanMeta,
} from '../../services/platformApi';
import {
  entitlementsForEditor,
  SETTING_NONE_SENTINEL,
  SYSTEM_BASE_TIERS,
} from '@shared/capabilities';
import { RefreshCw, AlertCircle, Save, Package, Plus, X } from 'lucide-react';

type Tab = 'modules' | 'reports' | 'settings';

const GROUP_LABEL: Record<string, string> = {
  commerce: 'Commerce',
  inventory: 'Inventory',
  finance: 'Finance',
  people: 'People',
  platform: 'Platform',
  sales: 'Sales',
  operations: 'Operations',
  tax: 'Tax',
  restaurant: 'Restaurant',
  treasury: 'Treasury',
};

const BASE_TIERS = SYSTEM_BASE_TIERS;

export default function PlansPage() {
  const [matrix, setMatrix] = useState<PlanFeatureMatrix | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string>('PROFESSIONAL');
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<Tab>('modules');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [okMsg, setOkMsg] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async (preferSlug?: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await platformApi.plans.get();
      if (!res.data.success || !res.data.data) {
        setError(res.data.error || 'Failed to load plans');
        return;
      }
      const data = res.data.data;
      setMatrix(data);
      const slugs = (data.planMeta || []).map((p) => p.slug);
      const nextSlug =
        (preferSlug && slugs.includes(preferSlug) && preferSlug) ||
        (slugs.includes(selectedSlug) ? selectedSlug : slugs[0]) ||
        'FREE';
      setSelectedSlug(nextSlug);
      const meta = data.planMeta?.find((p) => p.slug === nextSlug);
      setDraft(
        new Set(
          entitlementsForEditor(data.plans[nextSlug] || [], meta?.baseTier || nextSlug),
        ),
      );
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      setError(axiosErr.response?.data?.error || 'Failed to load plans');
    } finally {
      setLoading(false);
    }
  }, [selectedSlug]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount once
  }, []);

  const selectPlan = (slug: string) => {
    setSelectedSlug(slug);
    const meta = matrix?.planMeta?.find((p) => p.slug === slug);
    setDraft(
      new Set(entitlementsForEditor(matrix?.plans[slug] || [], meta?.baseTier || slug)),
    );
    setOkMsg('');
  };

  const savedSet = useMemo(() => {
    const meta = matrix?.planMeta?.find((p) => p.slug === selectedSlug);
    return new Set(
      entitlementsForEditor(matrix?.plans[selectedSlug] || [], meta?.baseTier || selectedSlug),
    );
  }, [matrix, selectedSlug]);

  const dirty = useMemo(() => {
    const a = [...savedSet].sort().join(',');
    const b = [...draft].sort().join(',');
    return a !== b;
  }, [savedSet, draft]);

  const selectedMeta: PlatformPlanMeta | undefined = matrix?.planMeta?.find(
    (p) => p.slug === selectedSlug,
  );

  const toggle = (id: string) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (id === 'pos') {
        next.add('pos');
        return next;
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      next.add('pos');
      if (id.startsWith('report.') && !next.has('reports') && !next.has('basic_reports')) {
        next.add('reports');
      }
      return next;
    });
    setOkMsg('');
  };

  const save = async () => {
    setSaving(true);
    setError('');
    setOkMsg('');
    try {
      const payload = [...draft];
      const hasAnySetting = payload.some((f) => f.startsWith('setting.'));
      // When the admin explicitly cleared every setting toggle on a non-restaurant plan,
      // send setting._none so normalizeEntitlementsForSave persists deny-all instead of
      // reverting to all tier-default settings on reload.
      if (!hasAnySetting && (matrix?.settingCatalog?.length ?? 0) > 0) {
        payload.push(SETTING_NONE_SENTINEL);
      }
      const res = await platformApi.plans.updateFeatures(selectedSlug, payload);
      if (!res.data.success) {
        setError(res.data.error || 'Save failed');
        return;
      }
      setOkMsg(`${selectedSlug} entitlements saved`);
      await load(selectedSlug);
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      setError(axiosErr.response?.data?.error || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const moduleGroups = useMemo(() => {
    const catalog = matrix?.catalog ?? [];
    const map = new Map<string, typeof catalog>();
    for (const f of catalog) {
      const list = map.get(f.group) || [];
      list.push(f);
      map.set(f.group, list);
    }
    return map;
  }, [matrix]);

  const reportGroups = useMemo(() => {
    const catalog = matrix?.reportCatalog ?? [];
    const map = new Map<string, typeof catalog>();
    for (const f of catalog) {
      const list = map.get(f.group) || [];
      list.push(f);
      map.set(f.group, list);
    }
    return map;
  }, [matrix]);

  const settingGroups = useMemo(() => {
    const catalog = matrix?.settingCatalog ?? [];
    const map = new Map<string, typeof catalog>();
    for (const f of catalog) {
      const list = map.get(f.group) || [];
      list.push(f);
      map.set(f.group, list);
    }
    return map;
  }, [matrix]);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Package className="w-5 h-5 text-indigo-600" />
            Plans &amp; entitlements
          </h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Create named plans, then choose modules, individual reports, and Settings engines
            each plan unlocks. Tenants only receive what you assign here (API + UI).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm rounded-lg bg-indigo-600 text-white hover:bg-indigo-700"
          >
            <Plus className="w-4 h-4" />
            New plan
          </button>
          <button
            type="button"
            onClick={() => void load(selectedSlug)}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {okMsg && (
        <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
          {okMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-4">
        {/* Plan list */}
        <aside className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-100 text-xs font-semibold uppercase text-slate-500">
            Plans
          </div>
          <ul className="max-h-[70vh] overflow-y-auto">
            {(matrix?.planMeta || []).map((p) => (
              <li key={p.slug}>
                <button
                  type="button"
                  onClick={() => selectPlan(p.slug)}
                  className={`w-full text-left px-3 py-2.5 text-sm border-b border-slate-50 ${
                    selectedSlug === p.slug
                      ? 'bg-indigo-50 text-indigo-900'
                      : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="font-medium">{p.name}</div>
                  <div className="text-[11px] text-slate-400 font-mono">
                    {p.slug}
                    {p.isSystem ? ' · system' : ' · custom'} · limits {p.baseTier}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        {/* Entitlement editor */}
        <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-100">
            <div>
              <div className="font-semibold text-slate-900">
                {selectedMeta?.name || selectedSlug}
              </div>
              <div className="text-xs text-slate-500">
                {selectedMeta?.description ||
                  'Select modules, reports, and settings for this plan'}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg border border-slate-200 overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setTab('modules')}
                  className={`px-3 py-1.5 ${tab === 'modules' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'}`}
                >
                  Modules
                </button>
                <button
                  type="button"
                  onClick={() => setTab('reports')}
                  className={`px-3 py-1.5 ${tab === 'reports' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'}`}
                >
                  Reports
                </button>
                <button
                  type="button"
                  onClick={() => setTab('settings')}
                  className={`px-3 py-1.5 ${tab === 'settings' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'}`}
                >
                  Settings
                </button>
              </div>
              <button
                type="button"
                disabled={!dirty || saving}
                onClick={() => void save()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg bg-indigo-600 text-white disabled:opacity-40 hover:bg-indigo-700"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>

          {loading && !matrix ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading…</div>
          ) : tab === 'modules' ? (
            <EntitlementTable
              groups={moduleGroups}
              groupLabel={GROUP_LABEL}
              draft={draft}
              onToggle={toggle}
              lockedId="pos"
            />
          ) : tab === 'reports' ? (
            <EntitlementTable
              groups={reportGroups}
              groupLabel={GROUP_LABEL}
              draft={draft}
              onToggle={toggle}
              idKey="id"
              subtitleKey="path"
            />
          ) : (
            <EntitlementTable
              groups={settingGroups}
              groupLabel={GROUP_LABEL}
              draft={draft}
              onToggle={toggle}
              idKey="id"
              subtitleKey="description"
            />
          )}
        </section>
      </div>

      {createOpen && (
        <CreatePlanModal
          onClose={() => setCreateOpen(false)}
          onCreated={(slug) => {
            setCreateOpen(false);
            void load(slug);
          }}
          existingSlugs={(matrix?.planMeta || []).map((p) => p.slug)}
        />
      )}
    </div>
  );
}

function EntitlementTable({
  groups,
  groupLabel,
  draft,
  onToggle,
  lockedId,
  idKey: _idKey = 'id',
  subtitleKey = 'description',
}: {
  groups: Map<string, Array<{ id: string; label: string; description?: string; path?: string | null }>>;
  groupLabel: Record<string, string>;
  draft: Set<string>;
  onToggle: (id: string) => void;
  lockedId?: string;
  idKey?: string;
  subtitleKey?: 'description' | 'path';
}) {
  return (
    <div className="overflow-x-auto max-h-[70vh]">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-50 sticky top-0">
          <tr>
            <th className="text-left px-4 py-2 font-semibold text-slate-700">Entitlement</th>
            <th className="px-4 py-2 text-center font-semibold text-slate-700 w-24">On</th>
          </tr>
        </thead>
        <tbody>
          {[...groups.entries()].map(([group, items]) => (
            <Fragment key={group}>
              <tr className="bg-slate-50/80">
                <td colSpan={2} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {groupLabel[group] || group}
                </td>
              </tr>
              {items.map((item) => {
                const id = item.id;
                const locked = lockedId === id;
                const sub =
                  subtitleKey === 'path' ? item.path : item.description;
                return (
                  <tr key={id} className="border-t border-slate-100 hover:bg-slate-50/40">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-800">{item.label}</div>
                      <div className="text-xs text-slate-400">{sub}</div>
                      <div className="text-[10px] font-mono text-slate-300">{id}</div>
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      <input
                        type="checkbox"
                        className="accent-indigo-600 w-4 h-4"
                        checked={draft.has(id)}
                        disabled={locked}
                        onChange={() => onToggle(id)}
                      />
                    </td>
                  </tr>
                );
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CreatePlanModal({
  onClose,
  onCreated,
  existingSlugs,
}: {
  onClose: () => void;
  onCreated: (slug: string) => void;
  existingSlugs: string[];
}) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [baseTier, setBaseTier] = useState<(typeof BASE_TIERS)[number]>('PROFESSIONAL');
  const [cloneFrom, setCloneFrom] = useState('PROFESSIONAL');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const syncSlug = (n: string) => {
    setName(n);
    setSlug(
      n
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/^[^A-Z]+/, '')
        .slice(0, 63),
    );
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const normalizedSlug = slug.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]*$/.test(normalizedSlug) || normalizedSlug.length < 2) {
      setError('Slug must start with a letter (A–Z, 0–9, underscore)');
      return;
    }
    if (existingSlugs.some((s) => s.toUpperCase() === normalizedSlug)) {
      setError('That slug already exists');
      return;
    }
    setSaving(true);
    try {
      const res = await platformApi.plans.create({
        name: name.trim(),
        slug: normalizedSlug,
        description,
        baseTier,
        cloneFrom,
      });
      if (!res.data.success || !res.data.data) {
        setError(res.data.error || 'Create failed');
        return;
      }
      onCreated(res.data.data.slug);
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { error?: string } } };
      setError(axiosErr.response?.data?.error || 'Create failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div
        className="bg-white w-full max-w-md rounded-xl shadow-xl p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-slate-900">Create plan</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>
        {error && <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg p-3">{error}</div>}
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Name</label>
            <input
              required
              value={name}
              onChange={(e) => syncSlug(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              placeholder="JRS Retail"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Slug</label>
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value.toUpperCase())}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
              placeholder="JRS_RETAIL"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Description</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Limits tier</label>
              <select
                value={baseTier}
                onChange={(e) => setBaseTier(e.target.value as (typeof BASE_TIERS)[number])}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                {BASE_TIERS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Clone entitlements</label>
              <select
                value={cloneFrom}
                onChange={(e) => setCloneFrom(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              >
                {existingSlugs.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-slate-300">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-sm rounded-lg bg-indigo-600 text-white disabled:opacity-50"
            >
              {saving ? 'Creating…' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
