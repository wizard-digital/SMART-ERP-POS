/**
 * Partner inbound — receiver side of the cross-tenant goods transfer.
 * Third tab of the Receiving workbench (`/inventory/goods-receipts/inbound[/:importId]`).
 *
 * Upload a signed `.sptx` → server validates (format, hash, signature, trust, destination, duplicate)
 * → import creates a DRAFT in the existing GRN workflow → resolve products → verify quantities
 * (sender dispatched qty is read-only) → approve discrepancies → finalize the GRN (existing engine).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AdaptivePage } from '../../components/adaptive';
import { EnterpriseProductSearch, type ProcurementProduct } from '../../components/inventory/shared/EnterpriseProductSearch';
import { useCanAccess } from '../../authorization/useAuthorization';
import { useMultistoreEnabled } from '../../hooks/useMultistore';
import { useStoreLocations } from '../../hooks/useWarehouse';
import { getErrorMessage } from '../../utils/api';
import {
  readSptxFile,
  useCancelPartnerImport,
  useDecidePartnerDiscrepancy,
  useDownloadAcknowledgement,
  useImportPartnerPackage,
  usePartnerImport,
  usePartnerImportLineAction,
  usePartnerImportReconciliation,
  usePartnerImports,
  useValidatePartnerPackage,
} from '../../hooks/useCrossTenantTransfer';
import type { ReceivingWorkbenchContext } from './ReceivingWorkbench';
import type {
  DiscrepancyType,
  ImportDocument,
  ImportLine,
  ImportPreview,
  ImportStatus,
} from '@shared/cross-tenant-transfer/types';
import { DISCREPANCY_TYPES } from '@shared/cross-tenant-transfer/types';
import { canAcknowledgeImport, isImportTerminal } from '@shared/cross-tenant-transfer/rules';
import { goodsReceiptDeepLink, PARTNER_INBOUND_ROUTE, partnerInboundDetailRoute } from '@shared/cross-tenant-transfer/routes';
import { DatePicker } from '@/components/ui/date-picker';

const STATUS_TONE: Record<ImportStatus, string> = {
  IMPORTED: 'bg-slate-100 text-slate-800',
  PRODUCT_REVIEW_REQUIRED: 'bg-amber-100 text-amber-900',
  READY_FOR_VERIFICATION: 'bg-sky-100 text-sky-900',
  RECEIVING_IN_PROGRESS: 'bg-sky-100 text-sky-900',
  DISCREPANCY_REVIEW: 'bg-rose-100 text-rose-900',
  RECEIVED_PENDING_POSTING: 'bg-emerald-100 text-emerald-900',
  RECEIVED_POSTED: 'bg-emerald-600 text-white',
  REJECTED: 'bg-gray-200 text-gray-700',
  CANCELLED: 'bg-gray-200 text-gray-700',
};

const MATCH_LABEL: Record<ImportLine['matchStatus'], string> = {
  MATCHED_MAPPING: 'Mapped (remembered)',
  MATCHED_BARCODE: 'Matched by barcode',
  MATCHED_SKU: 'Matched by SKU',
  MATCHED_MANUAL: 'Resolved manually',
  MISSING_FROM_CATALOGUE: 'Missing from catalogue',
  AMBIGUOUS_MATCH: 'Ambiguous match',
  INVALID_PRODUCT_DATA: 'Invalid product data',
  UOM_INCOMPATIBLE: 'Unit incompatible',
};

function StatusChip({ status }: { status: ImportStatus }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[status]}`} data-testid="inbound-status">
      {status.replaceAll('_', ' ')}
    </span>
  );
}

function fmtQty(n: number | null | undefined): string {
  if (n == null) return '—';
  return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, '');
}

/** Accepted total is meaningless until at least one line has been verified — show “—”, not a fake 0. */
function fmtAccepted(summary: ImportDocument['summary']): string {
  return summary.verified === 0 ? '—' : fmtQty(summary.acceptedQtyTotal);
}

/**
 * Quantity wording per discrepancy type, matching what the server stores in `difference`:
 * SHORTAGE/EXCESS → observed − dispatched; DAMAGE, EXPIRED_GOODS, WRONG_PRODUCT, OTHER → −(units not accepted);
 * UOM_MISMATCH / WRONG_BATCH → no quantity effect (difference 0).
 */
