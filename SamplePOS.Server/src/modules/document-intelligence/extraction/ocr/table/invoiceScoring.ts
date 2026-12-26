/**
 * Extraction lines scored against verified ground truth for a whole invoice: every business field,
 * whether each product row carries its own values, and whether a wrong value was presented as
 * settled (the failure that matters) or flagged for review.
 */
import type { DocIntelligenceExtractedLine } from '../../../../../../../shared/domain/documentIntelligenceSsot.js';
import { textSimilarity } from './tableScoring.js';

export type InvoiceTruthLine = {
  sl: number;
  page: number;
  description: string;
  batch: string | null;
  batchUncertain?: boolean;
  expiry: string | null;
  qty: number;
  unit: string | null;
  rate: number;
  discount: number | null;
  amount: number;
};

export type FieldName = 'description' | 'batch' | 'expiry' | 'qty' | 'unit' | 'rate' | 'discount' | 'amount';
const FIELDS: FieldName[] = ['description', 'batch', 'expiry', 'qty', 'unit', 'rate', 'discount', 'amount'];
/** Fields whose wrong value, if not flagged, would silently change stock or money. */
const MONEY_FIELDS: FieldName[] = ['qty', 'rate', 'amount'];

export type FieldOutcome = 'correct' | 'flagged-wrong' | 'missing' | 'wrong';
export type InvoiceRowScore = {
  truth: InvoiceTruthLine;
  line: number | null;
  similarity: number;
  fields: Record<FieldName, { shown: string | number | null; outcome: FieldOutcome }>;
  /** The line carries the qty/rate/amount of a different printed row. */
  valuesFromOtherRow: number | null;
};

export type InvoiceScore = {
  rows: InvoiceRowScore[];
  accounted: number;
  missing: number[];
  /** Extracted lines matched to no printed row (batch/expiry/total lines taken as products land here). */
  spurious: Array<{ index: number; description: string }>;
  perField: Record<FieldName, { correct: number; flaggedWrong: number; missing: number; wrong: number }>;
  /** Rows whose qty, rate and amount are all exactly right. */
  moneyRowsCorrect: number;
  /** Rows carrying another printed row's values. */
  misassociated: number;
  /** Wrong qty/rate/amount presented as settled (not flagged): must be zero. */
  silentMoneyErrors: Array<{ sl: number; field: FieldName; shown: string | number | null; truth: string | number | null }>;
  orderPreserved: boolean;
  /** Every matched line sits on the page its printed row is on. */
  pagesInOrder: boolean;
  /** Rows whose description reads close to the printed one (OCR noise, same product). */
  descriptionClose: number;
};

const normCode = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const normUnit = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z]/g, '') || null;
const MATCH_FLOOR = 0.45;
const DESCRIPTION_CLOSE = 0.8;

function fieldStatus(line: DocIntelligenceExtractedLine, field: string): string | null {
  const path = new RegExp(`^lines\\.\\d+\\.${field}$`);
  return line.provenance?.find((p) => path.test(p.fieldPath ?? ''))?.validationStatus ?? null;
}

function lineFlagged(line: DocIntelligenceExtractedLine): boolean {
  const photo = (line.raw as { photoTable?: { status?: string } } | undefined)?.photoTable;
  return photo?.status === 'review';
}

/** Ordered alignment of extracted lines to printed rows maximising description similarity. */
function align(lines: DocIntelligenceExtractedLine[], truth: InvoiceTruthLine[]): Array<number | null> {
  const n = lines.length;
  const m = truth.length;
  const sim = lines.map((l) => truth.map((t) => textSimilarity(l.description ?? '', t.description)));
  const dp = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = sim[i - 1]![j - 1]!;
      dp[i]![j] = Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!, s >= MATCH_FLOOR ? dp[i - 1]![j - 1]! + s : -Infinity);
    }
  }
  const out: Array<number | null> = Array(m).fill(null);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const s = sim[i - 1]![j - 1]!;
    if (s >= MATCH_FLOOR && dp[i]![j] === dp[i - 1]![j - 1]! + s) {
      out[j - 1] = i - 1;
      i--;
      j--;
    } else if (dp[i]![j] === dp[i - 1]![j]) i--;
    else j--;
  }
  return out;
}

