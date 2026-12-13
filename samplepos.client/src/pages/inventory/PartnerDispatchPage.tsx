/**
 * Partner transfers (sender) — dispatch goods to a trusted trading partner company.
 * Route: /inventory/partner-transfers
 *
 * Draft → Dispatch (FEFO lot consumption, TRANSFER_OUT movements, DR 1350 / CR 1300) → Export signed `.sptx`
 * → partner imports → partner sends back a signed acknowledgement → import it here.
 */
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { AdaptivePage } from '../../components/adaptive';
import { EnterpriseProductSearch, type ProcurementProduct, type WarehouseSearchProduct } from '../../components/inventory/shared/EnterpriseProductSearch';
import { useCanAccess } from '../../authorization/useAuthorization';
import { useMultistoreEnabled } from '../../hooks/useMultistore';
import { useStoreLocations } from '../../hooks/useWarehouse';
import { getErrorMessage } from '../../utils/api';
import { downloadFile } from '../../utils/download';
import {
  readSptxFile,
  useCancelPartnerDispatch,
  useCreatePartnerDispatch,
  useExportPartnerDispatch,
  useImportAcknowledgement,
  usePartnerDispatch,
  usePartnerDispatches,
  usePostPartnerDispatch,
  useTradingPartners,
  useUpdatePartnerDispatch,
} from '../../hooks/useCrossTenantTransfer';
import type { CreateDispatchInput, DispatchDocument, DispatchStatus } from '@shared/cross-tenant-transfer/types';
import {
  PARTNER_TRANSFER_MOVEMENTS_REPORT_ROUTE,
  TRADING_PARTNERS_SETTINGS_ROUTE,
} from '@shared/cross-tenant-transfer/routes';
import { TRANSFER_PERMISSION_KEYS } from '@shared/types/transferWorkflow';

const STATUS_TONE: Record<DispatchStatus, string> = {
  DRAFT: 'bg-slate-100 text-slate-800',
  DISPATCH_AUTHORIZED: 'bg-sky-100 text-sky-900',
  EXPORTED: 'bg-violet-100 text-violet-900',
  ACKNOWLEDGED: 'bg-emerald-600 text-white',
  CANCELLED: 'bg-gray-200 text-gray-700',
};

interface DraftLine {
  productId: string;
  name: string;
  sku: string | null;
  quantity: string;
  /** Free (unreserved, unexpired) stock at the selected source store; NaN when not known for that store. */
  onHand: number;
}

/** FEFO cost exists only once stock has actually left (dispatch posted). Drafts and cancelled drafts have none. */
function hasFefoCost(status: DispatchStatus): boolean {
  return status !== 'DRAFT' && status !== 'CANCELLED';
}