function describeDiscrepancyQty(d: ImportLine['discrepancies'][number]): string {
  const sender = fmtQty(d.senderQty);
  const observed = fmtQty(d.observedQty);
  switch (d.discrepancyType) {
    case 'SHORTAGE':
    case 'EXCESS':
      return `dispatched ${sender} · observed ${observed} (${d.difference > 0 ? '+' : ''}${fmtQty(d.difference)})`;
    case 'UOM_MISMATCH':
      return `dispatched ${sender} · unit of measure differs, quantity unaffected`;
    case 'WRONG_BATCH':
      return `dispatched ${sender} · observed lot differs from the sender lot`;
    default: {
      const notAccepted = Math.abs(d.difference);
      return notAccepted > 0 ? `observed ${observed} · ${fmtQty(notAccepted)} not accepted` : `observed ${observed}`;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Upload + preview
// ---------------------------------------------------------------------------------------------

function ImportPackagePanel({ onImported }: { onImported: (doc: ImportDocument) => void }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [pkg, setPkg] = useState<unknown>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [destinationStoreId, setDestinationStoreId] = useState('');
  const validate = useValidatePartnerPackage();
  const importPkg = useImportPartnerPackage();
  const { isMultistoreEnabled } = useMultistoreEnabled();
  const { data: stores = [] } = useStoreLocations(isMultistoreEnabled);
  const receivingStores = useMemo(
    () => stores.filter((s) => s.isActive && (s.storeType === 'MAIN' || s.storeType === 'SELLING')),
    [stores],
  );
  // Mirrors storeLocationRepository.getDefaultReceivingStore: flagged default first, else the MAIN store.
  const defaultReceivingStore = useMemo(
    () => stores.find((s) => s.isActive && s.isDefaultReceiving) ?? stores.find((s) => s.isActive && s.storeType === 'MAIN') ?? null,
    [stores],
  );

  const onFile = async (file: File | undefined) => {
    setPreview(null);
    setPkg(null);
    if (!file) return;
    try {
      const parsed = await readSptxFile(file);
      setPkg(parsed);
      setFileName(file.name);
      const p = await validate.mutateAsync(parsed);
      setPreview(p);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const reset = () => {
    setPkg(null);
    setPreview(null);
    setFileName(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const doImport = async () => {
    if (!pkg) return;
    try {
      const { doc, created } = await importPkg.mutateAsync({
        package: pkg,
        destinationStoreId: isMultistoreEnabled ? destinationStoreId || null : null,
        fileName,
      });
      toast[created ? 'success' : 'info'](
        created ? `Imported ${doc.dispatchNumber} → ${doc.goodsReceiptNumber ?? 'GRN draft'}` : `${doc.dispatchNumber} was already imported — opening the existing record`,
      );
      reset();
      onImported(doc);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="inbound-import-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Import a partner package</h2>
          <p className="text-xs text-slate-600">
            Select the <code>.sptx</code> file the sending company exported. Nothing is posted until the receipt is verified and finalized.
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700">
          <input
            ref={fileRef}
            type="file"
            accept=".sptx,application/json"
            className="sr-only"
            data-testid="inbound-file-input"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          {validate.isPending ? 'Validating…' : 'Choose .sptx file'}
        </label>
      </div>

      {preview && (
        <div className="mt-4 space-y-3" data-testid="inbound-preview">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-slate-700">{fileName}</span>
            {preview.sender && <span className="rounded bg-slate-100 px-2 py-0.5">From {preview.sender.tenantName}</span>}
            {preview.dispatch && <span className="rounded bg-slate-100 px-2 py-0.5">{preview.dispatch.dispatchNumber} · {preview.dispatch.dispatchDate}</span>}
            <span className={`rounded px-2 py-0.5 font-semibold ${preview.signatureVerified ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
              {preview.signatureVerified ? 'Signature verified' : 'Signature NOT verified'}
            </span>
            {preview.partner && <span className="rounded bg-slate-100 px-2 py-0.5">Partner: {preview.partner.partnerName} ({preview.partner.trustStatus})</span>}
          </div>

          {preview.errors.length > 0 && (
            <ul className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900" data-testid="inbound-preview-errors">
              {preview.errors.map((e) => (
                <li key={e}>✕ {e}</li>
              ))}
            </ul>
          )}
          {preview.warnings.length > 0 && (
            <ul className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {preview.warnings.map((w) => (
                <li key={w}>⚠ {w}</li>
              ))}
            </ul>
          )}
          {preview.alreadyImported && (
            <p className="text-sm text-slate-700">
              Already imported as <strong>{preview.alreadyImported.goodsReceiptNumber ?? preview.alreadyImported.importId}</strong> ({preview.alreadyImported.status}). Importing again opens the existing record.
            </p>
          )}

          {preview.lines.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Sender product</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2">Lot / expiry</th>
                    <th className="px-3 py-2">Match</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {preview.lines.map((l) => (
                    <tr key={l.lineNumber}>
                      <td className="px-3 py-1.5 text-slate-500">{l.lineNumber}</td>
                      <td className="px-3 py-1.5">
                        <div className="font-medium text-slate-900">{l.name}</div>
                        <div className="text-slate-500">{l.sku}{l.barcode ? ` · ${l.barcode}` : ''}</div>
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono">{fmtQty(l.quantityBase)} {l.baseUom}</td>
                      <td className="px-3 py-1.5 text-slate-600">{l.lotNumber ?? '—'}{l.expiryDate ? ` · exp ${l.expiryDate}` : ''}</td>
                      <td className="px-3 py-1.5">
                        <span className={`rounded px-1.5 py-0.5 ${l.matchStatus.startsWith('MATCHED') ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
                          {MATCH_LABEL[l.matchStatus]}
                        </span>
                        {l.localProductName && <div className="text-slate-500">→ {l.localProductName}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap items-end justify-between gap-3">
            {isMultistoreEnabled ? (
              <label className="text-xs text-slate-700">
                Destination store
                <select
                  className="mt-1 block rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  value={destinationStoreId}
                  onChange={(e) => setDestinationStoreId(e.target.value)}
                  data-testid="inbound-destination-store"
                >
                  <option value="">{defaultReceivingStore ? `Default receiving store (${defaultReceivingStore.name})` : 'Default receiving store'}</option>
                  {receivingStores.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </label>
            ) : <span />}
            <div className="flex gap-2">
              <button type="button" onClick={reset} className="rounded-lg border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50">
                Clear
              </button>
              <button
                type="button"
                onClick={() => void doImport()}
                disabled={!preview.valid || importPkg.isPending}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                data-testid="inbound-import-button"
              >
                {importPkg.isPending ? 'Importing…' : preview.alreadyImported ? 'Open existing import' : 'Import transfer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Line resolution + verification
// ---------------------------------------------------------------------------------------------

function MapProductDialog({ line, onClose, onMap }: { line: ImportLine; onClose: () => void; onMap: (productId: string, confirmUom: boolean) => Promise<void> }) {
  const [picked, setPicked] = useState<ProcurementProduct | null>(null);
  const [confirmUom, setConfirmUom] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl" data-testid="inbound-map-dialog">
        <h3 className="text-base font-semibold text-slate-900">Map to a local product</h3>
        <p className="mt-1 text-xs text-slate-600">
          Sender line: <strong>{line.senderProductName}</strong> ({line.senderSku}{line.senderBarcode ? ` · ${line.senderBarcode}` : ''}) · {fmtQty(line.senderQtyBase)} {line.senderBaseUom}
        </p>
        {line.matchCandidates.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-medium text-slate-700">Candidates found in your catalogue</p>
            <ul className="mt-1 space-y-1">
              {line.matchCandidates.map((c) => (
                <li key={c.productId}>
                  <button
                    type="button"
                    onClick={() => setPicked({ id: c.productId, name: c.name, sku: c.sku, barcode: c.barcode } as ProcurementProduct)}
                    className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${picked?.id === c.productId ? 'border-violet-500 bg-violet-50' : 'border-slate-200 hover:bg-slate-50'}`}
                  >
                    <span className="font-medium">{c.name}</span> <span className="text-slate-500">· {c.sku}{c.barcode ? ` · ${c.barcode}` : ''} · {c.baseUomName ?? '?'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-3">
          <p className="text-xs font-medium text-slate-700">Or search your catalogue</p>
          <EnterpriseProductSearch mode="procurement" onProductSelect={(p) => setPicked(p)} placeholder="Name, SKU or barcode…" />
          {picked && <p className="mt-1 text-xs text-emerald-800" data-testid="inbound-map-picked">Selected: {picked.name} ({picked.sku ?? '—'})</p>}
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
          <input type="checkbox" checked={confirmUom} onChange={(e) => setConfirmUom(e.target.checked)} />
          I confirm the unit of measure matches (or record a UOM mismatch discrepancy)
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Cancel</button>
          <button
            type="button"
            disabled={!picked || busy}
            onClick={async () => {
              if (!picked) return;
              setBusy(true);
              try { await onMap(picked.id, confirmUom); } finally { setBusy(false); }
            }}
            className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            data-testid="inbound-map-confirm"
          >
            {busy ? 'Mapping…' : 'Map product'}
          </button>
        </div>
      </div>
    </div>
  );
}

function CreateProductDialog({ line, onClose, onCreate }: { line: ImportLine; onClose: () => void; onCreate: (overrides: { name: string; sku: string; barcode: string | null; sellingPrice?: number; trackExpiry: boolean; confirmUomMismatch: boolean }) => Promise<void> }) {
  const [name, setName] = useState(line.senderProductName);
  const [sku, setSku] = useState(line.senderSku);
  const [barcode, setBarcode] = useState(line.senderBarcode ?? '');
  const [sellingPrice, setSellingPrice] = useState('');
  const [trackExpiry, setTrackExpiry] = useState(Boolean(line.senderExpiryDate));
  const [confirmUom, setConfirmUom] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl" data-testid="inbound-create-dialog">
        <h3 className="text-base font-semibold text-slate-900">Create local product from sender data</h3>
        <p className="mt-1 text-xs text-slate-600">
          Only identity fields are pre-filled. Cost comes from this receipt; selling price, tax, reorder levels and suppliers are your decisions.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-700 sm:col-span-2">Name
            <input className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" value={name} onChange={(e) => setName(e.target.value)} data-testid="inbound-create-name" />
          </label>
          <label className="text-xs text-slate-700">SKU
            <input className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-mono" value={sku} onChange={(e) => setSku(e.target.value)} data-testid="inbound-create-sku" />
          </label>
          <label className="text-xs text-slate-700">Barcode
            <input className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm font-mono" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
          </label>
          <label className="text-xs text-slate-700">Selling price (optional)
            <input type="number" step="1" className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" value={sellingPrice} onChange={(e) => setSellingPrice(e.target.value)} data-testid="inbound-create-price" />
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-700 pt-5">
            <input type="checkbox" checked={trackExpiry} onChange={(e) => setTrackExpiry(e.target.checked)} /> Track expiry
          </label>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">
          Base unit: <strong>{line.senderBaseUom}</strong> (must exist in your unit catalogue — otherwise the product is created in your default unit) · Sender category: {line.senderCategory ?? '—'}
        </p>
        <label className="mt-3 flex items-center gap-2 text-xs text-slate-700">
          <input type="checkbox" checked={confirmUom} onChange={(e) => setConfirmUom(e.target.checked)} data-testid="inbound-create-confirm-uom" />
          Create even if my base unit differs from “{line.senderBaseUom}” (records a UOM mismatch discrepancy for approval)
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Cancel</button>
          <button
            type="button"
            disabled={busy || !name.trim() || !sku.trim() || (sellingPrice !== '' && !(Number(sellingPrice) >= 0))}
            onClick={async () => {
              setBusy(true);
              try {
                await onCreate({ name: name.trim(), sku: sku.trim(), barcode: barcode.trim() || null, sellingPrice: sellingPrice ? Number(sellingPrice) : undefined, trackExpiry, confirmUomMismatch: confirmUom });
              } finally { setBusy(false); }
            }}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            data-testid="inbound-create-confirm"
          >
            {busy ? 'Creating…' : 'Create product'}
          </button>
        </div>
      </div>
    </div>
  );
}

function VerifyLineForm({ line, disabled, onSubmit }: { line: ImportLine; disabled: boolean; onSubmit: (input: { observedQty: number; acceptedQty: number; observedLotNumber: string | null; observedExpiryDate: string | null; discrepancies: Array<{ type: DiscrepancyType; quantity: number | null; notes: string | null }> }) => Promise<void> }) {
  const [observed, setObserved] = useState(String(line.observedQty ?? line.senderQtyBase));
  const [accepted, setAccepted] = useState(String(line.acceptedQty ?? line.senderQtyBase));
  const [lot, setLot] = useState(line.observedLotNumber ?? line.senderLotNumber ?? '');
  const [expiry, setExpiry] = useState(line.observedExpiryDate ?? line.senderExpiryDate ?? '');
  const [discType, setDiscType] = useState<DiscrepancyType | ''>('');
  const [discNotes, setDiscNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const obs = Number(observed);
  const acc = Number(accepted);
  const rejected = Number.isFinite(obs) && Number.isFinite(acc) ? obs - acc : 0;
  const needsReason = rejected > 0 && !discType;
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid={`inbound-verify-line-${line.lineNumber}`}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <div className="text-xs text-slate-600">Dispatched<div className="mt-1 rounded border border-slate-200 bg-slate-100 px-2 py-1.5 font-mono text-sm text-slate-900" data-testid="inbound-dispatched-qty">{fmtQty(line.senderQtyBase)} {line.senderBaseUom}</div></div>
        <label className="text-xs text-slate-600">Observed
          <input type="number" min={0} step="any" value={observed} onChange={(e) => setObserved(e.target.value)} disabled={disabled} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm" data-testid="inbound-observed-qty" />
        </label>
        <label className="text-xs text-slate-600">Accepted
          <input type="number" min={0} step="any" value={accepted} onChange={(e) => setAccepted(e.target.value)} disabled={disabled} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm" data-testid="inbound-accepted-qty" />
        </label>
        <label className="text-xs text-slate-600">Lot
          <input value={lot} onChange={(e) => setLot(e.target.value)} disabled={disabled} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 font-mono text-sm" data-testid="inbound-observed-lot" />
        </label>
        <label className="text-xs text-slate-600">Expiry
          <DatePicker value={expiry} disabled={disabled} data-testid="inbound-observed-expiry" onChange={setExpiry} placeholder="Expiry" aria-label="Expiry" className="mt-1" />
        </label>
        <label className="text-xs text-slate-600">Rejected reason
          <select value={discType} onChange={(e) => setDiscType(e.target.value as DiscrepancyType | '')} disabled={disabled} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm" data-testid="inbound-discrepancy-type">
            <option value="">{rejected > 0 ? 'Select…' : 'None'}</option>
            {DISCREPANCY_TYPES.filter((t) => t !== 'SHORTAGE' && t !== 'EXCESS').map((t) => (
              <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-2">
        <input value={discNotes} onChange={(e) => setDiscNotes(e.target.value)} disabled={disabled} placeholder="Notes for the discrepancy (optional)" className="flex-1 min-w-[12rem] rounded border border-slate-300 px-2 py-1.5 text-sm" />
        <div className="flex items-center gap-3 text-xs text-slate-600">
          {Number.isFinite(obs) && obs !== line.senderQtyBase && <span className="text-rose-700">{obs < line.senderQtyBase ? 'Shortage' : 'Excess'} {fmtQty(Math.abs(obs - line.senderQtyBase))} (auto-recorded)</span>}
          {rejected > 0 && <span>Rejected {fmtQty(rejected)}</span>}
          <button
            type="button"
            disabled={disabled || busy || needsReason || !Number.isFinite(obs) || !Number.isFinite(acc)}
            onClick={async () => {
              setBusy(true);
              try {
                await onSubmit({
                  observedQty: obs,
                  acceptedQty: acc,
                  observedLotNumber: lot.trim() || null,
                  observedExpiryDate: expiry || null,
                  discrepancies: discType ? [{ type: discType, quantity: rejected > 0 ? rejected : null, notes: discNotes.trim() || null }] : [],
                });
              } finally { setBusy(false); }
            }}
            className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            data-testid="inbound-verify-save"
            title={needsReason ? 'Select a reason for the rejected quantity' : undefined}
          >
            {busy ? 'Saving…' : line.acceptedQty != null ? 'Re-verify' : 'Save verification'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------------------------

function ImportDetail({ importId }: { importId: string }) {
  const { data: doc, isLoading, error } = usePartnerImport(importId);
  const lineAction = usePartnerImportLineAction();
  const decide = useDecidePartnerDiscrepancy();
  const cancel = useCancelPartnerImport();
  const ack = useDownloadAcknowledgement();
  const [mapLine, setMapLine] = useState<ImportLine | null>(null);
  const [createLine, setCreateLine] = useState<ImportLine | null>(null);
  const [showRecon, setShowRecon] = useState(false);
  const { data: recon } = usePartnerImportReconciliation(showRecon ? importId : null);

  const canResolve = useCanAccess([], ['inventory.transfer.resolve_products']);
  const canCreateProduct = useCanAccess([], ['inventory.create']);
  const canVerify = useCanAccess([], ['inventory.transfer.receive', 'purchasing.update']);
  const canApprove = useCanAccess([], ['inventory.transfer.approve']);
  const canAcknowledge = useCanAccess([], ['inventory.transfer.receive', 'purchasing.update', 'inventory.transfer.import']);

  if (isLoading) return <p className="p-6 text-sm text-slate-500">Loading partner transfer…</p>;
  if (error || !doc) return <p className="p-6 text-sm text-rose-700">{error ? getErrorMessage(error) : 'Partner transfer not found'}</p>;

  const terminal = isImportTerminal(doc.status);
  const run = async (fn: () => Promise<unknown>, okMsg?: string) => {
    try {
      await fn();
      if (okMsg) toast.success(okMsg);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <div className="space-y-4" data-testid="inbound-detail">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link to={PARTNER_INBOUND_ROUTE} className="text-xs text-violet-700 hover:underline">← All partner inbound</Link>
            <h2 className="mt-1 text-lg font-semibold text-slate-900">
              {doc.dispatchNumber} <span className="text-slate-500 font-normal">from {doc.senderName}</span>
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <StatusChip status={doc.status} />
              <span>Dispatched {doc.dispatchDate}</span>
              <span>· Imported {new Date(doc.importedAt).toLocaleString()} by {doc.importedByName ?? '—'}</span>
              {doc.destinationStoreName && <span>· Store {doc.destinationStoreName}</span>}
              <span className="font-mono" title="Signing key fingerprint">· key {doc.signatureKeyFingerprint.slice(0, 16)}…</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {doc.goodsReceiptId && (
              <Link
                to={goodsReceiptDeepLink(doc.goodsReceiptId)}
                className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-900 hover:bg-emerald-100"
                data-testid="inbound-open-grn"
              >
                Open {doc.goodsReceiptNumber ?? 'GRN'} ({doc.goodsReceiptStatus ?? '—'})
              </Link>
            )}
            <button type="button" onClick={() => setShowRecon((v) => !v)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50" data-testid="inbound-toggle-recon">
              {showRecon ? 'Hide reconciliation' : 'Reconciliation'}
            </button>
            {canAcknowledge && canAcknowledgeImport(doc.status) && (
              <button type="button" onClick={() => void run(() => ack.mutateAsync(doc.id), 'Acknowledgement downloaded — send it to the partner')} className="rounded-lg border border-violet-300 px-3 py-1.5 text-sm text-violet-900 hover:bg-violet-50" data-testid="inbound-download-ack">
                Download acknowledgement
              </button>
            )}
            {!terminal && canApprove && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const reason = window.prompt('Reject the whole transfer — reason (goods returned to sender):');
                    if (!reason?.trim()) return;
                    void run(() => cancel.mutateAsync({ importId: doc.id, reason: reason.trim(), asRejected: true }), 'Transfer rejected');
                  }}
                  className="rounded-lg border border-rose-300 px-3 py-1.5 text-sm text-rose-800 hover:bg-rose-50"
                >
                  Reject transfer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const reason = window.prompt('Cancel this import — reason:');
                    if (!reason?.trim()) return;
                    void run(() => cancel.mutateAsync({ importId: doc.id, reason: reason.trim() }), 'Import cancelled');
                  }}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-50"
                  data-testid="inbound-cancel"
                >
                  Cancel import
                </button>
              </>
            )}
          </div>
        </div>

        <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-6">
          <div><dt className="text-slate-500">Lines</dt><dd className="font-semibold text-slate-900">{doc.summary.totalLines}</dd></div>
          <div><dt className="text-slate-500">Need product review</dt><dd className={`font-semibold ${doc.summary.missing + doc.summary.ambiguous + doc.summary.invalid + doc.summary.uomIncompatible > 0 ? 'text-amber-800' : 'text-slate-900'}`}>{doc.summary.missing + doc.summary.ambiguous + doc.summary.invalid + doc.summary.uomIncompatible}</dd></div>
          <div><dt className="text-slate-500">Verified</dt><dd className="font-semibold text-slate-900">{doc.summary.verified} / {doc.summary.totalLines}</dd></div>
          <div><dt className="text-slate-500">Open discrepancies</dt><dd className={`font-semibold ${doc.summary.openDiscrepancies > 0 ? 'text-rose-700' : 'text-slate-900'}`}>{doc.summary.openDiscrepancies}</dd></div>
          <div><dt className="text-slate-500">Dispatched qty</dt><dd className="font-mono font-semibold text-slate-900">{fmtQty(doc.summary.dispatchedQtyTotal)}</dd></div>
          <div><dt className="text-slate-500">Accepted qty</dt><dd className="font-mono font-semibold text-slate-900" data-testid="inbound-accepted-total">{fmtAccepted(doc.summary)}</dd></div>
        </dl>

        {doc.status === 'RECEIVED_PENDING_POSTING' && doc.goodsReceiptId && (
          <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900" data-testid="inbound-ready-to-post">
            All lines verified and discrepancies approved. Open <strong>{doc.goodsReceiptNumber}</strong> and click <em>Finalize Goods Receipt</em> to post stock (DR 1300 Inventory / CR 1350 Inter-Entity Transfer Clearing).
          </p>
        )}
        {doc.cancelReason && <p className="mt-3 text-sm text-slate-600">Reason: {doc.cancelReason}</p>}
      </div>

      {/* Lines */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Lines</h3>
          <p className="text-xs text-slate-600">Sender data (left) is immutable. Resolve each line to a local product, then record what you physically received.</p>
        </div>
        <ul className="divide-y divide-slate-100">
          {doc.lines.map((line) => {
            const resolved = line.resolutionStatus === 'RESOLVED' && Boolean(line.localProductId);
            // Held by a receiving rule (e.g. expiry required) but already mapped: verification with the
            // observed lot/expiry re-runs the rule server-side and lifts the hold.
            const heldByRule = line.resolutionStatus === 'HELD' && Boolean(line.localProductId) && /^Receiving rule:/.test(line.holdReason ?? '');
            const matched = line.matchStatus.startsWith('MATCHED');
            const lineLocked = line.discrepancies.some((d) => d.status !== 'OPEN');
            const canVerifyLine = !terminal && (resolved || heldByRule) && canVerify && (doc.status === 'PRODUCT_REVIEW_REQUIRED' || doc.status === 'READY_FOR_VERIFICATION' || doc.status === 'RECEIVING_IN_PROGRESS' || doc.status === 'DISCREPANCY_REVIEW' || doc.status === 'RECEIVED_PENDING_POSTING');
            return (
              <li key={line.id} className="px-4 py-3" data-testid={`inbound-line-${line.lineNumber}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-slate-400">#{line.lineNumber}</span>
                      <span className="font-medium text-slate-900">{line.senderProductName}</span>
                      <span className="text-xs text-slate-500" title={line.senderBarcode ? `Barcode ${line.senderBarcode}` : undefined}>{line.senderSku}</span>
                      {/* How a line was matched only matters while it still needs a decision; once resolved the local product below says it all (full trail stays in the timeline). */}
                      {!resolved && (
                        <span className={`rounded px-1.5 py-0.5 text-[11px] ${matched ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`} data-testid="inbound-line-match">{MATCH_LABEL[line.matchStatus]}</span>
                      )}
                      {line.resolutionStatus === 'HELD' && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px]">ON HOLD{line.holdReason ? `: ${line.holdReason}` : ''}</span>}
                      {line.resolutionStatus === 'REJECTED' && <span className="rounded bg-gray-200 px-1.5 py-0.5 text-[11px]">REJECTED{line.holdReason ? `: ${line.holdReason}` : ''}</span>}
                    </div>
                    {/* While the verify form is open it already shows dispatched qty, lot, expiry, observed and accepted — don't print them twice. */}
                    <div className="mt-1 text-xs text-slate-600" data-testid="inbound-line-meta">
                      {line.localProductName && <span className="font-medium text-violet-800">→ {line.localProductName} ({line.localSku})</span>}
                      {!canVerifyLine && (
                        <>
                          {line.localProductName && ' · '}
                          Dispatched <strong className="font-mono">{fmtQty(line.senderQtyBase)} {line.senderBaseUom}</strong>
                          {line.senderLotNumber && <> · lot {line.senderLotNumber}</>}
                          {line.senderExpiryDate && <> · exp {line.senderExpiryDate}</>}
                        </>
                      )}
                      {canVerifyLine && line.senderLotNumber && line.observedLotNumber != null && line.observedLotNumber !== line.senderLotNumber && <> · sender lot {line.senderLotNumber}</>}
                      {canVerifyLine && line.senderExpiryDate && line.observedExpiryDate != null && line.observedExpiryDate !== line.senderExpiryDate && <> · sender exp {line.senderExpiryDate}</>}
                      {(line.localProductName || !canVerifyLine) && ' · '}
                      <span title="Unit cost declared by the sender (becomes the receipt cost)">cost {line.senderUnitCost.toFixed(2)}</span>
                      {!canVerifyLine && line.acceptedQty != null && <> · observed <strong className="font-mono">{fmtQty(line.observedQty)}</strong> accepted <strong className="font-mono">{fmtQty(line.acceptedQty)}</strong></>}
                    </div>
                  </div>
                  {!terminal && !resolved && line.resolutionStatus !== 'REJECTED' && (
                    <div className="flex flex-wrap gap-2">
                      {canResolve && (
                        <button type="button" onClick={() => setMapLine(line)} className="rounded-lg border border-violet-300 px-3 py-1.5 text-xs font-medium text-violet-900 hover:bg-violet-50" data-testid="inbound-line-map">
                          Map to existing
                        </button>
                      )}
                      {canResolve && canCreateProduct && (line.matchStatus === 'MISSING_FROM_CATALOGUE' || line.matchStatus === 'AMBIGUOUS_MATCH') && (
                        <button type="button" onClick={() => setCreateLine(line)} className="rounded-lg border border-emerald-300 px-3 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-50" data-testid="inbound-line-create">
                          Create product
                        </button>
                      )}
                      {canResolve && line.resolutionStatus !== 'HELD' && (
                        <button
                          type="button"
                          onClick={() => {
                            const reason = window.prompt('Hold reason:');
                            if (!reason?.trim()) return;
                            void run(() => lineAction.mutateAsync({ importId: doc.id, lineId: line.id, action: 'hold', body: { reason: reason.trim() } }), 'Line placed on hold');
                          }}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-50"
                        >
                          Hold
                        </button>
                      )}
                      {canApprove && (
                        <button
                          type="button"
                          onClick={() => {
                            const reason = window.prompt('Reject this line (goods not accepted) — reason:');
                            if (!reason?.trim()) return;
                            void run(() => lineAction.mutateAsync({ importId: doc.id, lineId: line.id, action: 'reject', body: { reason: reason.trim() } }), 'Line rejected');
                          }}
                          className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs text-rose-800 hover:bg-rose-50"
                        >
                          Reject line
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {canVerifyLine && (
                  <div className="mt-2">
                    {heldByRule && (
                      <p className="mb-1 text-[11px] text-amber-800" data-testid="inbound-line-held-hint">
                        Record the observed lot and expiry below to satisfy the receiving rule and release this line.
                      </p>
                    )}
                    <VerifyLineForm
                      line={line}
                      disabled={lineLocked || lineAction.isPending}
                      onSubmit={(input) => run(() => lineAction.mutateAsync({ importId: doc.id, lineId: line.id, action: 'verify', body: input }), `Line ${line.lineNumber} verified`)}
                    />
                    {lineLocked && <p className="mt-1 text-[11px] text-slate-500">Discrepancies on this line have been decided; re-verification is locked.</p>}
                  </div>
                )}

                {line.discrepancies.length > 0 && (
                  <ul className="mt-2 space-y-1" data-testid="inbound-line-discrepancies">
                    {line.discrepancies.map((d) => (
                      <li key={d.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs ${d.status === 'OPEN' ? 'border-rose-200 bg-rose-50' : d.status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-slate-50'}`}>
                        <span>
                          <strong>{d.discrepancyType.replaceAll('_', ' ')}</strong> · {describeDiscrepancyQty(d)}
                          {d.notes && <> · {d.notes}</>}
                          <span className="ml-2 rounded bg-white/70 px-1.5 py-0.5 font-semibold">{d.status}</span>
                          {d.resolutionNotes && <> · {d.resolutionNotes}</>}
                        </span>
                        {d.status === 'OPEN' && canApprove && !terminal && (
                          <span className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                const notes = window.prompt('Approval notes (optional):') ?? '';
                                void run(() => decide.mutateAsync({ importId: doc.id, discrepancyId: d.id, decision: 'APPROVED', resolutionNotes: notes.trim() || null }), 'Discrepancy approved');
                              }}
                              className="rounded bg-emerald-600 px-2 py-1 font-semibold text-white hover:bg-emerald-700"
                              data-testid="inbound-discrepancy-approve"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const notes = window.prompt('Why is this discrepancy rejected? The line reopens for re-verification.');
                                if (notes == null) return;
                                void run(() => decide.mutateAsync({ importId: doc.id, discrepancyId: d.id, decision: 'REJECTED', resolutionNotes: notes.trim() || null }), 'Discrepancy rejected — line reopened');
                              }}
                              className="rounded border border-rose-300 px-2 py-1 text-rose-800 hover:bg-rose-100"
                            >
                              Reject
                            </button>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {showRecon && recon && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="inbound-reconciliation">
          <h3 className="text-sm font-semibold text-slate-900">Reconciliation</h3>
          <div className="mt-2 grid gap-4 lg:grid-cols-2">
            <div>
              <p className="text-xs font-medium text-slate-700">Dispatched vs accepted vs posted</p>
              <table className="mt-1 min-w-full text-xs">
                <thead className="text-left text-[11px] uppercase text-slate-500"><tr><th className="py-1 pr-2">#</th><th className="py-1 pr-2">Product</th><th className="py-1 pr-2 text-right">Disp.</th><th className="py-1 pr-2 text-right">Obs.</th><th className="py-1 pr-2 text-right">Acc.</th><th className="py-1 pr-2 text-right">In GRN</th><th className="py-1 text-right">Var.</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {recon.lines.map((l) => (
                    <tr key={l.lineNumber}>
                      <td className="py-1 pr-2 text-slate-500">{l.lineNumber}</td>
                      <td className="py-1 pr-2">{l.localProductName ?? l.senderProductName}</td>
                      <td className="py-1 pr-2 text-right font-mono">{fmtQty(l.dispatchedQty)}</td>
                      <td className="py-1 pr-2 text-right font-mono">{fmtQty(l.observedQty)}</td>
                      <td className="py-1 pr-2 text-right font-mono">{fmtQty(l.acceptedQty)}</td>
                      <td className="py-1 pr-2 text-right font-mono">{fmtQty(l.receivedInGrn)}</td>
                      <td className={`py-1 text-right font-mono ${l.variance ? 'text-rose-700' : ''}`}>{fmtQty(l.variance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-2 text-xs">
              <p className="font-medium text-slate-700">Posting</p>
              {recon.journal ? (
                <div className="rounded-lg border border-slate-200 p-2">
                  <div className="font-mono">{recon.journal.transactionNumber}</div>
                  {recon.journal.lines.map((j) => (
                    <div key={j.accountCode} className="flex justify-between font-mono"><span>{j.accountCode}</span><span>DR {j.debit.toFixed(2)} / CR {j.credit.toFixed(2)}</span></div>
                  ))}
                </div>
              ) : <p className="text-slate-500">No journal yet (posts when the GRN is finalized).</p>}
              <p className="font-medium text-slate-700">Stock movements: {recon.stockMovements.length}</p>
              <p className="font-medium text-slate-700">Timeline</p>
              <ol className="max-h-56 space-y-0.5 overflow-auto">
                {recon.events.map((e) => (
                  <li key={e.id} className="flex gap-2"><span className="w-36 shrink-0 text-slate-500">{new Date(e.createdAt).toLocaleString()}</span><span>{e.eventType}{e.toStatus ? ` → ${e.toStatus}` : ''}</span></li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}

      {mapLine && (
        <MapProductDialog
          line={mapLine}
          onClose={() => setMapLine(null)}
          onMap={async (productId, confirmUom) => {
            await run(async () => {
              await lineAction.mutateAsync({ importId: doc.id, lineId: mapLine.id, action: 'map', body: { localProductId: productId, confirmUomMismatch: confirmUom } });
              setMapLine(null);
            }, 'Line mapped');
          }}
        />
      )}
      {createLine && (
        <CreateProductDialog
          line={createLine}
          onClose={() => setCreateLine(null)}
          onCreate={async (overrides) => {
            await run(async () => {
              await lineAction.mutateAsync({ importId: doc.id, lineId: createLine.id, action: 'create-product', body: overrides });
              setCreateLine(null);
            }, 'Local product created and mapped');
          }}
        />
      )}
      {doc.status === 'RECEIVED_POSTED' && (
        <p className="text-xs text-slate-500">Posted {doc.postedAt ? new Date(doc.postedAt).toLocaleString() : ''}. Use the acknowledgement file to confirm receipt back to {doc.senderName}.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

export default function InboundPartnerTransfersPage() {
  const workbench = useOutletContext<ReceivingWorkbenchContext | null>();
  const embedded = Boolean(workbench?.embedded);
  const { importId } = useParams<{ importId?: string }>();
  const navigate = useNavigate();
  const canImport = useCanAccess([], ['inventory.transfer.import']);
  const [statusFilter, setStatusFilter] = useState<'open' | 'all'>('open');
  const { data: imports = [], isLoading } = usePartnerImports();

  const rows = useMemo(() => {
    const list = statusFilter === 'open'
      ? imports.filter((i) => i.status !== 'RECEIVED_POSTED' && i.status !== 'REJECTED' && i.status !== 'CANCELLED')
      : imports;
    return [...list].sort((a, b) => (a.importedAt < b.importedAt ? 1 : -1));
  }, [imports, statusFilter]);

  useEffect(() => {
    if (!embedded) document.title = 'Partner inbound';
  }, [embedded]);

  return (
    <div data-testid="partner-inbound-page">
      <AdaptivePage
        className="px-3 py-3 sm:px-6 sm:py-4"
        hideTitle={embedded}
        title={embedded ? undefined : 'Partner inbound'}
        description={embedded ? undefined : 'Import signed partner transfers into the goods receipt workflow.'}
      >
        {importId ? (
          <ImportDetail importId={importId} />
        ) : (
          <div className="space-y-4">
            {canImport && <ImportPackagePanel onImported={(doc) => navigate(partnerInboundDetailRoute(doc.id))} />}

            <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-900">Partner transfers</h2>
                <div className="flex gap-1 text-xs" role="tablist" aria-label="Partner transfer filter">
                  {(['open', 'all'] as const).map((f) => (
                    <button key={f} type="button" role="tab" aria-selected={statusFilter === f} onClick={() => setStatusFilter(f)} className={`rounded-full px-3 py-1 ${statusFilter === f ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                      {f === 'open' ? 'In progress' : 'All'}
                    </button>
                  ))}
                </div>
              </div>
              {isLoading ? (
                <p className="p-4 text-sm text-slate-500">Loading…</p>
              ) : rows.length === 0 ? (
                <p className="p-6 text-center text-sm text-slate-500" data-testid="inbound-empty">No partner transfers {statusFilter === 'open' ? 'in progress' : 'yet'}. Import a .sptx file to begin.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm" data-testid="inbound-list">
                    <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-4 py-2">Dispatch</th>
                        <th className="px-4 py-2">Sender</th>
                        <th className="px-4 py-2">Status</th>
                        <th className="px-4 py-2">GRN</th>
                        <th className="px-4 py-2 text-right">Lines</th>
                        <th className="px-4 py-2 text-right">Accepted / dispatched</th>
                        <th className="px-4 py-2">Imported</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map((i) => (
                        <tr key={i.id} className="cursor-pointer hover:bg-violet-50/40" onClick={() => navigate(partnerInboundDetailRoute(i.id))} data-testid="inbound-row">
                          <td className="px-4 py-2 font-medium text-violet-900">{i.dispatchNumber}</td>
                          <td className="px-4 py-2">{i.senderName}</td>
                          <td className="px-4 py-2"><StatusChip status={i.status} /></td>
                          <td className="px-4 py-2 text-slate-700">{i.goodsReceiptNumber ?? '—'}</td>
                          <td className="px-4 py-2 text-right font-mono">{i.summary.totalLines}</td>
                          <td className="px-4 py-2 text-right font-mono">{fmtAccepted(i.summary)} / {fmtQty(i.summary.dispatchedQtyTotal)}</td>
                          <td className="px-4 py-2 text-slate-600">{new Date(i.importedAt).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </AdaptivePage>
    </div>
  );
}