export function scoreInvoice(lines: DocIntelligenceExtractedLine[], truth: InvoiceTruthLine[]): InvoiceScore {
  const match = align(lines, truth);
  const perField = Object.fromEntries(FIELDS.map((f) => [f, { correct: 0, flaggedWrong: 0, missing: 0, wrong: 0 }])) as InvoiceScore['perField'];
  const silentMoneyErrors: InvoiceScore['silentMoneyErrors'] = [];
  let moneyRowsCorrect = 0;
  let misassociated = 0;
  const rows: InvoiceRowScore[] = truth.map((t, ti) => {
    const li = match[ti];
    const line = li == null ? null : lines[li]!;
    const lot = line?.proposedLots?.[0];
    const shown: Record<FieldName, string | number | null> = {
      description: line?.description ?? null,
      batch: lot?.batchNumber ?? null,
      expiry: lot?.expiryDate ?? null,
      qty: line?.quantity ?? null,
      unit: line?.uom ?? null,
      rate: line?.unitPrice ?? null,
      discount: line?.discount ?? null,
      amount: line?.lineTotal ?? null,
    };
    const right: Record<FieldName, boolean> = {
      description: !!line && textSimilarity(line.description ?? '', t.description) === 1,
      batch: !!t.batch && normCode(lot?.batchNumber) === normCode(t.batch),
      expiry: !!t.expiry && lot?.expiryDate === t.expiry,
      qty: line?.quantity === t.qty,
      unit: normUnit(line?.uom) === normUnit(t.unit),
      rate: line?.unitPrice === t.rate,
      discount: (line?.discount ?? 0) === (t.discount ?? 0),
      amount: line?.lineTotal === t.amount,
    };
    const flaggedField = (f: FieldName): boolean => {
      if (!line) return false;
      if (f === 'batch' || f === 'expiry') return !!lot && lot.reviewStatus !== 'EXTRACTED' && lot.reviewStatus !== 'CONFIRMED';
      const key = { description: 'description', qty: 'quantity', unit: 'uom', rate: 'unitPrice', discount: 'discount', amount: 'lineTotal' }[f];
      const status = fieldStatus(line, key);
      return status === 'WARNED' || status === 'MISSING' || (status == null && lineFlagged(line));
    };
    const fields = {} as InvoiceRowScore['fields'];
    for (const f of FIELDS) {
      const empty = shown[f] == null || shown[f] === '';
      const outcome: FieldOutcome = right[f] ? 'correct' : empty ? 'missing' : flaggedField(f) ? 'flagged-wrong' : 'wrong';
      fields[f] = { shown: shown[f], outcome };
      perField[f][outcome === 'correct' ? 'correct' : outcome === 'missing' ? 'missing' : outcome === 'flagged-wrong' ? 'flaggedWrong' : 'wrong']++;
      if (MONEY_FIELDS.includes(f) && outcome === 'wrong') silentMoneyErrors.push({ sl: t.sl, field: f, shown: shown[f], truth: t[f] as number });
    }
    if (right.qty && right.rate && right.amount) moneyRowsCorrect++;
    let valuesFromOtherRow: number | null = null;
    if (line && !right.amount && line.lineTotal != null) {
      const other = truth.find((o) => o !== t && o.amount === line.lineTotal && (line.quantity == null || o.qty === line.quantity));
      if (other) valuesFromOtherRow = other.sl;
    }
    if (valuesFromOtherRow != null) misassociated++;
    return { truth: t, line: li ?? null, similarity: line ? textSimilarity(line.description ?? '', t.description) : 0, fields, valuesFromOtherRow };
  });
  const used = new Set(match.filter((x): x is number => x != null));
  const matchedIdx = match.filter((x): x is number => x != null);
  const pageOf = (l: DocIntelligenceExtractedLine) => (l.raw as { photoTable?: { page?: number } } | undefined)?.photoTable?.page ?? null;
  const descriptionClose = rows.filter((r) => r.similarity >= DESCRIPTION_CLOSE).length;
  return {
    rows,
    accounted: used.size,
    missing: rows.filter((r) => r.line == null).map((r) => r.truth.sl),
    spurious: lines.flatMap((l, i) => (used.has(i) ? [] : [{ index: i + 1, description: l.description ?? '' }])),
    perField,
    moneyRowsCorrect,
    misassociated,
    silentMoneyErrors,
    orderPreserved: matchedIdx.every((v, k) => k === 0 || v > matchedIdx[k - 1]!),
    pagesInOrder: rows.every((r) => r.line == null || pageOf(lines[r.line]!) == null || pageOf(lines[r.line]!) === r.truth.page),
    descriptionClose,
  };
}

export function formatInvoiceScore(s: InvoiceScore, total: { printed: number | null; truth: number }): string {
  const pf = (f: FieldName) => `${f} ${s.perField[f].correct}/${s.rows.length} (flagged-wrong ${s.perField[f].flaggedWrong}, missing ${s.perField[f].missing}, wrong ${s.perField[f].wrong})`;
  return [
    `rows accounted ${s.accounted}/${s.rows.length}; missing [${s.missing.join(', ')}]; spurious ${s.spurious.length}`,
    ...FIELDS.map(pf),
    `description close (≥${DESCRIPTION_CLOSE}) ${s.descriptionClose}/${s.rows.length}`,
    `qty+rate+amount all right ${s.moneyRowsCorrect}/${s.rows.length}; rows carrying another row's values ${s.misassociated}; silent money errors ${s.silentMoneyErrors.length}`,
    `order preserved ${s.orderPreserved}; pages in order ${s.pagesInOrder}; total ${total.printed} vs ${total.truth}`,
  ].join('\n');
}