function money(n: number): string {
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function DispatchForm({ initial, onSaved, onCancel }: { initial?: DispatchDocument | null; onSaved: (doc: DispatchDocument) => void; onCancel: () => void }) {
  const { data: partners = [] } = useTradingPartners();
  const outboundPartners = useMemo(() => partners.filter((p) => p.trustStatus === 'ACTIVE' && p.allowOutbound), [partners]);
  const { isMultistoreEnabled } = useMultistoreEnabled();
  const { data: stores = [] } = useStoreLocations(isMultistoreEnabled);
  const sourceStores = useMemo(() => stores.filter((s) => s.isActive && (s.storeType === 'MAIN' || s.storeType === 'SELLING')), [stores]);
  const [partnerId, setPartnerId] = useState(initial?.partnerId ?? '');
  const [sourceStoreId, setSourceStoreId] = useState(initial?.sourceStoreId ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [lines, setLines] = useState<DraftLine[]>(
    (initial?.lines ?? []).map((l) => ({ productId: l.productId, name: l.productName, sku: l.sku, quantity: String(l.enteredQty), onHand: Number.NaN })),
  );
  const create = useCreatePartnerDispatch();
  const update = useUpdatePartnerDispatch();
  const busy = create.isPending || update.isPending;

  const selectedStore = useMemo(() => sourceStores.find((s) => s.id === sourceStoreId) ?? null, [sourceStores, sourceStoreId]);
  const [storeChangedWithLines, setStoreChangedWithLines] = useState(false);

  const pushLine = (line: DraftLine) => setLines((prev) => (prev.some((l) => l.productId === line.productId) ? prev : [...prev, line]));
  // Single-store tenant: the catalogue-wide figure is the store figure.
  const addProduct = (p: ProcurementProduct) => pushLine({ productId: p.id, name: p.name, sku: p.sku, quantity: '1', onHand: Number(p.quantityOnHand ?? 0) });
  // Multistore: only products with free stock at the chosen source store are offered; on-hand is that store's free quantity.
  const addStoreProduct = (p: WarehouseSearchProduct) => pushLine({ productId: p.productId, name: p.productName, sku: p.sku, quantity: '1', onHand: Number(p.freeQuantity ?? p.availableQuantity ?? 0) });

  const changeSourceStore = (next: string) => {
    setSourceStoreId(next);
    if (lines.length > 0 && next !== sourceStoreId) {
      // Availability was read at another store; keep the lines but stop showing figures that no longer apply.
      setLines((prev) => prev.map((l) => ({ ...l, onHand: Number.NaN })));
      setStoreChangedWithLines(true);
    }
  };

  const submit = async () => {
    const input: CreateDispatchInput = {
      partnerId,
      sourceStoreId: isMultistoreEnabled ? sourceStoreId || null : null,
      notes: notes.trim() || null,
      lines: lines.map((l) => ({ productId: l.productId, quantity: Number(l.quantity) })),
    };
    try {
      const doc = initial ? await update.mutateAsync({ id: initial.id, input }) : await create.mutateAsync(input);
      toast.success(`${doc.dispatchNumber} saved as draft`);
      onSaved(doc);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const valid = partnerId && lines.length > 0 && lines.every((l) => Number(l.quantity) > 0) && (!isMultistoreEnabled || sourceStoreId);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="dispatch-form">
      <h2 className="text-sm font-semibold text-slate-900">{initial ? `Edit ${initial.dispatchNumber}` : 'New partner dispatch'}</h2>
      {outboundPartners.length === 0 && (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          No active trading partner allows outbound transfers. <Link to={TRADING_PARTNERS_SETTINGS_ROUTE} className="underline">Register a partner</Link> first.
        </p>
      )}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="text-xs text-slate-700">Trading partner
          <select value={partnerId} onChange={(e) => setPartnerId(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" data-testid="dispatch-partner">
            <option value="">Select…</option>
            {outboundPartners.map((p) => <option key={p.id} value={p.id}>{p.partnerName} ({p.partnerReference})</option>)}
          </select>
        </label>
        {isMultistoreEnabled && (
          <label className="text-xs text-slate-700">Source store
            <select value={sourceStoreId} onChange={(e) => changeSourceStore(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" data-testid="dispatch-source-store">
              <option value="">Select…</option>
              {sourceStores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <label className="text-xs text-slate-700 sm:col-span-1">Notes
          <input value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" placeholder="Reference, vehicle, driver…" data-testid="dispatch-notes" />
        </label>
      </div>

      <div className="mt-4">
        <p className="text-xs font-medium text-slate-700">Add products</p>
        {isMultistoreEnabled ? (
          <>
            <EnterpriseProductSearch
              mode="warehouse"
              storeLocationId={sourceStoreId}
              storeLabel={selectedStore?.name}
              onProductSelect={addStoreProduct}
              disabled={!sourceStoreId}
              placeholder={sourceStoreId ? `Search stock at ${selectedStore?.name ?? 'source store'} by name, SKU, barcode or lot…` : 'Select a source store first'}
            />
            <p className="mt-1 text-[11px] text-slate-500" data-testid="dispatch-search-scope">
              {sourceStoreId
                ? `Results and “Free at store” are limited to ${selectedStore?.name ?? 'the source store'} — the stock FEFO will dispatch from.`
                : 'Choose the source store above; the product search only offers stock held at that store.'}
            </p>
          </>
        ) : (
          <EnterpriseProductSearch mode="procurement" onProductSelect={addProduct} placeholder="Search by name, SKU or barcode…" />
        )}
        {storeChangedWithLines && (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" data-testid="dispatch-store-changed">
            Source store changed. Availability shown for the lines below was read at a different store, so it is hidden; stock is re-checked at dispatch.
          </p>
        )}
      </div>

      {lines.length > 0 && (
        <table className="mt-3 min-w-full text-sm" data-testid="dispatch-lines">
          <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500"><tr><th className="py-1 pr-2">Product</th><th className="py-1 pr-2 text-right">{isMultistoreEnabled ? 'Free at store' : 'On hand'}</th><th className="py-1 pr-2 text-right">Quantity</th><th className="py-1" /></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, idx) => {
              const qty = Number(l.quantity);
              const exceeds = !Number.isNaN(l.onHand) && qty > l.onHand;
              return (
              <tr key={l.productId}>
                <td className="py-1.5 pr-2"><div className="font-medium text-slate-900">{l.name}</div><div className="text-xs text-slate-500">{l.sku}</div></td>
                <td className="py-1.5 pr-2 text-right font-mono text-slate-600" data-testid={`dispatch-free-${idx}`}>{Number.isNaN(l.onHand) ? '—' : l.onHand}</td>
                <td className="py-1.5 pr-2 text-right">
                  <input type="number" min={0} step="any" value={l.quantity} onChange={(e) => setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} className={`w-24 rounded border px-2 py-1 text-right font-mono ${exceeds ? 'border-amber-400 bg-amber-50' : 'border-slate-300'}`} data-testid={`dispatch-qty-${idx}`} />
                  {exceeds && <div className="mt-0.5 text-[11px] text-amber-700" data-testid={`dispatch-qty-exceeds-${idx}`}>exceeds free stock</div>}
                </td>
                <td className="py-1.5 text-right"><button type="button" onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))} className="text-xs text-rose-700 hover:underline">Remove</button></td>
              </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Cancel</button>
        <button type="button" onClick={() => void submit()} disabled={!valid || busy} className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" data-testid="dispatch-save">
          {busy ? 'Saving…' : 'Save draft'}
        </button>
      </div>
    </div>
  );
}

function DispatchDetail({ id, onEdit, onClose }: { id: string; onEdit: (doc: DispatchDocument) => void; onClose: () => void }) {
  const { data: doc, isLoading } = usePartnerDispatch(id);
  const post = usePostPartnerDispatch();
  const exportPkg = useExportPartnerDispatch();
  const cancel = useCancelPartnerDispatch();
  const canDispatch = useCanAccess([], [TRANSFER_PERMISSION_KEYS.DISPATCH, TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE]);
  if (isLoading || !doc) return <p className="p-4 text-sm text-slate-500">Loading…</p>;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); } catch (err) { toast.error(getErrorMessage(err)); }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="dispatch-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <button type="button" onClick={onClose} className="text-xs text-violet-700 hover:underline">← All dispatches</button>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">{doc.dispatchNumber} <span className="font-normal text-slate-500">to {doc.partnerName}</span></h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[doc.status]}`} data-testid="dispatch-status">{doc.status.replaceAll('_', ' ')}</span>
            <span>{doc.dispatchDate}</span>
            {doc.sourceStoreName && <span>· from {doc.sourceStoreName}</span>}
            {doc.dispatchedAt && <span>· dispatched {new Date(doc.dispatchedAt).toLocaleString()} by {doc.dispatchedByName ?? '—'}</span>}
            {doc.exportCount > 0 && <span>· exported ×{doc.exportCount}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {doc.status === 'DRAFT' && canDispatch && (
            <>
              <button type="button" onClick={() => onEdit(doc)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50" data-testid="dispatch-edit">Edit</button>
              <button
                type="button"
                onClick={() => {
                  if (!window.confirm(`Dispatch ${doc.dispatchNumber}? Stock leaves your inventory now (FEFO lots) and the manifest is signed. This cannot be undone without a partner return.`)) return;
                  void run(() => post.mutateAsync(doc.id), 'Dispatched and signed');
                }}
                disabled={post.isPending}
                className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                data-testid="dispatch-post"
              >
                {post.isPending ? 'Dispatching…' : 'Dispatch & sign'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const reason = window.prompt('Cancel draft — reason:');
                  if (!reason?.trim()) return;
                  void run(() => cancel.mutateAsync({ id: doc.id, reason: reason.trim() }), 'Draft cancelled');
                }}
                className="rounded-lg border border-rose-300 px-3 py-1.5 text-sm text-rose-800 hover:bg-rose-50"
              >
                Cancel draft
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              void downloadFile(`/documents/PARTNER_DISPATCH/${doc.id}`, `${doc.dispatchNumber}.pdf`).catch((err: Error) => {
                toast.error(err.message || 'PDF export failed');
              });
            }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
            data-testid="dispatch-pdf"
          >
            PDF item list
          </button>
          {(doc.status === 'DISPATCH_AUTHORIZED' || doc.status === 'EXPORTED' || doc.status === 'ACKNOWLEDGED') && canDispatch && (
            <button type="button" onClick={() => void run(() => exportPkg.mutateAsync(doc.id), `${doc.dispatchNumber}.sptx downloaded`)} disabled={exportPkg.isPending} className="rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-700 disabled:opacity-50" data-testid="dispatch-export">
              {exportPkg.isPending ? 'Preparing…' : 'Export .sptx'}
            </button>
          )}
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div><dt className="text-slate-500">Lines</dt><dd className="font-semibold">{doc.lines.length}</dd></div>
        <div>
          <dt className="text-slate-500">Total cost (FEFO)</dt>
          <dd className="font-mono font-semibold" data-testid="dispatch-total-cost">
            {hasFefoCost(doc.status) ? money(doc.totalCost) : <span className="font-sans font-normal text-slate-500">{doc.status === 'DRAFT' ? '— set at dispatch' : '—'}</span>}
          </dd>
        </div>
        <div><dt className="text-slate-500">Journal</dt><dd className="font-mono">{doc.journalEntryId ? `${doc.journalEntryId.slice(0, 8)}… (DR 1350 / CR 1300)` : '—'}</dd></div>
        <div><dt className="text-slate-500">Manifest SHA-256</dt><dd className="font-mono">{doc.manifestSha256 ? `${doc.manifestSha256.slice(0, 16)}…` : '—'}</dd></div>
      </dl>

      {doc.acknowledgement && (
        <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-testid="dispatch-ack">
          Partner acknowledged: <strong>{doc.acknowledgement.receiverStatus.replaceAll('_', ' ')}</strong> · accepted {doc.acknowledgement.acceptedQtyTotal} of {doc.acknowledgement.dispatchedQtyTotal} · {doc.acknowledgement.discrepancyCount} discrepancy(ies)
          {doc.acknowledgement.receiverReference && <> · their ref {doc.acknowledgement.receiverReference}</>}
        </div>
      )}

      <table className="mt-3 min-w-full text-sm">
        <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500"><tr><th className="py-1 pr-2">#</th><th className="py-1 pr-2">Product</th><th className="py-1 pr-2 text-right">Qty</th><th className="py-1 pr-2">Lot / expiry</th><th className="py-1 pr-2 text-right">Unit cost</th><th className="py-1 text-right">Line cost</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {doc.lines.map((l) => (
            <tr key={l.id}>
              <td className="py-1.5 pr-2 text-slate-500">{l.lineNumber}</td>
              <td className="py-1.5 pr-2"><div className="font-medium">{l.productName}</div><div className="text-xs text-slate-500">{l.sku}{l.barcode ? ` · ${l.barcode}` : ''}</div></td>
              <td className="py-1.5 pr-2 text-right font-mono">{l.quantityBase} {l.baseUomName}</td>
              <td className="py-1.5 pr-2 text-xs text-slate-600">{l.lotNumber ?? (doc.status === 'DRAFT' ? 'FEFO at dispatch' : '—')}{l.expiryDate ? ` · ${l.expiryDate}` : ''}</td>
              <td className="py-1.5 pr-2 text-right font-mono">{hasFefoCost(doc.status) ? money(l.unitCost) : '—'}</td>
              <td className="py-1.5 text-right font-mono">{hasFefoCost(doc.status) ? money(l.lineCost) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {doc.notes && <p className="mt-2 text-xs text-slate-600">Notes: {doc.notes}</p>}
    </div>
  );
}

export default function PartnerDispatchPage() {
  const canDispatch = useCanAccess([], [TRANSFER_PERMISSION_KEYS.DISPATCH, TRANSFER_PERMISSION_KEYS.LEGACY_APPROVE]);
  const { data: dispatches = [], isLoading } = usePartnerDispatches();
  const [mode, setMode] = useState<{ kind: 'list' } | { kind: 'new' } | { kind: 'edit'; doc: DispatchDocument } | { kind: 'detail'; id: string }>({ kind: 'list' });
  const ackRef = useRef<HTMLInputElement | null>(null);
  const importAck = useImportAcknowledgement();

  const onAckFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const pkg = await readSptxFile(file);
      const doc = await importAck.mutateAsync(pkg);
      toast.success(`${doc.dispatchNumber} acknowledged by ${doc.partnerName}`);
      setMode({ kind: 'detail', id: doc.id });
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      if (ackRef.current) ackRef.current.value = '';
    }
  };

  return (
    <AdaptivePage
      className="px-3 py-3 sm:px-6 sm:py-4"
      title="Partner transfers"
      description="Dispatch goods to another company running SMART-ERP-POS. Exports a digitally signed .sptx package the partner imports into their goods receipts."
      primaryActions={
        mode.kind === 'list' ? (
          <div className="flex flex-wrap gap-2">
            <Link
              to={PARTNER_TRANSFER_MOVEMENTS_REPORT_ROUTE}
              className="inline-flex items-center rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
              data-testid="dispatch-movements-report"
            >
              Movements report
            </Link>
            {canDispatch && (
              <>
                <label
                  className="inline-flex cursor-pointer items-center rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900 hover:bg-emerald-100"
                  title="Import the partner's *-ack.sptx file (not the transfer package you exported)"
                >
                  <input ref={ackRef} type="file" accept=".sptx,application/json" className="sr-only" onChange={(e) => void onAckFile(e.target.files?.[0])} data-testid="dispatch-ack-input" />
                  {importAck.isPending ? 'Importing…' : 'Import acknowledgement (-ack.sptx)'}
                </label>
                <button type="button" onClick={() => setMode({ kind: 'new' })} className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-700" data-testid="dispatch-new">
                  + New dispatch
                </button>
              </>
            )}
          </div>
        ) : undefined
      }
    >
      {mode.kind === 'new' && <DispatchForm onSaved={(doc) => setMode({ kind: 'detail', id: doc.id })} onCancel={() => setMode({ kind: 'list' })} />}
      {mode.kind === 'edit' && <DispatchForm initial={mode.doc} onSaved={(doc) => setMode({ kind: 'detail', id: doc.id })} onCancel={() => setMode({ kind: 'detail', id: mode.doc.id })} />}
      {mode.kind === 'detail' && <DispatchDetail id={mode.id} onEdit={(doc) => setMode({ kind: 'edit', doc })} onClose={() => setMode({ kind: 'list' })} />}
      {mode.kind === 'list' && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
          {isLoading ? (
            <p className="p-4 text-sm text-slate-500">Loading…</p>
          ) : dispatches.length === 0 ? (
            <p className="p-6 text-center text-sm text-slate-500" data-testid="dispatch-empty">No partner dispatches yet.</p>
          ) : (
            <table className="min-w-full text-sm" data-testid="dispatch-list">
              <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-2">Dispatch</th><th className="px-4 py-2">Partner</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Date</th><th className="px-4 py-2 text-right">Lines</th><th className="px-4 py-2 text-right">Cost</th><th className="px-4 py-2">Acknowledged</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dispatches.map((d) => (
                  <tr key={d.id} className="cursor-pointer hover:bg-violet-50/40" onClick={() => setMode({ kind: 'detail', id: d.id })} data-testid="dispatch-row">
                    <td className="px-4 py-2 font-medium text-violet-900">{d.dispatchNumber}</td>
                    <td className="px-4 py-2">{d.partnerName}</td>
                    <td className="px-4 py-2"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[d.status]}`}>{d.status.replaceAll('_', ' ')}</span></td>
                    <td className="px-4 py-2 text-slate-600">{d.dispatchDate}</td>
                    <td className="px-4 py-2 text-right font-mono">{d.lineCount}</td>
                    <td className="px-4 py-2 text-right font-mono">{hasFefoCost(d.status) ? money(d.totalCost) : '—'}</td>
                    <td className="px-4 py-2 text-xs text-slate-600">{d.acknowledgement ? `${d.acknowledgement.receiverStatus.replaceAll('_', ' ')} · ${d.acknowledgement.acceptedQtyTotal}/${d.acknowledgement.dispatchedQtyTotal}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </AdaptivePage>
  );
}
