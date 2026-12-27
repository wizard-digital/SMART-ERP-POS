/** True only for a real calendar day written as YYYY-MM-DD. */
export function docIntIsCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!;
}

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

export function docIntIsMonthName(value: string): boolean {
  const v = value.toLowerCase();
  if (v === 'sept') return true;
  return MONTH_NAMES.some((m) => v === m || v === m.slice(0, 3));
}

/** Both calendar readings of a numeric day/month date, for the operator to choose from. */
export function docIntDateChoices(texts: Iterable<unknown>): string[] {
  const out = new Set<string>();
  const pad = (n: number) => String(n).padStart(2, '0');
  for (const raw of texts) {
    if (typeof raw !== 'string') continue;
    const t = raw.trim();
    if (docIntIsCalendarDate(t)) {
      out.add(t);
      continue;
    }
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    for (const [day, month] of [[a, b], [b, a]]) {
      const iso = `${y}-${pad(month!)}-${pad(day!)}`;
      if (docIntIsCalendarDate(iso)) out.add(iso);
    }
  }
  return [...out];
}
