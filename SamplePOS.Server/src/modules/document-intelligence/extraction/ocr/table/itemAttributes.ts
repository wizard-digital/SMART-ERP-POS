/**
 * Item attributes printed under or beside a line item: batch, expiry and the unit ("per").
 * Each value is chosen from several readings of the same print; it is settled only when readings
 * agree, otherwise it stays for confirmation. Nothing is completed from outside the readings.
 */
import { interpretLotDate } from '../../../../../../../shared/domain/documentIntelligenceLotSsot.js';
import { similarity } from './tableLayout.js';

export type AttributeRead = { text: string; source: string; confidence: number };
export type AttributeValue = { value: string | null; reads: AttributeRead[]; agreed: boolean };
/** `ambiguous`: printed day and month both 12 or less (01/05/2028); the document's own date order settles it later. */
export type ExpiryValue = AttributeValue & { iso: string | null; original: string | null; ambiguous: boolean };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Digits OCR puts in place of letters inside a month name ("0ct", "5ep", "Ju1"). */
const LETTER_FOR_DIGIT: Record<string, string> = { '0': 'o', '1': 'l', '5': 's', '8': 'b', '6': 'b' };

function monthOf(token: string): string | null {
  const t = token
    .toLowerCase()
    .replace(/[0-9]/g, (d) => LETTER_FOR_DIGIT[d] ?? d)
    .replace(/[^a-z]/g, '')
    .slice(0, 3);
  if (t.length < 3) return null;
  if (MONTHS.includes(t)) return t;
  const scored = MONTHS.map((m) => ({ m, s: similarity(t, m) })).sort((a, b) => b.s - a.s);
  // One letter wrong and no other month equally close ("Nay" is May, "Ju" alone is not a month).
  return scored[0]!.s >= 0.66 && scored[1]!.s < scored[0]!.s ? scored[0]!.m : null;
}

/** "31-Jul-28", "31-0ct-28", "30 Aug 2028", "31/07/2029" → ISO day; null when the text is not a whole date. */
export function expiryFromText(text: string): { iso: string | null; original: string; ambiguous: boolean } | null {
  const m = text.match(/(\d{1,2})\s*[-/.\s]\s*([A-Za-z0-9]{1,9})\s*[-/.\s]\s*(\d{2,4})\b/);
  if (!m) return null;
  const month = monthOf(m[2]!);
  if (!month) {
    if (!/^\d{1,2}$/.test(m[2]!)) return { iso: null, original: m[0], ambiguous: false };
    const original = `${m[1]}/${m[2]}/${m[3]}`;
    const numeric = interpretLotDate(original, { preferDmy: true });
    const ambiguous = !!numeric?.ambiguous && !numeric.invalid;
    return { iso: numeric && !numeric.ambiguous && !numeric.invalid ? numeric.iso : null, original, ambiguous };
  }
  const parsed = interpretLotDate(`${m[1]}-${month[0]!.toUpperCase()}${month.slice(1)}-${m[3]}`, { preferDmy: true });
  const iso = parsed?.iso ?? null;
  if (!iso) return { iso: null, original: m[0], ambiguous: false };
  const d = new Date(`${iso}T00:00:00Z`);
  return { iso: !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null, original: m[0], ambiguous: false };
}

/** A batch code from a reading: the first code-like token after the label. */
export function batchFromText(text: string): string | null {
  const t = text.replace(/^[\s:;.'’|-]+/, '').trim();
  const token = t.split(/\s+/).find((w) => /[A-Za-z0-9]/.test(w));
  if (!token) return null;
  const code = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9/-]+$/g, '');
  return code.length >= 2 ? code : null;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Agreement needs two sources reading the same value with real confidence: on a blurred scan the
 * engine can repeat the same wrong code ("1001636" read twice as "1061838") at low confidence.
 */
const AGREED_CONFIDENCE = 75;

/** The value two or more confident readings agree on; else the best single reading, not agreed. */
function choose(values: Array<{ value: string; read: AttributeRead }>): { value: string | null; agreed: boolean } {
  if (!values.length) return { value: null, agreed: false };
  const groups = new Map<string, Array<{ value: string; read: AttributeRead }>>();
  for (const v of values) groups.set(norm(v.value), [...(groups.get(norm(v.value)) ?? []), v]);
  const ranked = [...groups.values()].sort(
    (a, b) => new Set(b.map((x) => x.read.source)).size - new Set(a.map((x) => x.read.source)).size || Math.max(...b.map((x) => x.read.confidence)) - Math.max(...a.map((x) => x.read.confidence)),
  );
  const top = ranked[0]!;
  const best = [...top].sort((a, b) => b.read.confidence - a.read.confidence)[0]!;
  const confident = top.filter((x) => x.read.confidence >= AGREED_CONFIDENCE);
  return { value: best.value, agreed: new Set(confident.map((x) => x.read.source)).size >= 2 && ranked.length === 1 };
}

export function resolveBatch(reads: AttributeRead[]): AttributeValue {
  const values = reads.flatMap((read) => {
    const value = batchFromText(read.text);
    return value ? [{ value, read }] : [];
  });
  return { ...choose(values), reads };
}

export function resolveExpiry(reads: AttributeRead[]): ExpiryValue {
  const parsed = reads.map((read) => ({ read, e: expiryFromText(read.text) }));
  const c = choose(parsed.flatMap(({ read, e }) => (e?.iso ? [{ value: e.iso, read }] : [])));
  if (c.value) {
    const original = parsed.find((p) => p.e?.iso === c.value)?.e?.original ?? null;
    return { value: c.value, iso: c.value, agreed: c.agreed, original, ambiguous: false, reads };
  }
  // A day/month the print leaves open: the readings must still agree on the printed text.
  const open = choose(parsed.flatMap(({ read, e }) => (e?.ambiguous ? [{ value: e.original, read }] : [])));
  if (open.value) return { value: null, iso: null, agreed: open.agreed, original: open.value, ambiguous: true, reads };
  return { value: null, iso: null, agreed: false, original: parsed.find((p) => p.e)?.e?.original ?? null, ambiguous: false, reads };
}

/** Unit of measure: short capitals ("PA", "BC", "PCE") or a printed word ("Packet", "Ampoule"). */
export function resolveUnit(reads: AttributeRead[]): AttributeValue {
  const values = reads.flatMap((read) => {
    const letters = read.text.replace(/[^A-Za-z]/g, '');
    // Starts with a capital; never lower-then-upper ("iPad", "PacKet" is a misread).
    return /^[A-Z][A-Za-z]{1,9}$/.test(letters) && !/[a-z][A-Z]/.test(letters) ? [{ value: letters.toUpperCase(), read }] : [];
  });
  return { ...choose(values), reads };
}
