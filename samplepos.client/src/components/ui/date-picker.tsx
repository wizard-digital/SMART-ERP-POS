/**
 * DatePicker — global SSOT for single-date selection in the client.
 *
 * Rules:
 * - Prefer this over `<input type="date">` or ad-hoc calendars.
 * - Value is always YYYY-MM-DD (API / Zod date-only contract).
 * - "Today" / relative quick picks use business timezone via getBusinessDate().
 * - Date ranges should use DateRangeFilter (which wraps this component).
 * - Custom typed dates commit on Enter / blur (and immediately when fully valid).
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { DayPicker } from 'react-day-picker';
import 'react-day-picker/dist/style.css';
import './date-picker.css';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { format, parse, isValid } from 'date-fns';
import { addDaysToDateString, getBusinessDate } from '@/utils/businessDate';

export interface DatePickerProps {
  value?: string; // YYYY-MM-DD format
  onChange?: (date: string) => void;
  placeholder?: string;
  disabled?: boolean;
  maxDate?: Date;
  minDate?: Date;
  className?: string;
  id?: string;
  required?: boolean;
  /** Accessible name when no visible label is associated */
  'aria-label'?: string;
  autoFocus?: boolean;
  title?: string;
  name?: string;
  /** Preserve native required-field validation when replacing a form input. */
  enforceRequired?: boolean;
  onTriggerKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  'data-testid'?: string;
  'data-docint-expiry-input'?: string;
}

/** Strict YYYY-MM-DD (avoids date-fns accepting partial junk). */
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse user-typed dates into YYYY-MM-DD.
 * Accepts ISO and common local forms (zero-padded or not).
 * Ambiguous mid-typed values (e.g. "12") return null — commit on Enter/blur/Apply.
 */
export function parseTypedDateToIso(raw: string): string | null {
  const val = raw.trim();
  if (!val) return null;

  const iso = val.match(ISO_DATE_RE);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    ) {
      return `${iso[1]}-${iso[2]}-${iso[3]}`;
    }
    return null;
  }

  // Need day + month + year tokens before we accept (avoid partial keystroke commits)
  const parts = val.split(/[/. -]/).filter(Boolean);
  if (parts.length !== 3) return null;
  if (parts.some((p) => !/^\d{1,4}$/.test(p))) return null;
  const yearPart = parts.find((p) => p.length === 4) ?? parts[2];
  if (yearPart.length !== 4) return null;

  const formats = [
    'dd/MM/yyyy',
    'd/M/yyyy',
    'dd-MM-yyyy',
    'd-M-yyyy',
    'MM/dd/yyyy',
    'M/d/yyyy',
    'MM-dd-yyyy',
    'M-d-yyyy',
    'dd.MM.yyyy',
    'd.M.yyyy',
    'yyyy/MM/dd',
    'yyyy/M/d',
  ];

  for (const fmt of formats) {
    const parsed = parse(val, fmt, new Date());
    if (!isValid(parsed)) continue;
    const out = format(parsed, 'yyyy-MM-dd');
    // Round-trip calendar validity (rejects 32/01/2026 overflow)
    const [yy, mm, dd] = out.split('-').map(Number);
    const check = new Date(Date.UTC(yy, mm - 1, dd));
    if (
      check.getUTCFullYear() === yy &&
      check.getUTCMonth() === mm - 1 &&
      check.getUTCDate() === dd
    ) {
      return out;
    }
  }

  return null;
}

function withinBounds(iso: string, minDate?: Date, maxDate?: Date): boolean {
  const parsed = parse(iso, 'yyyy-MM-dd', new Date());
  if (!isValid(parsed)) return false;
  if (minDate) {
    const min = new Date(minDate);
    min.setHours(0, 0, 0, 0);
    if (parsed < min) return false;
  }
  if (maxDate) {
    const max = new Date(maxDate);
    max.setHours(23, 59, 59, 999);
    if (parsed > max) return false;
  }
  return true;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function makeMonth(year: number, month: number): Date {
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, month, 1);
  return date;
}

