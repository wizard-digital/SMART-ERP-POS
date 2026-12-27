/**
 * Line and mark analysis of a prepared page, and the recognition-only variant built from it. The
 * prepared page and the original photograph are never altered; the variant exists only to be read
 * and compared.
 *
 * Line-like ink is classified rather than erased blindly: a printed rule is long, smooth and runs
 * between text lines; a handwritten stroke crosses printed characters, wobbles or is short; an
 * underline sits just under a word; a signature is a large looped ink blob outside the table body.
 */
import { withMats, type CV } from './opencvRuntime.js';
import { grayMatToPng, matFromImageBuffer } from './imageGeometry.js';
import type { OcrBox, OcrWord } from './ocrWords.js';

export type MarkKind = 'printed-rule' | 'handwritten-stroke' | 'underline' | 'signature' | 'handwritten-annotation';

export type Mark = {
  id: string;
  kind: MarkKind;
  /** Prepared-page pixels. */
  box: OcrBox;
  /** Centre line, prepared-page pixels, left to right. */
  path: Array<{ x: number; y: number }>;
  length: number;
  angleDeg: number;
  /** RMS distance (px) of the centre line from a smooth curve; ruled lines are near 0. */
  wobble: number;
  /** Share of the centre line passing through the middle of printed words. */
  textCrossing: number;
  why: string;
};

export type StrokeAnalysis = {
  marks: Mark[];
  roi: OcrBox;
  /** Recognition-only page with line-like ink inpainted inside the table region; built on first use. */
  suppressedPng: () => Promise<Buffer>;
  stats: { strokePixels: number; inkPixels: number };
};

export type StrokeAnalysisInput = {
  /** Letter height (prepared-page px). */
  textHeight: number;
  /** Table region; nothing outside it is analysed or altered. */
  roi: OcrBox;
  words: OcrWord[];
  /** Width of the table (header serial/description to amount), px. */
  tableWidth: number;
  /** Item rows lie between these; marks below `bodyBottom` are outside the item rows. */
  bodyTop: number;
  bodyBottom: number;
};

/** A straight line kernel of `length` px at `angleDeg` (0 = horizontal). */
function lineKernel(cv: CV, length: number, angleDeg: number): CV {
  const rad = (angleDeg * Math.PI) / 180;
  const w = Math.max(1, Math.round(Math.abs(Math.cos(rad)) * length));
  const h = Math.max(1, Math.round(Math.abs(Math.sin(rad)) * length));
  const k = cv.Mat.zeros(h, w, cv.CV_8U);
  const y0 = angleDeg >= 0 ? 0 : h - 1;
  const y1 = angleDeg >= 0 ? h - 1 : 0;
  cv.line(k, new cv.Point(0, y0), new cv.Point(w - 1, y1), new cv.Scalar(1), 1);
  return k;
}

/**
 * Morphological opening of a binary image by thin line kernels, united across all kernels.
 * Only ink pixels are visited; OpenCV's general morphology scans the whole bounding box of each
 * diagonal kernel, which is slow on enlarged photographs.
 */
