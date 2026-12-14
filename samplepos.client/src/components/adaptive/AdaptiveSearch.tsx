import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import {
  useAdaptiveLayoutOptional,
  useAdaptiveWorkspaceOptional,
} from './AdaptiveAppShell';
import {
  resolveFloorplanFromWorkspace,
  type AdaptiveSearchPresentation,
} from '../../lib/adaptiveFloorplan';
import { requestSoftKeyboard } from '../../lib/softKeyboard';
import { SearchSoftKeyboardInput } from '../keyboard/SearchSoftKeyboardInput';

type AdaptiveSearchProps = {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
  /** Accessible name — required for a11y when placeholder alone is insufficient. */
  label?: string;
  autoFocus?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  /**
   * When true, marks the field for HID wedge styling/docs.
   * Wedge + typing go through the native input; global capture runs when unfocused.
   */
  scannerEnabled?: boolean;
  disabled?: boolean;
  className?: string;
  /** Leading adornment (icon). */
  leading?: ReactNode;
  /** Trailing control (clear / scan). */
  trailing?: ReactNode;
  presentationOverride?: AdaptiveSearchPresentation;
};

/**
 * Adaptive search field — presentation only.
 * Parent owns query → API / offline catalog lookup (same command on every device).
 * Typing without a physical keyboard: SearchSoftKeyboardInput SSOT.
 */
export function AdaptiveSearch({
  value,
  onChange,
  onSubmit,
  onKeyDown,
  placeholder = 'Search…',
  label = 'Search',
  autoFocus,
  inputRef,
  scannerEnabled = true,
  disabled,
  className = '',
  leading,
  trailing,
  presentationOverride,
}: AdaptiveSearchProps) {
  const layout = useAdaptiveLayoutOptional();
  const workspace = useAdaptiveWorkspaceOptional();
  const floorplan = resolveFloorplanFromWorkspace(workspace, layout?.tier ?? 'desktop');
  const presentation = presentationOverride ?? floorplan.searchPresentation;
  const [sheetOpen, setSheetOpen] = useState(false);
  const internalRef = useRef<HTMLInputElement>(null);
  const refToUse = inputRef ?? internalRef;
  const inputId = useId();

  useEffect(() => {
    if (autoFocus && presentation !== 'icon-sheet' && refToUse.current) {
      requestSoftKeyboard(refToUse.current);
    }
  }, [autoFocus, presentation, refToUse]);

  useEffect(() => {
    if (sheetOpen && refToUse.current) {
      requestSoftKeyboard(refToUse.current);
    }
  }, [sheetOpen, refToUse]);

  const touchMin = 'min-h-[var(--layout-touch-target)]';
  const inputClass = [
    'w-full rounded-md border border-stone-300 bg-white pl-3 pr-11 text-stone-900',
    'placeholder:text-stone-400 placeholder:opacity-100',
    'focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500',
    touchMin,
    presentation === 'compact' ? 'text-sm py-1.5' : 'text-sm py-2',
    scannerEnabled ? 'barcode-scanner-enabled' : '',
    disabled ? 'opacity-60 cursor-not-allowed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const field = (
    <div className={`flex w-full min-w-0 items-center gap-2 ${className}`.trim()}>
      {leading}
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <SearchSoftKeyboardInput
        id={inputId}
        inputRef={refToUse}
        value={value}
        onChange={onChange}
        onEnter={() => onSubmit?.(value)}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        wrapClassName="min-w-0 flex-1 w-full"
        className={inputClass}
        onKeyDown={onKeyDown}
        data-adaptive-search-input="true"
      />
      {trailing}
      {onSubmit ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onSubmit(value)}
          className={`shrink-0 rounded-md bg-blue-600 px-3 text-sm font-medium text-white ${touchMin} hover:bg-blue-700 disabled:opacity-60`}
          data-adaptive-search-submit="true"
        >
          Search
        </button>
      ) : null}
    </div>
  );

  if (presentation === 'icon-sheet') {
    return (
      <div data-adaptive-search="true" data-search-presentation="icon-sheet">
        <button
          type="button"
          className={`inline-flex items-center justify-center rounded-md border border-stone-200 bg-white px-3 text-sm font-medium text-stone-700 ${touchMin}`}
          aria-expanded={sheetOpen}
          aria-label={label}
          onClick={() => setSheetOpen(true)}
          data-adaptive-search-open="true"
        >
          Search
        </button>
        {sheetOpen ? (
          <div
            className="fixed inset-0 z-40 flex flex-col justify-end bg-black/40"
            role="dialog"
            aria-modal="true"
            aria-label={label}
            data-adaptive-search-sheet="true"
          >
            <button
              type="button"
              className="absolute inset-0 cursor-default"
              aria-label="Close search"
              onClick={() => setSheetOpen(false)}
            />
            <div className="relative z-10 rounded-t-xl border-t border-stone-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {field}
              <button
                type="button"
                className={`mt-3 w-full rounded-md border border-stone-200 text-sm font-medium text-stone-700 ${touchMin}`}
                onClick={() => setSheetOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="w-full min-w-0"
      data-adaptive-search="true"
      data-search-presentation={presentation}
    >
      {field}
    </div>
  );
}
