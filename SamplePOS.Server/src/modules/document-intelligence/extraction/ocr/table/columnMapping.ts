/**
 * Where a table row sits inside one column. On a curved or sheared photo a row's values drift
 * vertically from column to column, so each column gets its own map yColumn = a + b·yRow, fitted to
 * the values actually found there. Columns with too few values borrow a map interpolated by x.
 */

export type ColumnMap = { a: number; b: number };
export const IDENTITY_MAP: ColumnMap = { a: 0, b: 1 };

export type ColumnFit = {
  map: ColumnMap;
  /** token index → row index */
  assignment: Map<number, number>;
  inliers: number;
  meanResidual: number;
};

const MIN_SLOPE = 0.85;
const MAX_SLOPE = 1.15;

export function project(map: ColumnMap, yRow: number): number {
  return map.a + map.b * yRow;
}

/** Each token to at most one row and each row to at most one token, nearest first, within tolerance. */
function assign(map: ColumnMap, rowYs: number[], tokenYs: number[], tol: number) {
  const pairs: Array<{ t: number; r: number; d: number }> = [];
  for (let t = 0; t < tokenYs.length; t++) {
    for (let r = 0; r < rowYs.length; r++) {
      const d = Math.abs(project(map, rowYs[r]!) - tokenYs[t]!);
      if (d <= tol) pairs.push({ t, r, d });
    }
  }
  pairs.sort((x, y) => x.d - y.d);
  const usedT = new Set<number>();
  const usedR = new Set<number>();
  const assignment = new Map<number, number>();
  let residual = 0;
  for (const p of pairs) {
    if (usedT.has(p.t) || usedR.has(p.r)) continue;
    usedT.add(p.t);
    usedR.add(p.r);
    assignment.set(p.t, p.r);
    residual += p.d;
  }
  return { assignment, residual };
}

function leastSquares(points: Array<[number, number]>): ColumnMap | null {
  const n = points.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of points) {
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < 1e-9) return null;
  const b = (n * sxy - sx * sy) / den;
  return { a: (sy - b * sx) / n, b };
}

/**
 * Robust fit: every pair of (row, token) correspondences proposes a map; the one explaining the
 * most tokens wins, then it is refined by least squares on its inliers.
 */
export function fitColumnMap(rowYs: number[], tokenYs: number[], pitch: number): ColumnFit | null {
  if (!rowYs.length || !tokenYs.length) return null;
  const tol = pitch * 0.3;
  const maxShift = pitch * 2.5;
  const mid = (rowYs[0]! + rowYs[rowYs.length - 1]!) / 2;
  let best: ColumnFit | null = null;

  const consider = (map: ColumnMap) => {
    if (map.b < MIN_SLOPE || map.b > MAX_SLOPE) return;
    if (Math.abs(project(map, mid) - mid) > maxShift) return;
    const { assignment, residual } = assign(map, rowYs, tokenYs, tol);
    const inliers = assignment.size;
    const meanResidual = inliers ? residual / inliers : Infinity;
    if (!best || inliers > best.inliers || (inliers === best.inliers && meanResidual < best.meanResidual)) {
      best = { map, assignment, inliers, meanResidual };
    }
  };

  for (let i = 0; i < rowYs.length; i++) {
    for (let j = 0; j < tokenYs.length; j++) {
      consider({ a: tokenYs[j]! - rowYs[i]!, b: 1 });
      for (let k = i + 1; k < rowYs.length; k++) {
        for (let l = j + 1; l < tokenYs.length; l++) {
          const b = (tokenYs[l]! - tokenYs[j]!) / (rowYs[k]! - rowYs[i]!);
          consider({ a: tokenYs[j]! - b * rowYs[i]!, b });
        }
      }
    }
  }
  if (!best) return null;
  const chosen: ColumnFit = best;
  const refined = leastSquares([...chosen.assignment].map(([t, r]) => [rowYs[r]!, tokenYs[t]!]));
  if (refined && refined.b >= MIN_SLOPE && refined.b <= MAX_SLOPE) {
    const again = assign(refined, rowYs, tokenYs, tol);
    if (again.assignment.size >= chosen.inliers) {
      return {
        map: refined,
        assignment: again.assignment,
        inliers: again.assignment.size,
        meanResidual: again.assignment.size ? again.residual / again.assignment.size : Infinity,
      };
    }
  }
  return chosen;
}

/** Map for a column at `x` from columns with their own fit, linear in x (extrapolated at the ends). */
export function interpolateMap(x: number, known: Array<{ x: number; map: ColumnMap }>): ColumnMap {
  if (!known.length) return IDENTITY_MAP;
  const sorted = [...known].sort((p, q) => p.x - q.x);
  if (sorted.length === 1) return sorted[0]!.map;
  let lo = sorted[0]!;
  let hi = sorted[1]!;
  for (let i = 0; i < sorted.length - 1; i++) {
    lo = sorted[i]!;
    hi = sorted[i + 1]!;
    if (x <= hi.x) break;
  }
  const t = (x - lo.x) / Math.max(1e-6, hi.x - lo.x);
  return { a: lo.map.a + t * (hi.map.a - lo.map.a), b: lo.map.b + t * (hi.map.b - lo.map.b) };
}
