/**
 * Multi-signal resolution of line-item numbers. Every OCR reading of qty, rate and amount (several
 * passes, several image variants) is a candidate; qty × rate = amount ties a row together, and the
 * printed document total ties the rows together.
 *
 * A row is confirmed only when all three values were read directly and agree. A value that had to be
 * repaired, derived from the other two, or chosen over a conflicting reading puts the row in review.
 * Nothing is filled in when there is no evidence for it.
 */
import { oneDigitEditApart, type NumericRead } from './numberReads.js';

export type NumericField = 'qty' | 'rate' | 'amount';
const FIELDS: readonly NumericField[] = ['qty', 'rate', 'amount'];

export type CellBasis =
  /** Read directly and consistent with the row. */
  | 'read'
  /** OCR reading differed by one digit from the value that fits the row. */
  | 'corrected'
  /** No reading at all; computed from the other two cells. */
  | 'derived'
  /** Readings exist but no interpretation fits the row; the strongest reading is shown as read. */
  | 'conflict'
  | 'unreadable';

export type ResolvedCell = {
  value: number | null;
  basis: CellBasis;
  /** All readings considered for this cell, strongest first. */
  reads: NumericRead[];
};

export type ResolvedRow = {
  qty: ResolvedCell;
  rate: ResolvedCell;
  amount: ResolvedCell;
  status: 'confirmed' | 'review';
  /** 0–1 */
  confidence: number;
  reasons: string[];
};

export type RowChoice = {
  values: Record<NumericField, number>;
  basis: Record<NumericField, CellBasis>;
  score: number;
};

export type RowReads = Record<NumericField, NumericRead[]>;

type Candidate = { value: number; support: number; repaired: boolean };

/** Replacing a reading costs half of what that reading was worth. */
const repairSupport = (replaced: number) => 0.05 - 0.5 * replaced;

/** Same printed value (cents). */
const close = (a: number, b: number) => Math.abs(a - b) <= 0.011;
/**
 * qty × rate = amount up to cent rounding: half a cent on the amount plus half a cent of rate per
 * unit. A misread "24,000.09" against 3 × 8,000 is a different amount, not rounding.
 */
export const productMatches = (q: number, r: number, a: number) => Math.abs(q * r - a) <= 0.0051 + 0.0051 * Math.abs(q) + 1e-9;
const isWholeCents = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const plausibleQty = (v: number) => v > 0 && v <= 100000 && isWholeCents(v);
const plausibleMoney = (v: number) => v > 0 && isWholeCents(v);

/** Distinct read values with support: strongest confidence, plus a bonus per agreeing source. */
function readCandidates(reads: NumericRead[]): Candidate[] {
  const groups: Array<{ value: number; reads: NumericRead[] }> = [];
  for (const r of reads) {
    const g = groups.find((c) => close(c.value, r.value));
    if (g) g.reads.push(r);
    else groups.push({ value: r.value, reads: [r] });
  }
  return groups
    .map((g) => {
      const best = Math.max(...g.reads.map((r) => Math.max(20, r.confidence))) / 100;
      const sources = new Set(g.reads.filter((r) => !r.alternate).map((r) => r.source)).size;
      const altOnly = g.reads.every((r) => r.alternate);
      return { value: g.value, support: (altOnly ? best * 0.5 : best) + Math.max(0, sources - 1) * 0.15, repaired: false };
    })
    .sort((a, b) => b.support - a.support);
}

/** Every value one digit away (substitution, insertion, deletion) from a money reading. */
function oneDigitRepairs(value: number): number[] {
  const s = String(Math.round(value * 100));
  const out = new Set<number>();
  const add = (d: string) => {
    if (!d || d.length < 3 || (d.length > 1 && d[0] === '0')) return;
    out.add(Number(d) / 100);
  };
  for (let i = 0; i < s.length; i++) {
    add(s.slice(0, i) + s.slice(i + 1));
    for (const c of '0123456789') {
      if (c !== s[i]) add(s.slice(0, i) + c + s.slice(i + 1));
    }
  }
  for (let i = 0; i <= s.length; i++) for (const c of '0123456789') add(s.slice(0, i) + c + s.slice(i));
  out.delete(value);
  return [...out];
}

function withRepairs(cands: Candidate[]): Candidate[] {
  const repairs: Candidate[] = [];
  for (const c of cands.slice(0, 2)) {
    for (const v of oneDigitRepairs(c.value)) {
      const support = repairSupport(c.support);
      const existing = repairs.find((x) => close(x.value, v));
      if (cands.some((x) => close(x.value, v))) continue;
      if (existing) existing.support = Math.max(existing.support, support);
      else repairs.push({ value: v, support, repaired: true });
    }
  }
  return [...cands, ...repairs];
}

