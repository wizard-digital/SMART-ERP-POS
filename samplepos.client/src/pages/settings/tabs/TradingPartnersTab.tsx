/**
 * Settings → Trading partners: this tenant's signing identity, trusted partner keys (register / rotate / revoke),
 * and the product-creation policy for inbound partner transfers.
 */
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useHasPermission } from '../../../authorization/useAuthorization';
import { getErrorMessage } from '../../../utils/api';
import {
  useDeactivateProductMapping,
  usePartnerIdentity,
  usePartnerProductMappings,
  useProductCreatePolicy,
  useRegisterTradingPartner,
  useRevokeTradingPartner,
  useRotateSigningKey,
  useRotateTradingPartnerKey,
  useSetProductCreatePolicy,
  useSigningKeys,
  useTradingPartners,
  useUpdateTradingPartner,
  type RegisterTradingPartnerForm,
} from '../../../hooks/useCrossTenantTransfer';
import type { ProductCreatePolicy, TenantIdentityCard, TradingPartner } from '@shared/cross-tenant-transfer/types';

const POLICY_HELP: Record<ProductCreatePolicy, string> = {
  MANAGER_APPROVAL: 'Creating a local product from a partner line requires inventory.transfer.approve (default).',
  TRUSTED_SENDER_AUTO_CREATE: 'Users with inventory.create may create products for partners flagged "auto-create products"; others still need approval.',
};

function isIdentityCard(v: unknown): v is TenantIdentityCard {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.tenantId === 'string' && typeof o.publicKey === 'string' && typeof o.keyFingerprint === 'string';
}