function monthIndex(date: Date): number {
  return date.getFullYear() * 12 + date.getMonth();
}

function validBoundary(date?: Date): Date | undefined {
  return date && isValid(date) ? date : undefined;
}

function parseIsoMonth(value?: string | null): Date | null {
  if (!value) return null;
  const date = parse(value, 'yyyy-MM-dd', new Date());
  return isValid(date) ? makeMonth(date.getFullYear(), date.getMonth()) : null;
}

function initialYearPage(year: number, minYear?: number, maxYear?: number): number {
  // Show the current calendar year near the beginning so future expiry years are easy to reach.
  let start = year - 2;
  if (minYear !== undefined && start < minYear) start = minYear;
  if (maxYear !== undefined && start + 11 > maxYear) start = maxYear - 11;
  if (minYear !== undefined && start < minYear) start = minYear;
  return Math.max(1, Math.min(start, 9988));
}

function yearAllowed(year: number, minYear?: number, maxYear?: number): boolean {
  return year >= 1 && year <= 9999 &&
    (minYear === undefined || year >= minYear) &&
    (maxYear === undefined || year <= maxYear);
}

/** The single year-selection panel used by calendars and standalone year filters. */
function YearChoices({
  pageStart, selectedYear, minYear, maxYear, onChoose,
}: {
  pageStart: number;
  selectedYear: number;
  minYear?: number;
  maxYear?: number;
  onChoose: (year: number) => void;
}) {
  const [yearInput, setYearInput] = useState('');
  const [yearError, setYearError] = useState<string | null>(null);
  const yearInputId = useId();
  const currentYear = Number(getBusinessDate().slice(0, 4));

  const apply = () => {
    if (!/^\d{4}$/.test(yearInput.trim())) {
      setYearError('Enter a four-digit year');
      return;
    }
    const year = Number(yearInput.trim());
    if (!yearAllowed(year, minYear, maxYear)) {
      setYearError(
        minYear !== undefined && maxYear !== undefined
          ? `Choose a year from ${minYear} to ${maxYear}`
          : minYear !== undefined
            ? `Choose ${minYear} or a later year`
            : maxYear !== undefined
              ? `Choose ${maxYear} or an earlier year`
              : 'Enter a four-digit year',
      );
      return;
    }
    onChoose(year);
  };

  return (
    <div className="date-picker-years" data-year-picker="shared">
      <div className="grid grid-cols-3 gap-2" role="group" aria-label="Years">
        {Array.from({ length: 12 }, (_, index) => pageStart + index).map((year) => (
          <button
            key={year}
            type="button"
            className={cn(
              'date-picker-year',
              year === selectedYear && 'date-picker-year-selected',
              year === currentYear && year !== selectedYear && 'border-blue-300',
            )}
            aria-pressed={year === selectedYear}
            disabled={!yearAllowed(year, minYear, maxYear)}
            onClick={() => onChoose(year)}
          >
            {year}
          </button>
        ))}
      </div>
      <div className="mt-4 space-y-2">
        <label htmlFor={yearInputId} className="block text-sm font-medium text-gray-700">
          Go to year
        </label>
        <div className="flex gap-2">
          <input
            id={yearInputId}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={yearInput}
            placeholder="YYYY"
            onChange={(e) => {
              setYearInput(e.target.value.replace(/\D/g, '').slice(0, 4));
              setYearError(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                apply();
              }
            }}
            className="h-10 min-w-0 flex-1 rounded-md border border-gray-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <Button type="button" className="h-10" onClick={apply}>
            Go
          </Button>
        </div>
        {yearError && <p role="alert" className="text-xs text-red-600">{yearError}</p>}
      </div>
    </div>
  );
}