function cellFromCandidate(c: Candidate): { basis: CellBasis; support: number } {
  return c.repaired ? { basis: 'corrected', support: c.support } : { basis: 'read', support: c.support };
}

/**
 * A value implied by the other two cells, judged against what was read in this cell. A value that
 * contradicts a reading (beyond a one-digit slip) is never produced: that would be invention.
 */
function impliedCell(field: NumericField, value: number, reads: Candidate[]): { basis: CellBasis; support: number } | null {
  if (field === 'qty' ? !plausibleQty(value) : !plausibleMoney(value)) return null;
  const exact = reads.find((c) => close(c.value, value));
  if (exact) return { basis: 'read', support: exact.support };
  // With nothing read, only the simplest quantity is offered: a whole number.
  if (!reads.length) return field === 'qty' && !Number.isInteger(value) ? null : { basis: 'derived', support: 0.1 };
  if (field === 'qty') return null;
  const slip = reads.filter((c) => oneDigitEditApart(c.value, value)).sort((a, b) => b.support - a.support)[0];
  return slip ? { basis: 'corrected', support: repairSupport(slip.support) } : null;
}

/** Every consistent interpretation of the row, best first. */
export function rowChoices(reads: RowReads): RowChoice[] {
  const R = { qty: readCandidates(reads.qty), rate: readCandidates(reads.rate), amount: readCandidates(reads.amount) };
  const X = { qty: R.qty, rate: withRepairs(R.rate), amount: withRepairs(R.amount) };
  const choices: RowChoice[] = [];
  const push = (values: Record<NumericField, number>, basis: Record<NumericField, CellBasis>, score: number) => {
    const same = choices.find((c) => FIELDS.every((f) => close(c.values[f], values[f])));
    if (same) {
      if (score > same.score) Object.assign(same, { basis, score });
      return;
    }
    choices.push({ values, basis, score });
  };

  for (const q of X.qty) for (const r of X.rate) for (const a of X.amount) {
    if (r.repaired && a.repaired) continue;
    if (!productMatches(q.value, r.value, a.value)) continue;
    const cr = cellFromCandidate(r);
    const ca = cellFromCandidate(a);
    push({ qty: q.value, rate: r.value, amount: a.value }, { qty: 'read', rate: cr.basis, amount: ca.basis }, q.support + cr.support + ca.support);
  }
  for (const r of X.rate) for (const a of X.amount) {
    if (r.repaired && a.repaired) continue;
    const q = Math.round((a.value / r.value) * 100) / 100;
    if (!productMatches(q, r.value, a.value)) continue;
    const cq = impliedCell('qty', q, R.qty);
    if (!cq || cq.basis === 'read') continue;
    const cr = cellFromCandidate(r);
    const ca = cellFromCandidate(a);
    push({ qty: q, rate: r.value, amount: a.value }, { qty: cq.basis, rate: cr.basis, amount: ca.basis }, cq.support + cr.support + ca.support);
  }
  for (const q of R.qty) for (const a of R.amount) {
    const r = Math.round((a.value / q.value) * 100) / 100;
    if (!productMatches(q.value, r, a.value)) continue;
    const cr = impliedCell('rate', r, R.rate);
    if (!cr || cr.basis === 'read') continue;
    push({ qty: q.value, rate: r, amount: a.value }, { qty: 'read', rate: cr.basis, amount: 'read' }, q.support + a.support + cr.support);
  }
  for (const q of R.qty) for (const r of R.rate) {
    const a = Math.round(q.value * r.value * 100) / 100;
    const ca = impliedCell('amount', a, R.amount);
    if (!ca || ca.basis === 'read') continue;
    push({ qty: q.value, rate: r.value, amount: a }, { qty: 'read', rate: 'read', amount: ca.basis }, q.support + r.support + ca.support);
  }
  return choices.sort((x, y) => y.score - x.score);
}

const sortedReads = (reads: NumericRead[]) =>
  [...reads].sort((a, b) => Number(!!a.alternate) - Number(!!b.alternate) || b.confidence - a.confidence);

function describeReads(reads: NumericRead[]): string {
  const vals = [...new Set(reads.filter((r) => !r.alternate).map((r) => r.value))];
  return vals.length ? vals.join(' / ') : 'nothing';
}

/**
 * Builds the row from a chosen interpretation. `extraReasons` carries document-level evidence
 * (e.g. the choice was made to match the printed total).
 */