function IdentityCardPanel({ canManage }: { canManage: boolean }) {
  const { data: card, isLoading, isError, error, refetch, isFetching } = usePartnerIdentity();
  const { data: keys = [] } = useSigningKeys(canManage);
  const rotate = useRotateSigningKey();
  const json = useMemo(() => (card ? JSON.stringify(card, null, 2) : ''), [card]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(json);
      toast.success('Identity card copied — send it to your trading partner');
    } catch {
      toast.error('Clipboard unavailable; use Download instead');
    }
  };
  const download = () => {
    if (!card) return;
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${card.tenantSlug}.identity.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="rounded-lg bg-white p-6 shadow-sm" data-testid="partners-identity">
      <h2 className="text-lg font-semibold text-gray-900">Your signing identity</h2>
      <p className="mt-1 text-sm text-gray-600">
        Every exported transfer is signed with this business's key. Share your identity card with partners so they can trust your packages. The private key never leaves the server.
      </p>
      {isLoading ? (
        <p className="mt-3 text-sm text-gray-500" aria-busy="true">Loading signing identity…</p>
      ) : isError || !card ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950" data-testid="identity-load-error">
          <p>Signing identity could not be loaded{error ? `: ${getErrorMessage(error)}` : '.'}</p>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-amber-50 disabled:opacity-50"
            data-testid="identity-retry"
          >
            {isFetching ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <dl className="space-y-1 text-sm">
            <div className="flex gap-2"><dt className="w-28 text-gray-500">Business</dt><dd className="font-medium">{card.tenantName}</dd></div>
            <div className="flex gap-2"><dt className="w-28 text-gray-500">Reference</dt><dd>{card.tenantSlug}</dd></div>
            <div className="flex gap-2"><dt className="w-28 text-gray-500">Key version</dt><dd>v{card.keyVersion}</dd></div>
            <div className="flex gap-2"><dt className="w-28 text-gray-500">Fingerprint</dt><dd className="font-mono text-xs break-all" data-testid="identity-fingerprint">{card.keyFingerprint}</dd></div>
          </dl>
          <div className="flex flex-col gap-2">
            {/* Identity card bytes stay off-screen; Copy/Download still share the full card. */}
            <textarea readOnly value={json} rows={1} className="sr-only" aria-hidden tabIndex={-1} data-testid="identity-json" />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void copy()} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700" data-testid="identity-copy">Copy identity card</button>
              <button type="button" onClick={download} className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50">Download</button>
              {canManage && (
                <button
                  type="button"
                  onClick={() => {
                    const reason = window.prompt('Rotate signing key — reason (partners must register the new key; already-exported packages stay valid for partners that still trust the old key):');
                    if (!reason?.trim()) return;
                    rotate.mutate(reason.trim(), {
                      onSuccess: (k) => toast.success(`New signing key v${k.version} active`),
                      onError: (err) => toast.error(getErrorMessage(err)),
                    });
                  }}
                  className="rounded-lg border border-amber-300 px-3 py-1.5 text-sm text-amber-900 hover:bg-amber-50"
                  data-testid="identity-rotate"
                >
                  Rotate key
                </button>
              )}
            </div>
            {keys.length > 1 && (
              <p className="text-xs text-gray-500">Key history: {keys.map((k) => `v${k.version} ${k.status}`).join(' · ')}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function RegisterPartnerForm({ onDone }: { onDone: () => void }) {
  const [pasted, setPasted] = useState('');
  const [form, setForm] = useState<RegisterTradingPartnerForm>({
    partnerTenantId: '', partnerName: '', partnerReference: '', publicKey: '', keyAlgorithm: 'Ed25519', keyVersion: 1, allowInbound: true, allowOutbound: true, autoCreateProducts: false,
  });
  const register = useRegisterTradingPartner();

  const applyPaste = (text: string) => {
    setPasted(text);
    try {
      const parsed: unknown = JSON.parse(text);
      if (isIdentityCard(parsed)) {
        setForm((f) => ({
          ...f,
          partnerTenantId: parsed.tenantId,
          partnerName: parsed.tenantName,
          partnerReference: parsed.tenantSlug,
          publicKey: parsed.publicKey,
          keyVersion: parsed.keyVersion ?? 1,
        }));
      }
    } catch {
      /* partial paste — ignore until valid JSON */
    }
  };

  const submit = () => {
    register.mutate(form, {
      onSuccess: (p) => { toast.success(`${p.partnerName} registered as a trusted partner`); onDone(); },
      onError: (err) => toast.error(getErrorMessage(err)),
    });
  };
  const valid = form.partnerTenantId && form.partnerName && form.partnerReference && form.publicKey;

  return (
    <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50/40 p-4" data-testid="partner-register-form">
      <h3 className="text-sm font-semibold text-gray-900">Register a trusted partner</h3>
      <label className="mt-2 block text-xs text-gray-700">Paste the identity card your partner shared — fields fill automatically
        <textarea
          value={pasted}
          onChange={(e) => applyPaste(e.target.value)}
          rows={3}
          className="mt-1 w-full rounded border border-gray-300 p-2 text-sm"
          placeholder="Paste identity card here"
          data-testid="partner-paste"
        />
      </label>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-xs text-gray-700">Partner tenant ID
          <input value={form.partnerTenantId} onChange={(e) => setForm({ ...form, partnerTenantId: e.target.value })} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-mono text-xs" data-testid="partner-tenant-id" />
        </label>
        <label className="text-xs text-gray-700">Partner name
          <input value={form.partnerName} onChange={(e) => setForm({ ...form, partnerName: e.target.value })} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" data-testid="partner-name" />
        </label>
        <label className="text-xs text-gray-700">Reference
          <input value={form.partnerReference} onChange={(e) => setForm({ ...form, partnerReference: e.target.value })} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs text-gray-700">Key version
          <input type="number" min={1} value={form.keyVersion} onChange={(e) => setForm({ ...form, keyVersion: Number(e.target.value) || 1 })} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs text-gray-700 sm:col-span-2">Public key
          <input value={form.publicKey} onChange={(e) => setForm({ ...form, publicKey: e.target.value })} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-mono text-xs" data-testid="partner-public-key" />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-700">
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.allowInbound} onChange={(e) => setForm({ ...form, allowInbound: e.target.checked })} /> Accept transfers from this partner</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.allowOutbound} onChange={(e) => setForm({ ...form, allowOutbound: e.target.checked })} /> Allow dispatching to this partner</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={form.autoCreateProducts} onChange={(e) => setForm({ ...form, autoCreateProducts: e.target.checked })} /> Trusted for product auto-create</label>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onDone} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">Cancel</button>
        <button type="button" onClick={submit} disabled={!valid || register.isPending} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" data-testid="partner-register-submit">
          {register.isPending ? 'Registering…' : 'Register partner'}
        </button>
      </div>
    </div>
  );
}

function PartnerRow({ p, canManage }: { p: TradingPartner; canManage: boolean }) {
  const update = useUpdateTradingPartner();
  const revoke = useRevokeTradingPartner();
  const rotate = useRotateTradingPartnerKey();
  const [showMappings, setShowMappings] = useState(false);
  const { data: mappings = [] } = usePartnerProductMappings(showMappings ? p.id : null);
  const deactivate = useDeactivateProductMapping();
  const onErr = (err: unknown) => toast.error(getErrorMessage(err));
  const active = p.trustStatus === 'ACTIVE';

  return (
    <>
      <tr className={active ? '' : 'opacity-70'} data-testid="partner-row">
        <td className="px-3 py-2">
          <div className="font-medium text-gray-900">{p.partnerName}</div>
          <div className="text-xs text-gray-500">{p.partnerReference} · <span className="font-mono">{p.partnerTenantId.slice(0, 8)}…</span></div>
        </td>
        <td className="px-3 py-2">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${active ? 'bg-emerald-100 text-emerald-800' : p.trustStatus === 'REVOKED' ? 'bg-rose-100 text-rose-800' : 'bg-gray-100 text-gray-700'}`} data-testid="partner-status">{p.trustStatus}</span>
          {p.revocationReason && <div className="text-[11px] text-gray-500">{p.revocationReason}</div>}
        </td>
        <td className="px-3 py-2 font-mono text-[11px]">
          <div title={p.keyFingerprint}>{p.keyFingerprint.slice(0, 24)}…</div>
          <div className="text-gray-500">Key v{p.keyVersion}</div>
        </td>
        <td className="px-3 py-2 text-xs">
          <label className="flex items-center gap-1"><input type="checkbox" disabled={!canManage || !active} checked={p.allowInbound} onChange={(e) => update.mutate({ partnerId: p.id, allowInbound: e.target.checked }, { onError: onErr })} /> Inbound</label>
          <label className="flex items-center gap-1"><input type="checkbox" disabled={!canManage || !active} checked={p.allowOutbound} onChange={(e) => update.mutate({ partnerId: p.id, allowOutbound: e.target.checked }, { onError: onErr })} /> Outbound</label>
          <label className="flex items-center gap-1"><input type="checkbox" disabled={!canManage || !active} checked={p.autoCreateProducts} onChange={(e) => update.mutate({ partnerId: p.id, autoCreateProducts: e.target.checked }, { onError: onErr })} /> Auto-create products</label>
        </td>
        <td className="px-3 py-2 text-right text-xs">
          <div className="flex flex-wrap justify-end gap-1">
            <button type="button" onClick={() => setShowMappings((v) => !v)} className="rounded border border-gray-300 px-2 py-1 hover:bg-gray-50">{showMappings ? 'Hide' : 'Product mappings'}</button>
            {canManage && active && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const text = window.prompt("Paste the partner's new identity card:");
                    if (!text) return;
                    let card: unknown;
                    try { card = JSON.parse(text); } catch { toast.error('That identity card could not be read'); return; }
                    if (!isIdentityCard(card)) { toast.error('That is not a valid identity card'); return; }
                    const reason = window.prompt('Rotation reason:');
                    if (!reason?.trim()) return;
                    rotate.mutate({ partnerId: p.id, publicKey: card.publicKey, keyVersion: card.keyVersion, reason: reason.trim() }, { onSuccess: () => toast.success('Partner key rotated'), onError: onErr });
                  }}
                  className="rounded border border-amber-300 px-2 py-1 text-amber-900 hover:bg-amber-50"
                >
                  Rotate key
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const reason = window.prompt(`Revoke ${p.partnerName}'s key? Packages signed with it will be refused. Reason:`);
                    if (!reason?.trim()) return;
                    revoke.mutate({ partnerId: p.id, reason: reason.trim() }, { onSuccess: () => toast.success('Partner key revoked'), onError: onErr });
                  }}
                  className="rounded border border-rose-300 px-2 py-1 text-rose-800 hover:bg-rose-50"
                  data-testid="partner-revoke"
                >
                  Revoke
                </button>
              </>
            )}
          </div>
        </td>
      </tr>
      {showMappings && (
        <tr>
          <td colSpan={5} className="bg-gray-50 px-3 py-2">
            {mappings.length === 0 ? (
              <p className="text-xs text-gray-500">No product mappings remembered for this partner yet.</p>
            ) : (
              <table className="min-w-full text-xs">
                <thead className="text-left text-[11px] uppercase text-gray-500"><tr><th className="py-1 pr-2">Sender product</th><th className="py-1 pr-2">Local product</th><th className="py-1 pr-2">Source</th><th className="py-1 pr-2">Active</th><th /></tr></thead>
                <tbody className="divide-y divide-gray-200">
                  {mappings.map((m) => (
                    <tr key={m.id}>
                      <td className="py-1 pr-2">{m.senderProductName} <span className="text-gray-500">({m.senderSku})</span></td>
                      <td className="py-1 pr-2">{m.localProductName ?? '—'} <span className="text-gray-500">({m.localSku ?? '—'})</span></td>
                      <td className="py-1 pr-2">{m.mappingSource}</td>
                      <td className="py-1 pr-2">{m.isActive ? 'Yes' : 'No'}</td>
                      <td className="py-1 text-right">
                        {m.isActive && canManage && (
                          <button type="button" onClick={() => deactivate.mutate(m.id, { onSuccess: () => toast.success('Mapping deactivated'), onError: onErr })} className="text-rose-700 hover:underline">Deactivate</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export default function TradingPartnersTab() {
  const canManage = useHasPermission('system.trading_partners');
  const { data: partners = [], isLoading } = useTradingPartners();
  const { data: policy } = useProductCreatePolicy();
  const setPolicy = useSetProductCreatePolicy();
  const [showRegister, setShowRegister] = useState(false);

  return (
    <div className="space-y-6" data-testid="trading-partners-tab">
      <IdentityCardPanel canManage={canManage} />

      <section className="rounded-lg bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Trusted trading partners</h2>
            <p className="mt-1 text-sm text-gray-600">Only packages signed by an ACTIVE partner key are accepted. Revocation is immediate and permanent for that key.</p>
          </div>
          {canManage && (
            <button type="button" onClick={() => setShowRegister((v) => !v)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700" data-testid="partner-register-toggle">
              {showRegister ? 'Close' : '+ Register partner'}
            </button>
          )}
        </div>
        {showRegister && <RegisterPartnerForm onDone={() => setShowRegister(false)} />}
        <div className="mt-4 overflow-x-auto">
          {isLoading ? (
            <p className="text-sm text-gray-500">Loading…</p>
          ) : partners.length === 0 ? (
            <p className="text-sm text-gray-500" data-testid="partners-empty">No trading partners registered.</p>
          ) : (
            <table className="min-w-full text-sm" data-testid="partners-table">
              <thead className="bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-500">
                <tr><th className="px-3 py-2">Partner</th><th className="px-3 py-2">Trust</th><th className="px-3 py-2">Key</th><th className="px-3 py-2">Permissions</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {partners.map((p) => <PartnerRow key={p.id} p={p} canManage={canManage} />)}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <section className="rounded-lg bg-white p-6 shadow-sm" data-testid="partners-policy">
        <h2 className="text-lg font-semibold text-gray-900">Inbound product creation policy</h2>
        <p className="mt-1 text-sm text-gray-600">Who may create a local product when a partner line is missing from your catalogue.</p>
        <div className="mt-3 space-y-2">
          {(policy?.options ?? (['MANAGER_APPROVAL', 'TRUSTED_SENDER_AUTO_CREATE'] as ProductCreatePolicy[])).map((opt) => (
            <label key={opt} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="product-create-policy"
                value={opt}
                disabled={!canManage || setPolicy.isPending}
                checked={policy?.productCreatePolicy === opt}
                onChange={() => setPolicy.mutate(opt, { onSuccess: () => toast.success('Policy updated'), onError: (err) => toast.error(getErrorMessage(err)) })}
                data-testid={`policy-${opt}`}
              />
              <span><strong>{opt.replaceAll('_', ' ')}</strong><br /><span className="text-xs text-gray-600">{POLICY_HELP[opt]}</span></span>
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}
