import { useEffect, useState } from 'react';
import {
  DOCINT_FIELD_LABEL,
  type DocIntFieldReview as FieldReview,
} from '@shared/domain/documentIntelligenceFieldReview';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { cn } from '../../lib/utils';
import type { PhotoField } from './docIntPhotoEvidence';

export function docIntFormatValue(v: unknown): string {
  if (v == null || v === '') return '—';
  if (typeof v === 'number') {
    return Number.isNaN(v) ? '—' : v.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 6 });
  }
  return String(v);
}

export function docIntBasisLabel(f: FieldReview): string {
  switch (f.basis) {
    case 'computed':
      return f.field === 'quantity'
        ? 'Calculated: amount ÷ unit cost'
        : f.field === 'unitPrice'
          ? 'Calculated: amount ÷ quantity'
          : f.field === 'lineTotal'
            ? 'Calculated: quantity × unit cost'
            : 'Calculated';
    case 'printed':
      return 'From document';
    case 'entered':
      return 'Entered by user';
    case 'conflict':
      return 'Uncertain';
    case 'adjusted':
      return 'Adjusted from document reading';
    case 'ambiguous':
      return 'Ambiguous';
    case 'unreadable':
      return 'Could not be read';
    default:
      return 'Not on document';
  }
}

const CORRECTION_FIELD: Partial<Record<FieldReview['field'], string>> = {
  description: 'description',
  quantity: 'quantity',
  unit: 'uom',
  unitPrice: 'unitPrice',
  lineTotal: 'lineTotal',
};

function FieldRow({
  f,
  lineNo,
  disabled,
  onShow,
  onVerify,
  onCorrect,
  onEditLots,
}: {
  f: FieldReview;
  lineNo: number;
  disabled: boolean;
  onShow: (field: PhotoField) => void;
  onVerify: (f: FieldReview, decision: 'verified' | 'left_blank') => void;
  onCorrect: (field: string, value: string) => Promise<boolean>;
  onEditLots: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(f.value == null ? '' : String(f.value));
  useEffect(() => {
    setDraft(f.value == null ? '' : String(f.value));
  }, [f.value]);

  const correction = CORRECTION_FIELD[f.field];
  const numeric = f.field === 'quantity' || f.field === 'unitPrice' || f.field === 'lineTotal';
  const dirty = editing && draft !== (f.value == null ? '' : String(f.value));

  const save = async () => {
    if (numeric && draft.trim() !== '' && !Number.isFinite(Number(draft.replace(/,/g, '')))) return;
    const ok = await onCorrect(correction!, draft);
    if (ok) setEditing(false);
  };

  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-1.5 border-t border-stone-200 px-2 py-1.5 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-center',
        f.unresolved && 'bg-amber-50/70',
      )}
      data-docint-field={f.key}
      data-docint-field-state={f.verified ? 'verified' : f.leftBlank ? 'left-blank' : f.unresolved ? 'unresolved' : 'unverified'}
    >
      <button
        type="button"
        className="text-left text-xs font-medium text-blue-700 hover:underline"
        onClick={() => onShow(f.field)}
        title="Show this field on the original document"
      >
        {f.label}
      </button>
      <div className="min-w-0 text-sm">
        {editing ? (
          <div className="flex flex-wrap items-center gap-1">
            <Input
              autoFocus
              value={draft}
              inputMode={numeric ? 'decimal' : undefined}
              aria-label={`Correct ${f.label}, line ${lineNo}`}
              className="h-8 min-w-[8rem] flex-1"
              disabled={disabled}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void save();
                } else if (e.key === 'Escape') {
                  setEditing(false);
                }
              }}
            />
            <Button type="button" size="sm" className="h-8" disabled={disabled || !dirty} onClick={() => void save()}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-2">
            {f.field !== 'description' || !f.value ? (
              <span className="break-words text-stone-900">{docIntFormatValue(f.value)}</span>
            ) : (
              <span className="text-xs text-stone-600">Supplier description shown in the line above</span>
            )}
            <span
              className={cn('text-xs', f.basis === 'computed' ? 'font-medium text-amber-900' : 'text-stone-500')}
              data-docint-basis={f.basis}
            >
              {docIntBasisLabel(f)}
            </span>
          </div>
        )}
        {f.unresolved && f.message ? <p className="text-xs text-amber-900">{f.message}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-1 sm:justify-end">
        {f.verified ? (
          <span className="px-1 text-xs font-medium text-emerald-800">Verified</span>
        ) : f.leftBlank ? (
          <span className="px-1 text-xs text-stone-600">Left blank</span>
        ) : (
          <>
            {f.canVerify || !f.canLeaveBlank ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-2 text-xs"
              disabled={disabled || editing || !f.canVerify}
              onClick={() => onVerify(f, 'verified')}
              aria-label={`Confirm ${f.label}, line ${lineNo}`}
              data-docint-verify={`${lineNo}.${f.key}`}
            >
              {f.basis === 'computed' ? `Confirm calculated ${DOCINT_FIELD_LABEL[f.field].toLowerCase()}` : 'Confirm'}
            </Button>
            ) : null}
            {f.canLeaveBlank ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs"
                disabled={disabled || editing}
                onClick={() => onVerify(f, 'left_blank')}
              >
                Leave blank
              </Button>
            ) : null}
          </>
        )}
        {!editing ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-xs"
            disabled={disabled}
            aria-label={`Correct ${f.label}, line ${lineNo}`}
            onClick={() => {
              if (correction) {
                setDraft(f.value == null ? '' : String(f.value));
                setEditing(true);
              } else {
                onEditLots();
              }
            }}
          >
            Correct
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function DocIntFieldReviewList(props: {
  fields: FieldReview[];
  lineNo: number;
  isDisabled: (f: FieldReview) => boolean;
  onShow: (field: PhotoField) => void;
  onVerify: (f: FieldReview, decision: 'verified' | 'left_blank') => void;
  onCorrect: (field: string, value: string) => Promise<boolean>;
  onEditLots: () => void;
}) {
  return (
    <div className="border-b border-stone-200 bg-white" data-docint-field-review={props.lineNo}>
      {props.fields.map((f) => (
        <FieldRow
          key={f.key}
          f={f}
          lineNo={props.lineNo}
          disabled={props.isDisabled(f)}
          onShow={props.onShow}
          onVerify={props.onVerify}
          onCorrect={props.onCorrect}
          onEditLots={props.onEditLots}
        />
      ))}
    </div>
  );
}