export function finalizeRow(reads: RowReads, choices: RowChoice[], chosen: RowChoice | null, extraReasons: string[] = []): ResolvedRow {
  const reasons: string[] = [];
  if (!chosen) {
    const pick = (f: NumericField): ResolvedCell => {
      const top = sortedReads(reads[f]).find((r) => !r.alternate) ?? sortedReads(reads[f])[0];
      return top
        ? { value: top.value, basis: 'conflict', reads: sortedReads(reads[f]) }
        : { value: null, basis: 'unreadable', reads: [] };
    };
    const row = { qty: pick('qty'), rate: pick('rate'), amount: pick('amount') };
    for (const f of FIELDS) if (row[f].basis === 'unreadable') reasons.push(`${f} unreadable`);
    if (!reasons.length) reasons.push('qty × rate ≠ amount for every reading');
    return { ...row, status: 'review', confidence: 0, reasons: [...reasons, ...extraReasons] };
  }
  const cell = (f: NumericField): ResolvedCell => ({ value: chosen.values[f], basis: chosen.basis[f], reads: sortedReads(reads[f]) });
  const row = { qty: cell('qty'), rate: cell('rate'), amount: cell('amount') };
  for (const f of FIELDS) {
    const b = chosen.basis[f];
    if (b === 'corrected') {
      reasons.push(`${f} read as ${describeReads(reads[f])}; ${chosen.values[f]} fits qty × rate = amount`);
    }
    if (b === 'derived') reasons.push(`${f} unreadable; ${chosen.values[f]} computed from the other two`);
  }
  // Do not turn a zero-confidence money reading into another monetary value
  // when the other money cell has no reading to support it. Keep the OCR evidence.
  for (const [target, source] of [['amount', 'rate'], ['rate', 'amount']] as const) {
    if (chosen.basis[target] !== 'derived' || reads[target].length > 0) continue;
    const supporting = reads[source].filter((r) => close(r.value, chosen.values[source]));
    if (supporting.length > 0 && supporting.every((r) => r.confidence <= 0)) {
      row[target] = { value: null, basis: 'unreadable', reads: sortedReads(reads[target]) };
      row[source] = { value: null, basis: 'unreadable', reads: sortedReads(reads[source]) };
      for (let i = reasons.length - 1; i >= 0; i--) {
        if (reasons[i]!.startsWith(`${target} unreadable;`)) reasons.splice(i, 1);
      }
      return {
        ...row,
        status: 'review',
        confidence: 0,
        reasons: [...reasons, 'rate and amount unreadable; enter them from the original document', ...extraReasons],
      };
    }
  }
  const allRead = FIELDS.every((f) => chosen.basis[f] === 'read');
  const runnerUp = choices.find((c) => c !== chosen && !FIELDS.every((f) => close(c.values[f], chosen.values[f])));
  const ambiguous = !!runnerUp && chosen.score - runnerUp.score < 0.15 && !extraReasons.length;
  if (ambiguous) {
    reasons.push(
      `ambiguous: ${chosen.values.qty} × ${chosen.values.rate} = ${chosen.values.amount} or ${runnerUp!.values.qty} × ${runnerUp!.values.rate} = ${runnerUp!.values.amount}`,
    );
  }
  const status = allRead && !ambiguous ? 'confirmed' : 'review';
  const confidence = Math.max(0, Math.min(1, chosen.score / 3));
  return { ...row, status, confidence: Math.round(confidence * 100) / 100, reasons: [...reasons, ...extraReasons] };
}

export function resolveRow(reads: RowReads): ResolvedRow {
  const choices = rowChoices(reads);
  return finalizeRow(reads, choices, choices[0] ?? null);
}

/**
 * Picks one interpretation per row so the amounts add up to the printed total, preferring the
 * highest combined score. Returns null when no combination matches (rows keep their own best).
 * Rows without any interpretation contribute their strongest amount reading, or block the check.
 */
export function reconcileWithTotal(
  rows: Array<{ reads: RowReads; choices: RowChoice[] }>,
  printedTotal: number,
  perRow = 6,
): Array<RowChoice | null> | null {
  const target = Math.round(printedTotal * 100);
  let states = new Map<number, { score: number; picks: Array<RowChoice | null> }>([[0, { score: 0, picks: [] }]]);
  for (const row of rows) {
    const options: Array<{ cents: number; score: number; pick: RowChoice | null }> = row.choices
      .slice(0, perRow)
      .map((c) => ({ cents: Math.round(c.values.amount * 100), score: c.score, pick: c }));
    if (!options.length) {
      const top = sortedReads(row.reads.amount).find((r) => !r.alternate);
      if (!top) return null;
      options.push({ cents: Math.round(top.value * 100), score: 0, pick: null });
    }
    const next = new Map<number, { score: number; picks: Array<RowChoice | null> }>();
    for (const [sum, st] of states) {
      for (const o of options) {
        const s = sum + o.cents;
        if (s > target) continue;
        const score = st.score + o.score;
        const prev = next.get(s);
        if (!prev || score > prev.score) next.set(s, { score, picks: [...st.picks, o.pick] });
      }
    }
    if (!next.size) return null;
    states = next;
  }
  return states.get(target)?.picks ?? null;
}