/** Standalone year filter sharing the calendar's year-selection panel. */
export const YearPicker: React.FC<{
  value: number;
  onChange: (year: number) => void;
  id?: string;
  minYear?: number;
  maxYear?: number;
  className?: string;
  'aria-label'?: string;
}> = ({ value, onChange, id, minYear, maxYear, className, 'aria-label': ariaLabel = 'Select year' }) => {
  const [open, setOpen] = useState(false);
  const [pageStart, setPageStart] = useState(() => initialYearPage(value, minYear, maxYear));
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setPageStart(initialYearPage(value, minYear, maxYear));
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" aria-label={`${ariaLabel}, current year ${value}`} className={cn('gap-2', className)}>
          <CalendarIcon className="h-4 w-4" />
          <span>{value}</span>
          <ChevronDown className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="date-picker-popover w-[min(100vw-1.5rem,22rem)] p-4">
        <div className="date-picker-navigation">
          <button
            type="button"
            className="date-picker-nav-button"
            aria-label="Previous years"
            disabled={pageStart <= 1 || (minYear !== undefined && pageStart <= minYear)}
            onClick={() => setPageStart((start) => Math.max(1, start - 12))}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="flex-1 text-center text-sm font-semibold">{pageStart} – {pageStart + 11}</span>
          <button
            type="button"
            className="date-picker-nav-button"
            aria-label="Next years"
            disabled={pageStart + 12 > 9999 || (maxYear !== undefined && pageStart + 11 >= maxYear)}
            onClick={() => setPageStart((start) => Math.min(9988, start + 12))}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <YearChoices
          pageStart={pageStart}
          selectedYear={value}
          minYear={minYear}
          maxYear={maxYear}
          onChoose={(year) => {
            onChange(year);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
};

export const DatePicker: React.FC<DatePickerProps> = ({
  value,
  onChange,
  placeholder = 'Pick a date',
  disabled = false,
  maxDate,
  minDate,
  className,
  id,
  required,
  'aria-label': ariaLabel,
  autoFocus,
  title,
  name,
  enforceRequired,
  onTriggerKeyDown,
  'data-testid': testId,
  'data-docint-expiry-input': docIntExpiryInput,
}) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [inputValue, setInputValue] = useState(value || '');
  const [typeError, setTypeError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const manualInputId = useId();

  const selectedDate = value ? parse(value, 'yyyy-MM-dd', new Date()) : undefined;
  const isValidDate = selectedDate && isValid(selectedDate);

  const lowerBound = validBoundary(minDate);
  const upperBound = validBoundary(maxDate);
  const businessToday = parseIsoMonth(getBusinessDate()) ?? makeMonth(new Date().getFullYear(), new Date().getMonth());

  const clampMonth = (date: Date): Date => {
    let result = makeMonth(date.getFullYear(), date.getMonth());
    if (upperBound && monthIndex(result) > monthIndex(upperBound)) {
      result = makeMonth(upperBound.getFullYear(), upperBound.getMonth());
    }
    if (lowerBound && monthIndex(result) < monthIndex(lowerBound)) {
      result = makeMonth(lowerBound.getFullYear(), lowerBound.getMonth());
    }
    return result;
  };

  const initialMonth = () => parseIsoMonth(value) ?? clampMonth(businessToday);
  const [displayMonth, setDisplayMonth] = useState<Date>(initialMonth);
  const [showYears, setShowYears] = useState(false);
  const [yearPageStart, setYearPageStart] = useState(0);

  useEffect(() => {
    setInputValue(value || '');
    setTypeError(null);
    const month = parseIsoMonth(value);
    if (month) setDisplayMonth(month);
  }, [value]);

  const displayedYear = displayMonth.getFullYear();
  const displayedMonthIndex = displayMonth.getMonth();

  const isMonthAllowed = (date: Date): boolean => {
    const index = monthIndex(date);
    if (date.getFullYear() < 1 || date.getFullYear() > 9999) return false;
    if (lowerBound && index < monthIndex(lowerBound)) return false;
    if (upperBound && index > monthIndex(upperBound)) return false;
    return true;
  };

  const previousMonth = makeMonth(displayedYear, displayedMonthIndex - 1);
  const nextMonth = makeMonth(displayedYear, displayedMonthIndex + 1);

  const closeYearView = () => setShowYears(false);

  const toggleYearView = () => {
    if (showYears) {
      closeYearView();
      return;
    }
    setYearPageStart(initialYearPage(displayedYear, lowerBound?.getFullYear(), upperBound?.getFullYear()));
    setShowYears(true);
  };

  const chooseYear = (year: number) => {
    setDisplayMonth(clampMonth(makeMonth(year, displayedMonthIndex)));
    closeYearView();
  };

  const commitIso = (iso: string | null, opts?: { close?: boolean }) => {
    if (!iso) {
      onChange?.('');
      setInputValue('');
      setTypeError(null);
      if (opts?.close) setOpen(false);
      return;
    }
    if (!withinBounds(iso, minDate, maxDate)) {
      setTypeError('Date is outside the allowed range');
      return;
    }
    setInputValue(iso);
    setTypeError(null);
    const month = parseIsoMonth(iso);
    if (month) setDisplayMonth(month);
    onChange?.(iso);
    if (opts?.close) setOpen(false);
  };

  const handleDayClick = (date: Date | undefined) => {
    if (!date) return;
    commitIso(format(date, 'yyyy-MM-dd'), { close: true });
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setInputValue(val);
    setTypeError(null);

    if (val.trim() === '') {
      onChange?.('');
      return;
    }

    // Commit immediately only when the typed value is a complete, unambiguous date
    const iso = parseTypedDateToIso(val);
    if (iso && withinBounds(iso, minDate, maxDate)) {
      const month = parseIsoMonth(iso);
      if (month) {
        setDisplayMonth(month);
        closeYearView();
      }
      onChange?.(iso);
    }
  };

  const commitTypedDate = (close = false) => {
    const trimmed = inputValue.trim();
    if (!trimmed) {
      if (!close && !value) {
        setTypeError(null);
        return;
      }
      commitIso(null, { close });
      return;
    }
    const iso = parseTypedDateToIso(trimmed);
    if (!iso) {
      setTypeError('Use YYYY-MM-DD, DD/MM/YYYY, or MM/DD/YYYY');
      return;
    }
    // Leaving an unchanged date field must preserve the month the user is browsing.
    if (!close && iso === value && withinBounds(iso, minDate, maxDate)) {
      setInputValue(iso);
      setTypeError(null);
      return;
    }
    commitIso(iso, { close });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commitTypedDate(true);
    }
  };

  /** Offset from business "today" (0 = today, 1 = yesterday, 7 = last week). */
  const handleQuickSelect = (daysBack: number) => {
    const businessToday = getBusinessDate();
    const next = daysBack === 0 ? businessToday : addDaysToDateString(businessToday, -daysBack);
    commitIso(next, { close: true });
  };

  return (
    <>
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) setDisplayMonth(initialMonth());
        closeYearView();
        setOpen(nextOpen);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          autoFocus={autoFocus}
          title={title}
          data-date-picker="shared"
          data-testid={testId}
          data-docint-expiry-input={docIntExpiryInput}
          onKeyDown={onTriggerKeyDown}
          aria-label={ariaLabel ?? placeholder}
          aria-required={required || undefined}
          className={cn(
            'w-full min-h-10 justify-start text-left font-normal',
            !isValidDate && 'text-muted-foreground',
            className,
          )}
        >
          <CalendarIcon className="mr-2 h-4 w-4 flex-shrink-0" />
          <span className="truncate">
            {isValidDate ? format(selectedDate, 'PPP') : placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        side="bottom"
        sideOffset={8}
        collisionPadding={20}
        avoidCollisions
        className={cn(
          'date-picker-popover p-0 w-[min(100vw-1.5rem,22rem)]',
          'sm:w-[min(100vw-2rem,28rem)]',
          'md:w-[min(100vw-2rem,40rem)]',
          'lg:w-[min(42rem,calc(100vw-2rem))]',
          'max-h-[min(var(--radix-popover-content-available-height),calc(100vh-1.5rem))]',
          'overflow-hidden shadow-xl border-gray-200',
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // Focus the type-in field so custom dates work immediately
          requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
        }}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex max-h-[inherit] flex-col overflow-y-auto overscroll-contain md:flex-row md:overflow-visible md:divide-x md:divide-gray-100">
          <div className="min-w-0 shrink-0 overflow-y-auto overscroll-contain p-4 sm:p-5 md:flex-1 md:shrink">
            <div className="date-picker-calendar mx-auto w-fit max-w-full">
            <div className="date-picker-navigation">
              <button
                type="button"
                className="date-picker-nav-button"
                aria-label={showYears ? 'Previous years' : 'Previous month'}
                disabled={
                  showYears
                    ? yearPageStart <= 1 || (!!lowerBound && yearPageStart <= lowerBound.getFullYear())
                    : !isMonthAllowed(previousMonth)
                }
                onClick={() => {
                  if (showYears) setYearPageStart((start) => Math.max(1, start - 12));
                  else setDisplayMonth(previousMonth);
                }}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              {showYears ? (
                <button
                  type="button"
                  className="date-picker-period flex-1"
                  aria-label="Back to calendar"
                  aria-expanded={showYears}
                  onClick={closeYearView}
                >
                  <span>{yearPageStart} – {yearPageStart + 11}</span>
                  <ChevronDown className="h-4 w-4 rotate-180" />
                </button>
              ) : (
                <>
                  <select
                    aria-label="Select month"
                    className="date-picker-period date-picker-month"
                    value={displayedMonthIndex}
                    onChange={(e) =>
                      setDisplayMonth(makeMonth(displayedYear, Number(e.target.value)))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                  >
                    {MONTH_NAMES.map((name, index) => (
                      <option
                        key={name}
                        value={index}
                        disabled={!isMonthAllowed(makeMonth(displayedYear, index))}
                      >
                        {name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="date-picker-period"
                    aria-label={`Select year, current year ${displayedYear}`}
                    aria-expanded={showYears}
                    onClick={toggleYearView}
                  >
                    <span>{displayedYear}</span>
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </>
              )}

              <button
                type="button"
                className="date-picker-nav-button"
                aria-label={showYears ? 'Next years' : 'Next month'}
                disabled={
                  showYears
                    ? yearPageStart + 12 > 9999 ||
                      (!!upperBound && yearPageStart + 11 >= upperBound.getFullYear())
                    : !isMonthAllowed(nextMonth)
                }
                onClick={() => {
                  if (showYears) setYearPageStart((start) => Math.min(9988, start + 12));
                  else setDisplayMonth(nextMonth);
                }}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {showYears && (
              <YearChoices
                pageStart={yearPageStart}
                selectedYear={displayedYear}
                minYear={lowerBound?.getFullYear()}
                maxYear={upperBound?.getFullYear()}
                onChoose={chooseYear}
              />
            )}

            <div className={showYears ? 'date-picker-days-hidden' : undefined} aria-hidden={showYears || undefined}>
            <DayPicker
              mode="single"
              month={displayMonth}
              onMonthChange={(month) => setDisplayMonth(makeMonth(month.getFullYear(), month.getMonth()))}
              hideNavigation
              classNames={{ month_caption: 'sr-only' }}
              selected={isValidDate ? selectedDate : undefined}
              onSelect={handleDayClick}
              disabled={(date) =>
                !withinBounds(format(date, 'yyyy-MM-dd'), lowerBound, upperBound)
              }
              showOutsideDays
              className="mx-auto w-fit"
            />
            </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-col gap-4 border-t border-gray-100 p-4 sm:p-5 md:w-56 md:border-t-0 md:bg-gray-50/80">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                Quick pick
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 md:grid-cols-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleQuickSelect(0)}
                  disabled={!withinBounds(getBusinessDate(), lowerBound, upperBound)}
                  className="h-10 w-full text-sm"
                >
                  Today
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleQuickSelect(1)}
                  disabled={!withinBounds(addDaysToDateString(getBusinessDate(), -1), lowerBound, upperBound)}
                  className="h-10 w-full text-sm"
                >
                  Yesterday
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleQuickSelect(7)}
                  disabled={!withinBounds(addDaysToDateString(getBusinessDate(), -7), lowerBound, upperBound)}
                  className="h-10 w-full text-sm"
                >
                  Last week
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor={manualInputId}
                className="text-xs font-semibold uppercase tracking-wide text-gray-500"
              >
                Type a date
              </label>
              <input
                ref={inputRef}
                id={manualInputId}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={inputValue}
                onChange={handleInputChange}
                onBlur={() => commitTypedDate(false)}
                onKeyDown={handleInputKeyDown}
                placeholder="YYYY-MM-DD or DD/MM/YYYY"
                className={cn(
                  'h-10 w-full rounded-md border px-3 text-sm',
                  'focus:outline-none focus:ring-2 focus:ring-blue-500',
                  'placeholder:text-gray-400',
                  typeError ? 'border-red-400' : 'border-gray-300',
                )}
              />
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="h-9 flex-1"
                  onClick={() => commitTypedDate(true)}
                >
                  Apply
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-9"
                  onClick={() => commitIso(null)}
                >
                  Clear
                </Button>
              </div>
              {typeError ? (
                <p className="text-xs text-red-600">{typeError}</p>
              ) : (
                <p className="text-xs text-gray-500">
                  Press Enter or Apply after typing.
                </p>
              )}
            </div>

            {isValidDate && (
              <div className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-sm text-gray-800">
                <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                  Selected
                </p>
                <p className="mt-1 font-medium leading-snug">
                  {format(selectedDate, 'EEEE, MMMM d, yyyy')}
                </p>
              </div>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
    {((enforceRequired && required) || name) && (
      <input
        type="text"
        name={name}
        value={value || ''}
        onChange={() => undefined}
        required={Boolean(enforceRequired && required)}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        style={{ position: 'fixed', width: 1, height: 1, pointerEvents: 'none' }}
        onInvalid={() => {
          triggerRef.current?.scrollIntoView({ block: 'nearest' });
        }}
      />
    )}
    </>
  );
};

/** Date and local time, using the same shared calendar as every other date field. */
export const DateTimePicker: React.FC<{
  value: string;
  onChange: (value: string) => void;
  id?: string;
  name?: string;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
}> = ({ value, onChange, id, name, className, disabled, 'aria-label': ariaLabel }) => {
  const [date = '', time = ''] = (value || '').split('T');
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {name && <input type="hidden" name={name} value={value || ''} disabled={disabled} />}
      <div className="min-w-[10rem] flex-1">
        <DatePicker
          id={id}
          value={date}
          disabled={disabled}
          aria-label={ariaLabel}
          onChange={(nextDate) => {
            if (!nextDate) onChange('');
            else onChange(time ? `${nextDate}T${time}` : nextDate);
          }}
        />
      </div>
      <input
        type="time"
        aria-label={ariaLabel ? `${ariaLabel} time` : 'Time'}
        value={time}
        disabled={disabled || !date}
        onChange={(event) => {
          const nextTime = event.target.value;
          onChange(nextTime ? `${date}T${nextTime}` : date);
        }}
        className="h-10 rounded-md border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
};

export default DatePicker;