export function openLineKernels(ink: CV, lines: CV, kernels: CV[]): void {
  const w: number = ink.cols;
  const h: number = ink.rows;
  const src = ink.data as Uint8Array;
  const out = lines.data as Uint8Array;
  let inkCount = 0;
  for (let i = 0; i < w * h; i++) if (src[i]) inkCount++;
  const pixels = new Int32Array(inkCount);
  for (let i = 0, j = 0; i < w * h; i++) if (src[i]) pixels[j++] = i;
  let eroded = new Int32Array(Math.min(inkCount, 4096));

  for (const k of kernels) {
    const ax = Math.floor(k.cols / 2);
    const ay = Math.floor(k.rows / 2);
    const pts: Array<[number, number]> = [];
    const kd = k.data as Uint8Array;
    for (let y = 0; y < k.rows; y++) {
      for (let x = 0; x < k.cols; x++) if (kd[y * k.cols + x]) pts.push([x - ax, y - ay]);
    }
    // Check distant points first: most ink pixels do not belong to a long line.
    const order: Array<[number, number]> = [];
    const seen = new Set<number>();
    const add = (i: number) => {
      if (i >= 0 && i < pts.length && !seen.has(i)) {
        seen.add(i);
        order.push(pts[i]!);
      }
    };
    add(0);
    add(pts.length - 1);
    add(Math.floor(pts.length / 2));
    for (const s of [8, 4, 2]) {
      for (let j = 1; j < s; j += 2) add(Math.floor((j * pts.length) / s));
    }
    for (let i = 0; i < pts.length; i++) add(i);
    const dx = Int32Array.from(order, (p) => p[0]);
    const dy = Int32Array.from(order, (p) => p[1]);
    const off = Int32Array.from(order, (p) => p[1] * w + p[0]);
    const n = order.length;
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    let count = 0;
    for (let j = 0; j < pixels.length; j++) {
      const i = pixels[j]!;
      const y = (i / w) | 0;
      const x = i - y * w;
      let ok = true;
      if (x + minX >= 0 && x + maxX < w && y + minY >= 0 && y + maxY < h) {
        for (let q = 0; q < n; q++) {
          if (!src[i + off[q]!]) {
            ok = false;
            break;
          }
        }
      } else {
        // Outside the image, erosion ignores the missing pixels (OpenCV's default border).
        for (let q = 0; q < n; q++) {
          const xx = x + dx[q]!;
          const yy = y + dy[q]!;
          if (xx >= 0 && xx < w && yy >= 0 && yy < h && !src[yy * w + xx]) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        if (count === eroded.length) {
          const grown = new Int32Array(Math.min(pixels.length, Math.max(1, eroded.length * 2)));
          grown.set(eroded);
          eroded = grown;
        }
        eroded[count++] = i;
      }
    }
    // Dilation restores each eroded pixel in the opposite direction of the erosion offsets.
    for (let j = 0; j < count; j++) {
      const i = eroded[j]!;
      const y = (i / w) | 0;
      const x = i - y * w;
      if (x - maxX >= 0 && x - minX < w && y - maxY >= 0 && y - minY < h) {
        for (let q = 0; q < n; q++) out[i - off[q]!] = 255;
      } else {
        for (let q = 0; q < n; q++) {
          const xx = x - dx[q]!;
          const yy = y - dy[q]!;
          if (xx >= 0 && xx < w && yy >= 0 && yy < h) out[yy * w + xx] = 255;
        }
      }
    }
  }
}

function clampRoi(roi: OcrBox, cols: number, rows: number) {
  const x0 = Math.max(0, Math.floor(roi.x0));
  const y0 = Math.max(0, Math.floor(roi.y0));
  const x1 = Math.min(cols, Math.ceil(roi.x1));
  const y1 = Math.min(rows, Math.ceil(roi.y1));
  return { x0, y0, x1, y1, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/** Least-squares quadratic through the samples; returns the RMS residual. */
function quadraticWobble(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 4) return 0;
  const mx = (xs[0]! + xs[n - 1]!) / 2;
  const sx = Math.max(1, (xs[n - 1]! - xs[0]!) / 2);
  const u = xs.map((x) => (x - mx) / sx);
  const S = [0, 0, 0, 0, 0];
  const T = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    let p = 1;
    for (let k = 0; k < 5; k++) {
      S[k]! += p;
      if (k < 3) T[k]! += p * ys[i]!;
      p *= u[i]!;
    }
  }
  const A = [
    [S[0]!, S[1]!, S[2]!],
    [S[1]!, S[2]!, S[3]!],
    [S[2]!, S[3]!, S[4]!],
  ];
  const det = (m: number[][]) =>
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
    m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
    m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
  const D = det(A);
  if (Math.abs(D) < 1e-9) return 0;
  const coef = [0, 1, 2].map((c) => det(A.map((row, r) => row.map((v, k) => (k === c ? T[r]! : v)))) / D);
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const f = coef[0]! + coef[1]! * u[i]! + coef[2]! * u[i]! * u[i]!;
    ss += (ys[i]! - f) ** 2;
  }
  return Math.sqrt(ss / n);
}

type Component = { left: number; top: number; width: number; height: number; area: number };

