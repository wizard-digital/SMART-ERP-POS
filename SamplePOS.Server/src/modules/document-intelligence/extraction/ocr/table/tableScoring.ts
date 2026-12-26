/**
 * Scores a table reconstruction against manually verified ground truth.
 *
 *   correct    – row confirmed and the value matches
 *   uncertain  – row sent to review (whatever value it shows; the operator decides)
 *   unreadable – no value
 *   incorrect  – row confirmed with a wrong value: a failure
 *
 * Rows are aligned by description in reading order. A ground-truth row with no extracted row is
 * missing; an extracted row with no ground-truth row (a signature, a foreign sheet) is spurious.
 * Both are failures, as is any incorrect cell.
 */
import type { ReconstructedLine } from './tableReconstruct.js';

export type GroundTruthLine = { description: string; qty: number; rate: number; amount: number };
export type CellOutcome = 'correct' | 'uncertain' | 'unreadable' | 'incorrect';
export type RowScore = {
  truth: GroundTruthLine;
  line: number | null;
  descriptionSimilarity: number;
  cells: Record<'qty' | 'rate' | 'amount', { outcome: CellOutcome; shown: number | null; truth: number }>;
};
export type TableScore = {
  rows: RowScore[];
  spurious: number[];
  missing: number;
  counts: Record<CellOutcome, number>;
  /** Shown value equals the truth, whatever the row status. */
  valuesRight: number;
  rowsFullyCorrect: number;
  failed: boolean;
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function textSimilarity(a: string, b: string): number {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  const d = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array<number>(y.length).fill(0)]);
  for (let j = 1; j <= y.length; j++) d[0]![j] = j;
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
  }
  return 1 - d[x.length]![y.length]! / Math.max(x.length, y.length);
}

/** Order-preserving alignment maximising description similarity (pairs below `min` never match). */
function align(truth: GroundTruthLine[], lines: ReconstructedLine[], min = 0.35): Array<number | null> {
  const n = truth.length;
  const m = lines.length;
  const sim = truth.map((t) => lines.map((l) => textSimilarity(t.description, l.description.text)));
  const S = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const s = sim[i - 1]![j - 1]!;
      S[i]![j] = Math.max(S[i - 1]![j]!, S[i]![j - 1]!, s >= min ? S[i - 1]![j - 1]! + s : -Infinity);
    }
  }
  const out = Array<number | null>(n).fill(null);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const s = sim[i - 1]![j - 1]!;
    if (s >= min && S[i]![j] === S[i - 1]![j - 1]! + s) {
      out[i - 1] = j - 1;
      i--;
      j--;
    } else if (S[i]![j] === S[i - 1]![j]) i--;
    else j--;
  }
  return out;
}

export function scoreTable(lines: ReconstructedLine[], truth: GroundTruthLine[]): TableScore {
  const map = align(truth, lines);
  const counts: Record<CellOutcome, number> = { correct: 0, uncertain: 0, unreadable: 0, incorrect: 0 };
  let valuesRight = 0;
  let rowsFullyCorrect = 0;
  const rows: RowScore[] = truth.map((t, i) => {
    const li = map[i];
    const line = li == null ? null : lines[li]!;
    const cells = {} as RowScore['cells'];
    for (const f of ['qty', 'rate', 'amount'] as const) {
      const shown = line ? line[f].value : null;
      const right = shown != null && Math.abs(shown - t[f]) < 0.005;
      if (right) valuesRight++;
      const outcome: CellOutcome =
        shown == null ? 'unreadable' : line!.status === 'review' ? 'uncertain' : right ? 'correct' : 'incorrect';
      counts[outcome]++;
      cells[f] = { outcome, shown, truth: t[f] };
    }
    if (Object.values(cells).every((c) => c.outcome === 'correct')) rowsFullyCorrect++;
    return { truth: t, line: line ? line.index : null, descriptionSimilarity: line ? textSimilarity(t.description, line.description.text) : 0, cells };
  });
  const used = new Set(map.filter((x): x is number => x != null));
  const spurious = lines.map((l, i) => (used.has(i) ? -1 : l.index)).filter((x) => x >= 0);
  const missing = map.filter((x) => x == null).length;
  return {
    rows,
    spurious,
    missing,
    counts,
    valuesRight,
    rowsFullyCorrect,
    failed: counts.incorrect > 0 || spurious.length > 0 || missing > 0,
  };
}
