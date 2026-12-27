import { useEffect, useState } from 'react';
import {
  DOCINT_FIELD_LABEL,
  type DocIntFieldReview as FieldReview,
} from '@shared/domain/documentIntelligenceFieldReview';
import { docIntDateChoices, docIntIsCalendarDate } from '@shared/domain/documentIntelligenceDate';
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
  if (
    (f.field === 'batch' || f.field === 'expiry') &&
    f.basis === 'missing' &&
    f.originalValue
  ) {
    return f.leftBlank ? 'Cleared by user' : 'No current value';
  }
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

function readableDate(iso: string): string {
  if (!docIntIsCalendarDate(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m! - 1]} ${y}`;
}

function initialDraft(f: FieldReview): string {
  const value = f.value == null ? '' : String(f.value);
  if (f.field === 'expiry') return docIntIsCalendarDate(value) ? value : '';
  return value;
}

function FieldRow({
  f,
  lineNo,
  disabled,
  onShow,
  onVerify,
  onCorrect,
  onCorrectLot,
  onEditLots,
}: {
  f: FieldReview;
  lineNo: number;
  disabled: boolean;
  onShow: (field: PhotoField) => void;
  onVerify: (f: FieldReview, decision: 'verified' | 'left_blank') => void;
  onCorrect: (field: string, value: string) => Promise<boolean>;
  onCorrectLot?: (f: FieldReview, value: string, expected: string) => Promise<boolean>;
  onEditLots: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initialDraft(f));
  const [openedSnapshot, setOpenedSnapshot] = useState(f.snapshot);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!editing) setDraft(initialDraft(f));
    // The draft belongs to the operator while the editor is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.value, editing]);

  const correction = CORRECTION_FIELD[f.field];
  const inlineLot = Boolean(onCorrectLot) && (f.field === 'batch' || f.field === 'expiry');
  const numeric = f.field === 'quantity' || f.field === 'unitPrice' || f.field === 'lineTotal';
  const current = f.value == null ? '' : String(f.value);
  const dirty = editing && draft !== current;
  const resolvesCurrent =
    editing &&
    inlineLot &&
    draft.trim() !== '' &&
    draft === current &&
    !f.verified &&
    f.basis !== 'entered';
  const canSave = editing && !saving && (dirty || resolvesCurrent);

  const save = async () => {
    if (saving) return;
    if (numeric && draft.trim() !== '' && !Number.isFinite(Number(draft.replace(/,/g, '')))) return;
    if (inlineLot && f.field === 'expiry' && draft.trim() !== '' && !docIntIsCalendarDate(draft.trim())) {
      setError('Enter a valid expiry date.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const ok = inlineLot
        ? await onCorrectLot!(f, draft, openedSnapshot)
        : await onCorrect(correction!, draft);
      if (ok) setEditing(false);
    } finally {
      setSaving(false);
    }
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
              type={inlineLot && f.field === 'expiry' ? 'date' : 'text'}
              min={inlineLot && f.field === 'expiry' ? '0001-01-01' : undefined}
              max={inlineLot && f.field === 'expiry' ? '9999-12-31' : undefined}
              value={draft}
              inputMode={numeric ? 'decimal' : undefined}
              aria-label={`Correct ${f.label}, line ${lineNo}`}
              className="h-8 min-w-[8rem] flex-1"
              disabled={disabled || saving}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!disabled && (canSave || !inlineLot)) void save();
                } else if (e.key === 'Escape') {
                  setEditing(false);
                }
              }}
            />
            <Button type="button" size="sm" className="h-8" disabled={disabled || !canSave} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
            {inlineLot && f.field === 'expiry' ? (
              <div className="flex w-full flex-wrap items-center gap-1 text-xs text-stone-600">
                {f.originalValue ? (
                  <span>On document: {f.originalValue}</span>
                ) : current ? (
                  <span>Current value: {current}</span>
                ) : null}
                {(f.choices ?? []).map((choice) => (
                  <Button
                    key={choice}
                    type="button"
                    size="sm"
                    variant="outline"
                    className={cn('h-7 px-2 text-xs', draft === choice && 'border-blue-600 bg-blue-50 text-blue-800')}
                    disabled={disabled || saving}
                    aria-pressed={draft === choice}
                    onClick={() => {
                      setDraft(choice);
                      setError(null);
                    }}
                  >
                    {readableDate(choice)}
                  </Button>
                ))}
              </div>
            ) : null}
            {error ? <p role="alert" className="w-full text-xs text-red-700">{error}</p> : null}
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
            {(f.field === 'batch' || f.field === 'expiry') &&
            f.originalValue &&
            f.originalValue !== current &&
            (f.basis === 'entered' || f.leftBlank || f.value == null) ? (
              <span className="text-xs text-stone-500">On document: {f.originalValue}</span>
            ) : null}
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
              if (correction || inlineLot) {
                setDraft(initialDraft(f));
                setOpenedSnapshot(f.snapshot);
                setError(null);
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

export function DocIntHeaderDateField({
  label,
  date,
  current,
  disabled,
  onSave,
}: {
  label: string;
  date: { value: string | null; original: string | null; corrected: boolean; ambiguous: boolean };
  current: string | null;
  disabled: boolean;
  onSave: (value: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = docIntDateChoices([current, date.original]);

  const save = async () => {
    if (saving || disabled) return;
    if (draft && !docIntIsCalendarDate(draft)) {
      setError('Enter a valid date.');
      return;
    }
    setSaving(true);
    try {
      if (await onSave(draft)) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0" data-docint-header-date={label}>
      <span className="text-stone-500">{label}</span>
      {editing ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1">
            <Input
              autoFocus
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={draft}
              disabled={disabled || saving}
              aria-label={`Correct ${label.toLowerCase()}`}
              className="h-8 w-40"
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void save();
                } else if (e.key === 'Escape') {
                  setEditing(false);
                }
              }}
            />
            <Button type="button" size="sm" className="h-8" disabled={disabled || saving} onClick={() => void save()}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-8" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
          {choices.length > 0 && (date.ambiguous || !current) ? (
            <div className="flex flex-wrap gap-1">
              {choices.map((choice) => (
                <Button
                  key={choice}
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  disabled={disabled || saving}
                  onClick={() => setDraft(choice)}
                >
                  {readableDate(choice)}
                </Button>
              ))}
            </div>
          ) : null}
          {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span
            className="font-medium text-stone-900"
            title={date.corrected && date.original ? `On document: ${date.original}` : undefined}
          >
            {date.value || '—'}
          </span>
          {date.ambiguous ? <span className="text-xs text-amber-900">Ambiguous</span> : null}
          {date.corrected ? <span className="text-xs text-stone-500">Entered by user</span> : null}
          {!disabled ? (
            <button
              type="button"
              className="text-xs text-blue-700 hover:underline"
              aria-label={`Correct ${label.toLowerCase()}`}
              onClick={() => {
                setDraft(docIntIsCalendarDate(current) ? current : '');
                setError(null);
                setEditing(true);
              }}
            >
              Correct
            </button>
          ) : null}
        </div>
      )}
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
  onCorrectLot?: (f: FieldReview, value: string, expected: string) => Promise<boolean>;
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
          onCorrectLot={props.onCorrectLot}
          onEditLots={props.onEditLots}
        />
      ))}
    </div>
  );
}