function componentStats(cv: CV, bin: CV, track: <M extends { delete(): void }>(m: M) => M) {
  const labels = track(new cv.Mat());
  const stats = track(new cv.Mat());
  const centroids = track(new cv.Mat());
  const n = cv.connectedComponentsWithStats(bin, labels, stats, centroids, 8, cv.CV_32S);
  const comps: Component[] = [];
  const s = stats.data32S as Int32Array;
  for (let i = 0; i < n; i++) {
    comps.push({ left: s[i * 5]!, top: s[i * 5 + 1]!, width: s[i * 5 + 2]!, height: s[i * 5 + 3]!, area: s[i * 5 + 4]! });
  }
  return { labels: labels.data32S as Int32Array, comps };
}

const isTextWord = (w: OcrWord) => /[A-Za-z0-9]/.test(w.text);

type Piece = { xs: number[]; ys: number[]; box: OcrBox };

function unionBox(boxes: OcrBox[]): OcrBox {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

/** Straight-line fit y = a + b·x. */
function fitLine(xs: number[], ys: number[]): { a: number; b: number } {
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  const b = sxx > 0 ? sxy / sxx : 0;
  return { a: my - b * mx, b };
}

/**
 * Joins pieces that continue one another: the next piece starts within a short gap after the chain
 * ends, on the chain's own line, at nearly the same angle.
 */
function chainCollinear(pieces: Piece[], textH: number): Piece[][] {
  const sorted = [...pieces].sort((a, b) => a.box.x0 - b.box.x0);
  const chains: Array<{ pieces: Piece[]; fit: { a: number; b: number }; x1: number }> = [];
  for (const p of sorted) {
    const own = fitLine(p.xs, p.ys);
    let best: (typeof chains)[number] | null = null;
    let bestDy = Infinity;
    for (const c of chains) {
      const gap = p.box.x0 - c.x1;
      if (gap < -textH * 0.5 || gap > textH * 4) continue;
      const dy = Math.abs(c.fit.a + c.fit.b * p.xs[0]! - p.ys[0]!);
      const dAngle = Math.abs(Math.atan(c.fit.b) - Math.atan(own.b)) * (180 / Math.PI);
      if (dy > textH * 0.35 || dAngle > 2.5) continue;
      if (dy < bestDy) {
        best = c;
        bestDy = dy;
      }
    }
    if (best) {
      best.pieces.push(p);
      best.fit = fitLine(
        best.pieces.flatMap((q) => q.xs),
        best.pieces.flatMap((q) => q.ys),
      );
      best.x1 = Math.max(best.x1, p.box.x1);
    } else chains.push({ pieces: [p], fit: own, x1: p.box.x1 });
  }
  return chains.map((c) => c.pieces);
}

type LineFeatures = { len: number; slope: number; wobble: number; textCrossing: number; underShare: number };

function lineFeatures(xs: number[], ys: number[], words: OcrWord[], textH: number): LineFeatures {
  const n = xs.length;
  const { b } = fitLine(xs, ys);
  const len = Math.hypot(xs[n - 1]! - xs[0]!, (xs[n - 1]! - xs[0]!) * b);
  let inText = 0;
  let underWord = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i]!;
    const y = ys[i]!;
    let crossing = false;
    let under = false;
    for (const w of words) {
      if (x < w.box.x0 || x > w.box.x1) continue;
      const h = w.box.y1 - w.box.y0;
      if (y >= w.box.y0 + h * 0.25 && y <= w.box.y1 - h * 0.25) crossing = true;
      else if (y > w.box.y1 - h * 0.25 && y <= w.box.y1 + textH * 0.5) under = true;
    }
    if (crossing) inText++;
    else if (under) underWord++;
  }
  return { len, slope: b, wobble: quadraticWobble(xs, ys), textCrossing: inText / n, underShare: underWord / n };
}

function toMark(kind: MarkKind, box: OcrBox, xs: number[], ys: number[], f: LineFeatures, why: string): Mark {
  const n = xs.length;
  const every = Math.max(1, Math.floor(n / 24));
  const path: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < n; i += every) path.push({ x: xs[i]!, y: Math.round(ys[i]! * 10) / 10 });
  if (path[path.length - 1]!.x !== xs[n - 1]) path.push({ x: xs[n - 1]!, y: Math.round(ys[n - 1]! * 10) / 10 });
  return {
    id: '',
    kind,
    box,
    path,
    length: Math.round(f.len),
    angleDeg: Math.round(((Math.atan(f.slope) * 180) / Math.PI) * 10) / 10,
    wobble: Math.round(f.wobble * 10) / 10,
    textCrossing: Math.round(f.textCrossing * 100) / 100,
    why,
  };
}

export async function analyseStrokes(png: Buffer, input: StrokeAnalysisInput): Promise<StrokeAnalysis> {
  const loaded = await matFromImageBuffer(png);
  const textH = Math.max(6, input.textHeight);
  const words = input.words.filter(isTextWord);

  const result = await withMats(async (cv, track) => {
    const gray = track(loaded.gray);
    const r = clampRoi(input.roi, gray.cols, gray.rows);
    const roiGray = track(gray.roi(new cv.Rect(r.x0, r.y0, r.w, r.h)));

    const ink = track(new cv.Mat());
    const block = Math.max(15, Math.round(textH * 1.5)) | 1;
    cv.adaptiveThreshold(roiGray, ink, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, block, 15);

    // Long thin runs at angles a pen stroke or a ruled line takes; printed letters are shorter.
    const length = Math.max(20, Math.round(textH * 2.2));
    const lines = track(cv.Mat.zeros(r.h, r.w, cv.CV_8U));
    const kernels = [-12, -8, -4, 0, 4, 8, 12].map((angle) => track(lineKernel(cv, length, angle)));
    openLineKernels(ink, lines, kernels);

    // Each line-like component as a centre line sampled across its width.
    const lineComps = componentStats(cv, lines, track);
    const step = Math.max(1, Math.round(textH / 10));
    const pieces: Piece[] = [];
    for (let id = 1; id < lineComps.comps.length; id++) {
      const c = lineComps.comps[id]!;
      if (c.width < textH * 1.5) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let x = c.left; x < c.left + c.width; x += step) {
        let sum = 0;
        let cnt = 0;
        for (let y = c.top; y < c.top + c.height; y++) {
          if (lineComps.labels[y * r.w + x] === id) {
            sum += y;
            cnt++;
          }
        }
        if (cnt) {
          xs.push(x + r.x0);
          ys.push(sum / cnt + r.y0);
        }
      }
      if (xs.length < 4) continue;
      pieces.push({ xs, ys, box: { x0: c.left + r.x0, y0: c.top + r.y0, x1: c.left + c.width + r.x0, y1: c.top + c.height + r.y0 } });
    }

    // A faint ruled line breaks into collinear pieces; join them before judging its length.
    const chains = chainCollinear(pieces, textH);
    const marks: Mark[] = [];
    for (const chain of chains) {
      const xs = chain.flatMap((p) => p.xs);
      const ys = chain.flatMap((p) => p.ys);
      const f = lineFeatures(xs, ys, words, textH);
      const spans = f.len / input.tableWidth;
      const ruleLike = f.wobble <= Math.max(2.5, textH * 0.1);
      if ((spans >= 0.8 && ruleLike) || (spans >= 0.45 && ruleLike && f.textCrossing <= 0.15)) {
        marks.push(toMark('printed-rule', unionBox(chain.map((p) => p.box)), xs, ys, f, `smooth line across ${Math.round(spans * 100)}% of the table`));
        continue;
      }
      for (const p of chain) {
        const g = lineFeatures(p.xs, p.ys, words, textH);
        const share = g.len / input.tableWidth;
        if (g.underShare >= 0.6 && g.textCrossing <= 0.25) {
          marks.push(toMark('underline', p.box, p.xs, p.ys, g, 'runs just under printed words'));
        } else {
          const why =
            g.textCrossing > 0.15
              ? `crosses printed text (${Math.round(g.textCrossing * 100)}% of its length)`
              : `short line (${Math.round(share * 100)}% of the table width)`;
          marks.push(toMark('handwritten-stroke', p.box, p.xs, p.ys, g, why));
        }
      }
    }

    // Large looped ink that is not a line: signatures below the items, annotations among them.
    // Line ink is removed first so a rule through a signature does not hide it.
    const grownLines = track(new cv.Mat());
    cv.dilate(lines, grownLines, track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5))));
    const loops = track(new cv.Mat());
    cv.subtract(ink, grownLines, loops);
    const loopComps = componentStats(cv, loops, track);
    const blobs: OcrBox[] = [];
    for (let id = 1; id < loopComps.comps.length; id++) {
      const c = loopComps.comps[id]!;
      // Bigger than a printed letter in both directions.
      if (c.width < textH * 1.0 || c.height < textH * 1.6) continue;
      blobs.push({ x0: c.left + r.x0, y0: c.top + r.y0, x1: c.left + c.width + r.x0, y1: c.top + c.height + r.y0 });
    }
    const reach = textH * 2.5;
    const near = (a: OcrBox, b: OcrBox) =>
      a.x0 - reach <= b.x1 && b.x0 - reach <= a.x1 && a.y0 - reach <= b.y1 && b.y0 - reach <= a.y1;
    let merged: OcrBox[] = blobs.map((b) => ({ ...b }));
    for (let changed = true; changed; ) {
      changed = false;
      const next: OcrBox[] = [];
      for (const b of merged) {
        const hit = next.find((m) => near(m, b));
        if (hit) {
          Object.assign(hit, unionBox([hit, b]));
          changed = true;
        } else next.push({ ...b });
      }
      merged = next;
    }
    merged = merged.filter((b) => b.x1 - b.x0 >= textH * 2.5 && b.y1 - b.y0 >= textH * 2.5);
    for (const b of merged) {
      const below = (b.y0 + b.y1) / 2 > input.bodyBottom;
      marks.push({
        id: '',
        kind: below ? 'signature' : 'handwritten-annotation',
        box: b,
        path: [
          { x: b.x0, y: (b.y0 + b.y1) / 2 },
          { x: b.x1, y: (b.y0 + b.y1) / 2 },
        ],
        length: Math.round(b.x1 - b.x0),
        angleDeg: 0,
        wobble: 0,
        textCrossing: 0,
        why: below ? 'large looped handwriting below the item rows' : 'large looped handwriting among the item rows',
      });
    }
    // A signature's flatter strokes read as line pieces; below the item rows, those touching it are part of it.
    const signatures = marks.filter((m) => m.kind === 'signature');
    const absorbed = new Set<Mark>();
    for (let grew = signatures.length > 0; grew; ) {
      grew = false;
      for (const m of marks) {
        if (m.kind !== 'handwritten-stroke' || absorbed.has(m) || m.box.y0 <= input.bodyBottom) continue;
        const sig = signatures.find((s) => near(s.box, m.box));
        if (!sig) continue;
        sig.box = unionBox([sig.box, m.box]);
        absorbed.add(m);
        grew = true;
      }
    }
    for (const sig of signatures) {
      const y = (sig.box.y0 + sig.box.y1) / 2;
      sig.path = [
        { x: sig.box.x0, y },
        { x: sig.box.x1, y },
      ];
      sig.length = Math.round(sig.box.x1 - sig.box.x0);
    }
    if (absorbed.size) marks.splice(0, marks.length, ...marks.filter((m) => !absorbed.has(m)));
    marks.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
    marks.forEach((m, i) => (m.id = `m${i + 1}`));

    const grow = track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5)));
    cv.dilate(lines, lines, grow);
    return {
      marks,
      roi: { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 },
      mask: new Uint8Array(lines.data as Uint8Array),
      maskSize: { w: r.w, h: r.h },
      stats: { strokePixels: cv.countNonZero(lines), inkPixels: cv.countNonZero(ink) },
    };
  });

  let suppressed: Promise<Buffer> | null = null;
  const suppressedPng = () => {
    suppressed ??= (async () => {
      const page = await matFromImageBuffer(png);
      return withMats(async (cv, track) => {
        const gray = track(page.gray);
        const { x0, y0 } = result.roi;
        const { w, h } = result.maskSize;
        const rect = new cv.Rect(x0, y0, w, h);
        const roiGray = track(gray.roi(rect));
        const mask = track(new cv.Mat(h, w, cv.CV_8U));
        (mask.data as Uint8Array).set(result.mask);
        const out = track(new cv.Mat());
        cv.inpaint(roiGray, mask, out, 3, cv.INPAINT_TELEA);
        out.copyTo(roiGray);
        return grayMatToPng(cv, gray);
      });
    })();
    return suppressed;
  };

  return { marks: result.marks, roi: result.roi, suppressedPng, stats: result.stats };
}
