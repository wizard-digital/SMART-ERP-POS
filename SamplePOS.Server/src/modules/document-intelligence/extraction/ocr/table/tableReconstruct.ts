/**
 * Line-item table reconstruction from a prepared photo page.
 *
 * 1. Two full-page OCR passes give word boxes; the header row gives the columns.
 * 2. Description lines between the header and the totals line anchor the rows.
 * 3. Each numeric column gets its own row map (photos curve and shear), fitted to the values found.
 * 4. Line-like ink in the table is classified (printed rule, handwritten stroke, underline,
 *    signature); every cell records the marks that cross it.
 * 5. Every cell is re-read from a crop of the enhanced page. Rows the readings do not settle, and
 *    descriptions crossed by a stroke, are read again with line-like ink suppressed.
 * 6. qty × rate = amount and the printed total resolve the readings; anything unresolved is review.
 *
 * Every value carries its readings, the region it came from on the prepared page and the same region
 * on the original photograph.
 */
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas';
import { applyHomography } from '../geometry/homography.js';
import { boxToOriginal, type PreparedPage } from '../geometry/imageGeometry.js';
import { OCR_ENGINE_ID, OCR_ENGINE_VERSION, ocrWordConcurrency, recognizeWords, wordsToText, type OcrBox, type OcrWord } from '../geometry/ocrWords.js';
import { analyseStrokes, type Mark } from '../geometry/imageVariants.js';
import { fitColumnMap, IDENTITY_MAP, interpolateMap, project, type ColumnMap } from './columnMapping.js';
import { resolveBatch, resolveExpiry, resolveUnit, type AttributeRead, type AttributeValue, type ExpiryValue } from './itemAttributes.js';
import { toReads, type NumericRead } from './numberReads.js';
import { finalizeRow, productMatches, reconcileWithTotal, rowChoices, type ResolvedCell, type RowReads } from './rowResolution.js';
import {
  bandTokens,
  cleanDescription,
  columnBands,
  descriptionLines,
  findFooterY,
  findHeader,
  hasAttributeLabel,
  inferHeader,
  rowPitch,
  similarity,
  totalLines,
  NUMERIC_COLUMNS,
  type ColumnBand,
  type NumericColumn,
} from './tableLayout.js';

export type Point = { x: number; y: number };
export type Region = { box: OcrBox; originalPolygon: Point[] };

export type DescriptionCandidate = { text: string; confidence: number; source: string };
/** `marks`: ids of handwritten marks crossing the cell. */
export type ReconstructedCell = ResolvedCell & Region & { marks: string[] };
export type ReconstructedLine = {
  index: number;
  description: { text: string; candidates: DescriptionCandidate[]; marks: string[] } & Region;
  qty: ReconstructedCell;
  rate: ReconstructedCell;
  amount: ReconstructedCell;
  /** Unit of measure as printed ("per" column / after the quantity). */
  unit: (AttributeValue & Region) | null;
  /** Batch and expiry printed under the item; `agreed` when independent readings match. */
  lot: { batch: (AttributeValue & Region) | null; expiry: (ExpiryValue & Region) | null } | null;
  status: 'confirmed' | 'review';
  confidence: number;
  reasons: string[];
  /** Evidence that does not by itself need review (a tick through a value that was still read). */
  notes: string[];
};

export type ReconstructedMark = Mark & { originalPath: Point[]; originalPolygon: Point[] };

export type TableReconstruction = {
  engine: string;
  engineVersion: string;
  lines: ReconstructedLine[];
  total: { printed: number | null; sumOfLines: number; matches: boolean; reads: NumericRead[] };
  columns: Array<{ kind: string; x0: number; x1: number; map: ColumnMap; fittedValues: number }>;
  marks: ReconstructedMark[];
  /** Text above the table (supplier, document number, date), read on its own; header fields come from it. */
  headerText: string;
  /** Page text from the block-layout pass, one engine line per row. Strokes make it noisy. */
  pageText: string;
  layout: { textHeight: number; rowPitch: number };
  /** Work actually done, for the staged pipeline. */
  stages: { cellCrops: number; secondReadRows: number; suppressedVariantBuilt: boolean };
  warnings: string[];
  timingsMs: Record<string, number>;
};

const FIELD_LABEL: Record<NumericColumn, string> = { qty: 'qty', rate: 'rate', amount: 'amount' };

/** Handwritten marks whose centre line runs through the middle of `box` for at least `minRun` px. */
function marksCrossing(marks: Mark[], box: OcrBox, minRun: number): string[] {
  const h = box.y1 - box.y0;
  const inner = { x0: box.x0, x1: box.x1, y0: box.y0 + h * 0.2, y1: box.y1 - h * 0.2 };
  const ids: string[] = [];
  for (const m of marks) {
    if (m.kind === 'printed-rule' || m.kind === 'signature') continue;
    if (m.box.x1 < inner.x0 || m.box.x0 > inner.x1 || m.box.y1 < inner.y0 || m.box.y0 > inner.y1) continue;
    if (m.kind === 'handwritten-annotation') {
      ids.push(m.id);
      continue;
    }
    let run = 0;
    for (let i = 1; i < m.path.length; i++) {
      const a = m.path[i - 1]!;
      const b = m.path[i]!;
      const steps = Math.max(1, Math.ceil(Math.abs(b.x - a.x) / 2));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        if (x >= inner.x0 && x <= inner.x1 && y >= inner.y0 && y <= inner.y1) run += Math.abs(b.x - a.x) / steps;
      }
    }
    if (run >= minRun) ids.push(m.id);
  }
  return ids;
}

type Ocr = typeof recognizeWords;

const MONEY_CHARS = '0123456789.,';
const QTY_CHARS = '0123456789.';
const UNIT_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const cx = (b: OcrBox) => (b.x0 + b.x1) / 2;
const cy = (b: OcrBox) => (b.y0 + b.y1) / 2;

class Raster {
  private constructor(private readonly img: Image) {}
  static async load(png: Buffer) {
    return new Raster(await loadImage(png));
  }
  get width() {
    return this.img.width;
  }
  get height() {
    return this.img.height;
  }
  clamp(box: OcrBox): OcrBox {
    return {
      x0: Math.max(0, Math.round(box.x0)),
      y0: Math.max(0, Math.round(box.y0)),
      x1: Math.min(this.width, Math.round(box.x1)),
      y1: Math.min(this.height, Math.round(box.y1)),
    };
  }
  /** Unaltered pixels of a region (page-level text). */
  async region(box: OcrBox): Promise<Buffer> {
    const b = this.clamp(box);
    const w = Math.max(1, b.x1 - b.x0);
    const h = Math.max(1, b.y1 - b.y0);
    const canvas = createCanvas(w, h);
    canvas.getContext('2d').drawImage(this.img, b.x0, b.y0, w, h, 0, 0, w, h);
    return canvas.encode('png');
  }
  async crop(box: OcrBox): Promise<Buffer> {
    const b = this.clamp(box);
    const w = Math.max(1, b.x1 - b.x0);
    const h = Math.max(1, b.y1 - b.y0);
    const pad = 12;
    const canvas = createCanvas(w + pad * 2, h + pad * 2);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w + pad * 2, h + pad * 2);
    ctx.drawImage(this.img, b.x0, b.y0, w, h, pad, pad, w, h);
    const data = ctx.getImageData(pad, pad, w, h);
    stretchContrast(data.data);
    ctx.putImageData(data, pad, pad);
    return canvas.encode('png');
  }
}

/**
 * A small crop holds little ink, so the OCR engine's own threshold has nothing to calibrate on:
 * map the crop's darkest ink to black and its paper level to white.
 */
export function stretchContrast(rgba: Uint8ClampedArray): void {
  const hist = new Array<number>(256).fill(0);
  const n = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) hist[rgba[i]!]!++;
  const at = (q: number) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v]!;
      if (acc >= n * q) return v;
    }
    return 255;
  };
  const lo = at(0.005);
  const paper = at(0.6);
  if (paper - lo < 24) return;
  const scale = 255 / (paper - lo);
  for (let i = 0; i < rgba.length; i += 4) {
    const v = Math.max(0, Math.min(255, Math.round((rgba[i]! - lo) * scale)));
    rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
  }
}

/** OCR a crop; boxes come back in prepared-page pixels. */
async function readCrop(ocr: Ocr, raster: Raster, box: OcrBox, whitelist?: string): Promise<OcrWord[]> {
  const b = raster.clamp(box);
  if (b.x1 - b.x0 < 4 || b.y1 - b.y0 < 4) return [];
  const words = await ocr(await raster.crop(b), { psm: '7', ...(whitelist ? { whitelist } : {}) });
  const pad = 12;
  return words.map((w) => ({
    ...w,
    box: { x0: w.box.x0 - pad + b.x0, y0: w.box.y0 - pad + b.y0, x1: w.box.x1 - pad + b.x0, y1: w.box.y1 - pad + b.y0 },
  }));
}

/**
 * A printed value belongs to one line. When two lines took the same printed token for the same
 * column, the line nearer to it keeps it and the other is for review.
 */
export function releaseSharedValues(lines: Array<Pick<ReconstructedLine, 'index' | 'qty' | 'rate' | 'amount' | 'status' | 'reasons'>>): void {
  for (const k of NUMERIC_COLUMNS) {
    const claims = new Map<string, Array<{ line: (typeof lines)[number]; d: number }>>();
    for (const l of lines) {
      const v = l[k].value;
      if (v == null) continue;
      for (const r of l[k].reads) {
        if (!r.box || !r.source.startsWith('page') || Math.abs(r.value - v) > 0.011) continue;
        const key = `${Math.round(r.box.x0)},${Math.round(r.box.y0)},${Math.round(r.box.x1)},${Math.round(r.box.y1)}`;
        const list = claims.get(key) ?? [];
        if (!list.some((c) => c.line === l)) list.push({ line: l, d: Math.abs(cy(r.box) - cy(l[k].box)) });
        claims.set(key, list);
      }
    }
    for (const list of claims.values()) {
      if (list.length < 2) continue;
      const [keeper, ...others] = [...list].sort((a, b) => a.d - b.d);
      for (const { line } of others) {
        line.status = 'review';
        line.reasons.push(`${k} ${line[k].value} is the same printed value as line ${keeper!.line.index}`);
      }
    }
  }
}

/**
 * When a page is tilted or curved, a value column can be fitted a whole row off: the values sit
 * between two item lines and the nearest line is the wrong one. Geometry cannot tell which; the
 * printed numbers can. Each column may move one row up or down when that makes qty × rate = amount
 * hold on clearly more rows than the geometric fit. Returns a warning when a column moved.
 */
export function alignColumnsByArithmetic(
  lines: Array<{ y: number }>,
  bands: Array<ColumnBand & { kind: NumericColumn }>,
  maps: Map<NumericColumn, ColumnMap>,
  passTokens: Map<NumericColumn, Array<{ pass: string; tokens: OcrWord[] }>>,
  pitch: number,
): string | null {
  if (!NUMERIC_COLUMNS.every((k) => bands.some((b) => b.kind === k)) || lines.length < 4) return null;
  const valuesAt = (k: NumericColumn, y: number) =>
    passTokens.get(k)!.flatMap(({ tokens }) =>
      tokens
        .filter((t) => Math.abs(cy(t.box) - y) <= pitch * 0.3)
        .flatMap((t) => toReads(t.text, t.confidence, 'align', k === 'qty' ? 'quantity' : 'money').map((r) => r.value)),
    );
  const rowY = (k: NumericColumn, line: { y: number }, s: number) => project(maps.get(k)!, line.y) + s * pitch;
  const score = (s: Record<NumericColumn, number>) => {
    let n = 0;
    for (const line of lines) {
      const q = valuesAt('qty', rowY('qty', line, s.qty));
      const r = valuesAt('rate', rowY('rate', line, s.rate));
      const a = valuesAt('amount', rowY('amount', line, s.amount));
      if (q.some((qv) => r.some((rv) => a.some((av) => qv > 0 && rv > 0 && productMatches(qv, rv, av))))) n++;
    }
    return n;
  };
  const base = score({ qty: 0, rate: 0, amount: 0 });
  let best = { s: { qty: 0, rate: 0, amount: 0 } as Record<NumericColumn, number>, n: base };
  for (const qty of [-1, 0, 1]) for (const rate of [-1, 0, 1]) for (const amount of [-1, 0, 1]) {
    if (!qty && !rate && !amount) continue;
    const n = score({ qty, rate, amount });
    if (n > best.n) best = { s: { qty, rate, amount }, n };
  }
  if (best.n < base + Math.max(2, Math.ceil(lines.length * 0.15))) return null;
  const moved: string[] = [];
  for (const k of NUMERIC_COLUMNS) {
    if (!best.s[k]) continue;
    const m = maps.get(k)!;
    maps.set(k, { a: m.a + best.s[k] * pitch, b: m.b });
    moved.push(`${k} ${best.s[k] > 0 ? 'down' : 'up'} one row`);
  }
  return `Value columns realigned so qty × rate = amount holds on ${best.n} rows instead of ${base}: ${moved.join(', ')}.`;
}

export function textHeightOf(words: OcrWord[]): number {
  const hs = words.filter((w) => /[A-Za-z]{3,}/.test(w.text) && w.confidence >= 60).map((w) => w.box.y1 - w.box.y0);
  if (!hs.length) return 30;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length / 2)]!;
}

function descriptionQuality(words: OcrWord[], text: string): number {
  if (!text) return 0;
  const real = words.filter((w) => /[A-Za-z0-9]/.test(w.text));
  const conf = real.length ? real.reduce((s, w) => s + w.confidence, 0) / real.length : 0;
  const clean = text.replace(/[^A-Za-z0-9 .\-/()%+&']/g, '').length / text.length;
  return conf * clean;
}

/** Leading/trailing fragments of one or two characters read with low confidence (struck serials, tick ends). */
function trimFragments(words: OcrWord[]): OcrWord[] {
  const weak = (w: OcrWord) => w.text.replace(/[^A-Za-z0-9]/g, '').length <= 2 && w.confidence < 60;
  let s = 0;
  let e = words.length;
  while (s < e && weak(words[s]!)) s++;
  while (e > s && weak(words[e - 1]!)) e--;
  return words.slice(s, e);
}

const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Best description among the passes: confidence weighted by how much of the line it covers, plus
 * agreement with the other readings.
 */
function rankDescriptions(cands: DescriptionCandidate[]): DescriptionCandidate[] {
  const longest = Math.max(1, ...cands.map((c) => normText(c.text).length));
  const score = (c: DescriptionCandidate) => {
    const others = cands.filter((o) => o !== c);
    const agree = others.length ? others.reduce((s, o) => s + similarity(normText(c.text), normText(o.text)), 0) / others.length : 0;
    return (c.confidence / 100) * Math.sqrt(normText(c.text).length / longest) + agree;
  };
  return [...cands].sort((a, b) => score(b) - score(a));
}

export async function reconstructTable(page: PreparedPage, deps: { ocr?: Ocr } = {}): Promise<TableReconstruction | null> {
  const ocr = deps.ocr ?? recognizeWords;
  const timings: Record<string, number> = {};
  const lap = (() => {
    let t = Date.now();
    return (name: string) => {
      const now = Date.now();
      timings[name] = now - t;
      t = now;
    };
  })();
  const warnings: string[] = [];
  const region = (box: OcrBox): Region => ({ box, originalPolygon: boxToOriginal(page, box) });

  const [sparse, block] = await Promise.all([
    ocr(page.png, { psm: '11' }),
    ocr(page.png, { psm: '6' }),
  ]);
  lap('pageOcr');
  const textH = textHeightOf(sparse);
  const header = findHeader([...sparse, ...block], textH) ?? inferHeader([...sparse, ...block], textH);
  if (!header) return null;
  const footer = findFooterY([...sparse, ...block], header, textH);
  const top = header.y1 - textH * 0.3;
  const bottom = footer ? footer.y - textH * 0.2 : page.height;
  if (!footer) warnings.push('No totals line found under the table; the table is read to the bottom of the page.');
  const bands = columnBands(header, textH, page.width);
  const descBand = bands.find((b) => b.kind === 'description')!;
  const numericBands = bands.filter((b): b is ColumnBand & { kind: NumericColumn } => (NUMERIC_COLUMNS as readonly string[]).includes(b.kind));
  const unitBand = bands.find((b) => b.kind === 'unit') ?? null;
  if (header.inferred) {
    warnings.push(`Column headings unreadable; columns taken from the values under them (${bands.map((b) => b.kind).join(', ')}).`);
  }
  for (const k of NUMERIC_COLUMNS) if (!header.cells[k]) warnings.push(header.inferred ? `No "${k}" column found.` : `No "${k}" column heading found.`);

  const lines = descriptionLines(sparse, descBand, top, bottom, textH);
  if (!lines.length) return null;
  const pitch = rowPitch(lines, textH);
  const rowYs = lines.map((l) => l.y);
  // Distance from an item's line to the first labelled line under it: no cell may reach that far.
  const subGaps = lines.flatMap((l) => (l.subLines?.length ? [Math.min(...l.subLines.map((s) => s.y)) - l.y] : []));
  const subPitch = subGaps.length ? subGaps.sort((a, b) => a - b)[Math.floor(subGaps.length / 2)]! : null;

  // Column maps from full-page values.
  const passTokens = new Map<NumericColumn, Array<{ pass: string; tokens: OcrWord[] }>>();
  const known: Array<{ x: number; map: ColumnMap }> = [
    { x: lines.map((l) => cx(l.box)).sort((a, b) => a - b)[Math.floor(lines.length / 2)]!, map: IDENTITY_MAP },
  ];
  const fitted = new Map<NumericColumn, number>();
  for (const band of numericBands) {
    const p = [
      { pass: 'page-psm11', tokens: bandTokens(sparse, band, top, bottom, textH) },
      { pass: 'page-psm6', tokens: bandTokens(block, band, top, bottom, textH) },
    ];
    passTokens.set(band.kind, p);
    const ys = p.flatMap((x) => x.tokens.map((t) => cy(t.box))).sort((a, b) => a - b);
    const fit = fitColumnMap(rowYs, ys, pitch);
    const enough = Math.max(3, Math.ceil(lines.length * 0.25));
    if (fit && fit.inliers >= enough) {
      known.push({ x: (band.x0 + band.x1) / 2, map: fit.map });
      fitted.set(band.kind, fit.inliers);
    }
  }
  const maps = new Map<NumericColumn, ColumnMap>();
  for (const band of numericBands) {
    const own = known.find((k) => k.x === (band.x0 + band.x1) / 2 && fitted.has(band.kind));
    maps.set(band.kind, own ? own.map : interpolateMap((band.x0 + band.x1) / 2, known));
  }
  const shifted = alignColumnsByArithmetic(lines, numericBands, maps, passTokens, pitch);
  if (shifted) warnings.push(shifted);
  const unitMap = unitBand
    ? interpolateMap(
        (unitBand.x0 + unitBand.x1) / 2,
        numericBands.map((b) => ({ x: (b.x0 + b.x1) / 2, map: maps.get(b.kind)! })),
      )
    : null;
  const batchBand = bands.find((b) => b.kind === 'batch') ?? null;
  const batchMap = batchBand
    ? interpolateMap((batchBand.x0 + batchBand.x1) / 2, [
        known[0]!,
        ...numericBands.map((b) => ({ x: (b.x0 + b.x1) / 2, map: maps.get(b.kind)! })),
      ])
    : null;
  lap('layout');

  // Line and mark analysis over the table, from the header to the bottom of the page (signatures
  // sit under the totals).
  const leftEdge = Math.min(...bands.map((b) => b.x0));
  const rightEdge = Math.max(...bands.map((b) => b.x1));
  const strokes = await analyseStrokes(page.png, {
    textHeight: textH * 0.85,
    roi: { x0: leftEdge - textH * 2, y0: header.y0 - textH, x1: rightEdge + textH, y1: page.height },
    words: [...sparse, ...block],
    tableWidth: rightEdge - leftEdge,
    bodyTop: top,
    bodyBottom: bottom,
  });
  const enhanced = await Raster.load(page.png);
  const headerPromise = enhanced
    .region({ x0: 0, y0: 0, x1: page.width, y1: header.y1 + textH * 0.5 })
    .then((png) => ocr(png, { psm: '6' }))
    .then(wordsToText);
  // Attach a handler immediately; the error is rethrown when the header is awaited below.
  headerPromise.catch(() => undefined);
  let suppressed: Promise<Raster> | null = null;
  const suppressedRaster = () => (suppressed ??= strokes.suppressedPng().then((png) => Raster.load(png)));
  let cellCrops = 0;
  const cropCache = new Map<Raster, Map<string, Promise<OcrWord[]>>>();
  const crop = async (raster: Raster, box: OcrBox, whitelist?: string) => {
    let entries = cropCache.get(raster);
    if (!entries) cropCache.set(raster, (entries = new Map()));
    const b = raster.clamp(box);
    const key = JSON.stringify([b.x0, b.y0, b.x1, b.y1, whitelist ?? '']);
    const existing = entries.get(key);
    if (existing) return structuredClone(await existing);
    cellCrops++;
    const pending = readCrop(ocr, raster, box, whitelist);
    entries.set(key, pending);
    return structuredClone(await pending);
  };
  const concurrency = deps.ocr ? 1 : ocrWordConcurrency();
  const eachRow = async <T,>(items: T[], fn: (item: T, index: number) => Promise<void>) => {
    let next = 0;
    let failure: { error: unknown } | null = null;
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (!failure && next < items.length) {
        const index = next++;
        try {
          await fn(items[index]!, index);
        } catch (error) {
          failure ??= { error };
        }
      }
    }));
    if (failure) throw (failure as { error: unknown }).error;
  };
  lap('marks');

  const cellH = Math.min(pitch * 0.95, textH * 1.7, subPitch != null ? subPitch * 0.9 : Infinity);
  const minRun = textH * 0.5;
  type Row = {
    reads: RowReads;
    cells: Record<NumericColumn, OcrBox>;
    marks: Record<NumericColumn, string[]>;
    descBox: OcrBox;
    descMarks: string[];
    descCandidates: DescriptionCandidate[];
    line: (typeof lines)[number];
    unit: (AttributeValue & { box: OcrBox }) | null;
    lot: { batch: (AttributeValue & { box: OcrBox }) | null; expiry: (ExpiryValue & { box: OcrBox }) | null } | null;
  };
  const wordsIn = (words: OcrWord[], box: OcrBox) =>
    words
      .filter((w) => cx(w.box) >= box.x0 && cx(w.box) <= box.x1 && cy(w.box) >= box.y0 && cy(w.box) <= box.y1)
      .sort((a, b) => a.box.x0 - b.box.x0);
  const addNumbers = (reads: RowReads, k: NumericColumn, words: OcrWord[], source: string) => {
    const kind = k === 'qty' ? 'quantity' : 'money';
    for (const w of words) reads[k].push(...toReads(w.text, w.confidence, source, kind, w.box));
  };
  const addDesc = (into: DescriptionCandidate[], words: OcrWord[], source: string) => {
    // A reading that runs into a "Batch:" / "Expiry:" line is not the product name.
    if (hasAttributeLabel(words)) return;
    const kept = trimFragments(words);
    const text = cleanDescription(kept.map((w) => w.text).join(' '));
    if (/[A-Za-z]{3,}/.test(text)) into.push({ text, confidence: Math.round(descriptionQuality(kept, text)), source });
  };

  // First reading: both page passes and a crop of the enhanced page.
  const rows: Row[] = new Array(lines.length);
  await eachRow(lines, async (line, lineIndex) => {
    const reads: RowReads = { qty: [], rate: [], amount: [] };
    const cells = {} as Record<NumericColumn, OcrBox>;
    const marks: Record<NumericColumn, string[]> = { qty: [], rate: [], amount: [] };
    for (const band of numericBands) {
      const y = project(maps.get(band.kind)!, line.y);
      const box = { x0: band.x0, y0: y - cellH / 2, x1: band.x1, y1: y + cellH / 2 };
      cells[band.kind] = box;
      marks[band.kind] = marksCrossing(strokes.marks, box, minRun);
      for (const { pass, tokens } of passTokens.get(band.kind)!) {
        const near = tokens
          .filter((t) => Math.abs(cy(t.box) - y) <= pitch * 0.3)
          .sort((a, b) => Math.abs(cy(a.box) - y) - Math.abs(cy(b.box) - y))[0];
        if (near) addNumbers(reads, band.kind, [near], pass);
      }
    }
    // Both full-page passes read the same confident values and qty × rate = amount:
    // another reading of each numeric cell adds no independent evidence.
    const numericSettled = NUMERIC_COLUMNS.every((k) => {
      const r = reads[k];
      if (!cells[k] || marks[k].length) return false;
      const a = r.filter((x) => x.source === 'page-psm11');
      const b = r.filter((x) => x.source === 'page-psm6');
      return a.length === 1 && b.length === 1 && !a[0]!.alternate && !b[0]!.alternate &&
        a[0]!.confidence >= 90 && b[0]!.confidence >= 90 && a[0]!.value === b[0]!.value;
    }) && (() => {
      const choices = rowChoices(reads);
      return !!choices[0] && finalizeRow(reads, choices, choices[0]).status === 'confirmed';
    })();
    if (!numericSettled) {
      for (const band of numericBands) {
        addNumbers(reads, band.kind, await crop(enhanced, cells[band.kind], band.kind === 'qty' ? QTY_CHARS : MONEY_CHARS), 'cell-enhanced');
      }
    }
    // The item's own text line: never down into its labelled lines.
    const firstSubTop = Math.min(...(line.subLines ?? []).map((s) => s.box.y0));
    const descBox = { x0: descBand.x0, y0: line.y - cellH / 2, x1: descBand.x1, y1: Math.max(line.y + textH * 0.5, Math.min(line.y + cellH / 2, firstSubTop)) };
    const descCandidates: DescriptionCandidate[] = [];
    addDesc(descCandidates, line.words, 'page-psm11');
    const blockDesc: DescriptionCandidate[] = [];
    const blockDescWords = wordsIn(block, descBox);
    addDesc(blockDesc, blockDescWords, 'page-psm6');
    const descSettled =
      descCandidates.length > 0 && blockDesc.length > 0 &&
      descCandidates[0]!.text === blockDesc[0]!.text &&
      line.words.length > 0 && blockDescWords.length > 0 &&
      [...line.words, ...blockDescWords].every((w) => w.confidence >= 90) &&
      marksCrossing(strokes.marks, descBox, minRun).length === 0;
    if (descSettled) descCandidates.push(blockDesc[0]!);
    else addDesc(descCandidates, await crop(enhanced, descBox), 'cell-enhanced');

    // Unit ("per" column, and the unit printed after the quantity).
    let unit: Row['unit'] = null;
    const unitReads: AttributeRead[] = [];
    let unitBox: OcrBox | null = null;
    if (unitBand && unitMap) {
      const y = project(unitMap, line.y);
      unitBox = { x0: unitBand.x0, y0: y - cellH / 2, x1: unitBand.x1, y1: y + cellH / 2 };
      for (const [pass, words] of [['page-psm11', sparse], ['page-psm6', block]] as const) {
        const t = wordsIn(words, unitBox).filter((w) => /[A-Za-z]/.test(w.text))[0];
        if (t) unitReads.push({ text: t.text, source: pass, confidence: t.confidence });
      }
      const unitSettled = unitReads.length === 2 && resolveUnit(unitReads).agreed &&
        unitReads.every((r) => r.confidence >= 90) && marksCrossing(strokes.marks, unitBox, minRun).length === 0;
      if (!unitSettled) {
        for (const w of await crop(enhanced, unitBox, UNIT_CHARS)) unitReads.push({ text: w.text, source: 'cell-enhanced', confidence: w.confidence });
      }
    }
    if (cells.qty) {
      const suffix = wordsIn(sparse, cells.qty).find((w) => /[A-Za-z]{2}/.test(w.text));
      if (suffix) unitReads.push({ text: suffix.text.replace(/^[\d.,\s]+/, ''), source: 'qty-suffix', confidence: suffix.confidence });
    }
    if (unitReads.length) unit = { ...resolveUnit(unitReads), box: unitBox ?? cells.qty! };

    // Labelled lines under the item: batch and expiry are attributes of this item.
    let lot: Row['lot'] = null;
    for (const sub of line.subLines ?? []) {
      if (sub.kind !== 'batch' && sub.kind !== 'expiry') continue;
      const x0 = sub.label ? sub.label.box.x1 + textH * 0.1 : descBand.x0;
      const box = { x0, y0: sub.y - cellH / 2, x1: Math.min(descBand.x1, Math.max(sub.box.x1 + textH * 2, x0 + textH * 8)), y1: sub.y + cellH / 2 };
      const reads: AttributeRead[] = [];
      if (sub.text) reads.push({ text: sub.text, source: 'page-psm11', confidence: Math.min(...sub.words.map((w) => w.confidence), 100) });
      const blockText = wordsIn(block, box).map((w) => w.text).join(' ');
      if (blockText) reads.push({ text: blockText, source: 'page-psm6', confidence: Math.min(...wordsIn(block, box).map((w) => w.confidence)) });
      const settled = reads.length === 2 && reads.every((r) => r.confidence >= 90) &&
        (sub.kind === 'batch' ? resolveBatch(reads).agreed : resolveExpiry(reads).agreed) &&
        marksCrossing(strokes.marks, box, minRun).length === 0;
      const cropped = settled ? [] : await crop(enhanced, box);
      if (cropped.length) reads.push({ text: cropped.map((w) => w.text).join(' '), source: 'cell-enhanced', confidence: Math.min(...cropped.map((w) => w.confidence)) });
      lot ??= { batch: null, expiry: null };
      if (sub.kind === 'batch' && !lot.batch) lot.batch = { ...resolveBatch(reads), box };
      if (sub.kind === 'expiry' && !lot.expiry) lot.expiry = { ...resolveExpiry(reads), box };
    }
    // A batch column: the code on the item's own line, the expiry under it down to the next item.
    if (batchBand && batchMap) {
      const y = project(batchMap, line.y);
      const next = lines[lines.indexOf(line) + 1];
      const nextTop = next ? project(batchMap, next.y) - cellH / 2 : y + pitch * 0.9;
      const codeBox = { x0: batchBand.x0, y0: y - cellH / 2, x1: batchBand.x1, y1: y + cellH / 2 };
      const expBox = { x0: batchBand.x0, y0: y + cellH / 2 - textH * 0.2, x1: batchBand.x1, y1: Math.max(y + cellH / 2 + textH, nextTop) };
      const readsIn = async (box: OcrBox) => {
        const reads: AttributeRead[] = [];
        for (const [source, words] of [['page-psm11', sparse], ['page-psm6', block]] as const) {
          const w = wordsIn(words, box);
          if (w.length) reads.push({ text: w.map((x) => x.text).join(' '), source, confidence: Math.min(...w.map((x) => x.confidence)) });
        }
        const settled = reads.length === 2 && reads.every((r) => r.confidence >= 90) &&
          (box === codeBox ? resolveBatch(reads).agreed : resolveExpiry(reads).agreed) &&
          marksCrossing(strokes.marks, box, minRun).length === 0;
        const cropped = settled ? [] : await crop(enhanced, box);
        if (cropped.length) reads.push({ text: cropped.map((w) => w.text).join(' '), source: 'cell-enhanced', confidence: Math.min(...cropped.map((w) => w.confidence)) });
        return reads;
      };
      lot ??= { batch: null, expiry: null };
      if (!lot.batch) lot.batch = { ...resolveBatch(await readsIn(codeBox)), box: codeBox };
      if (!lot.expiry) lot.expiry = { ...resolveExpiry(await readsIn(expBox)), box: expBox };
    }
    rows[lineIndex] = { reads, cells, marks, descBox, descMarks: marksCrossing(strokes.marks, descBox, minRun), descCandidates, line, unit, lot };
  });
  const headerText = await headerPromise;
  lap('cells');

  // Second reading, only where needed: rows the first reading does not settle, descriptions with a
  // stroke through them. Ink suppression is the expensive variant.
  let secondReadRows = 0;
  await eachRow(rows, async (row) => {
    const choices = rowChoices(row.reads);
    const first = choices[0] ? finalizeRow(row.reads, choices, choices[0]) : null;
    const settled = !!first && first.status === 'confirmed';
    if (!settled) {
      secondReadRows++;
      const raster = await suppressedRaster();
      for (const band of numericBands) {
        addNumbers(row.reads, band.kind, await crop(raster, row.cells[band.kind], band.kind === 'qty' ? QTY_CHARS : MONEY_CHARS), 'cell-strokes-suppressed');
      }
    }
    if (row.descMarks.length || !row.descCandidates.length) {
      addDesc(row.descCandidates, await crop(await suppressedRaster(), row.descBox), 'cell-strokes-suppressed');
    }
  });
  lap('secondReads');

  // Lines with no number anywhere are not line items (handwritten notes, signatures).
  const items = rows.filter((r) => r.reads.qty.length || r.reads.rate.length || r.reads.amount.length);
  if (items.length < rows.length) warnings.push(`${rows.length - items.length} text line(s) in the table had no numbers and were not taken as items.`);
  const withChoices = items.map((r) => ({ reads: r.reads, choices: rowChoices(r.reads) }));

  // Printed total: the amount column on each total-labelled line (subtotal, total). Several lines and
  // passes are read; the value they agree on is tried first, and only a value the line amounts
  // reconcile with is taken as matching.
  const totalReads: NumericRead[] = [];
  const amountBand = numericBands.find((b) => b.kind === 'amount');
  type TotalLine = { label: string; reads: NumericRead[] };
  const totalRows: TotalLine[] = [];
  type Totals = { printed: number | null; picks: ReturnType<typeof reconcileWithTotal>; values: number[] };
  const tryTotals = (): Totals => {
    const support = new Map<number, { lines: Set<number>; votes: number; confidence: number }>();
    totalRows.forEach((row, i) => {
      for (const r of row.reads) {
        if (r.alternate) continue;
        const s = support.get(r.value) ?? { lines: new Set<number>(), votes: 0, confidence: 0 };
        s.lines.add(i);
        s.votes++;
        s.confidence = Math.max(s.confidence, r.confidence);
        support.set(r.value, s);
      }
    });
    const values = [...support.entries()]
      .sort(([, a], [, b]) => b.lines.size - a.lines.size || b.votes - a.votes || b.confidence - a.confidence)
      .map(([v]) => v);
    for (const v of values.slice(0, 3)) {
      const picks = reconcileWithTotal(withChoices, v);
      if (picks) return { printed: v, picks, values };
    }
    return { printed: values[0] ?? null, picks: null, values };
  };
  let totals: Totals = { printed: null, picks: null, values: [] };
  if (footer && amountBand) {
    // Totals print further right than a right-aligned heading ("UGX 1,429,000.00" under "TOTAL").
    const totalsBand = { ...amountBand, x1: page.width };
    const labelled = totalLines([...sparse, ...block], footer, pitch, textH);
    const rowsToRead = labelled.length ? labelled : [{ y: cy(footer.word.box), label: footer.word.text.toLowerCase().replace(/[^a-z]/g, ''), word: footer.word }];
    const boxes: OcrBox[] = [];
    for (const line of rowsToRead) {
      const row: TotalLine = { label: line.label, reads: [] };
      const fy = project(maps.get('amount')!, line.y);
      const near = (t: OcrWord) => Math.abs(cy(t.box) - fy) <= pitch * 0.4 && t.box.x0 > line.word.box.x1;
      let valueBox: OcrBox | null = null;
      for (const [pass, words] of [
        ['page-psm11', sparse],
        ['page-psm6', block],
      ] as const) {
        const t = bandTokens(words, totalsBand, fy - pitch, fy + pitch, textH).filter(near).sort((a, b) => b.box.x1 - a.box.x1)[0];
        if (!t) continue;
        row.reads.push(...toReads(t.text, t.confidence, pass, 'money', t.box));
        valueBox ??= t.box;
      }
      // Crop around the value itself so a currency code beside it is not forced into digits.
      const box = valueBox
        ? { x0: valueBox.x0 - textH * 0.5, y0: fy - cellH / 2, x1: Math.min(page.width, valueBox.x1 + textH * 0.5), y1: fy + cellH / 2 }
        : { x0: amountBand.x0, y0: fy - cellH / 2, x1: amountBand.x1, y1: fy + cellH / 2 };
      boxes.push(box);
      for (const w of await crop(enhanced, box, MONEY_CHARS)) row.reads.push(...toReads(w.text, w.confidence, 'cell-enhanced', 'money', w.box));
      totalRows.push(row);
    }
    totals = tryTotals();
    if (!totals.picks) {
      for (const [i, box] of boxes.entries()) {
        for (const w of await crop(await suppressedRaster(), box, MONEY_CHARS)) {
          totalRows[i]!.reads.push(...toReads(w.text, w.confidence, 'cell-strokes-suppressed', 'money', w.box));
        }
      }
      totals = tryTotals();
    }
    for (const row of totalRows) totalReads.push(...row.reads);
    // A later total that differs (tax or charges after the subtotal) is the document's own figure.
    const grand = [...totalRows].reverse().find((r) => r.label !== 'subtotal');
    const grandValues = [...new Set((grand?.reads ?? []).filter((r) => !r.alternate).map((r) => r.value))];
    if (totals.picks && totals.printed != null && grand && grandValues.length && !grandValues.includes(totals.printed)) {
      warnings.push(`The line amounts add up to ${totals.printed}, but the total line reads ${grandValues.join(' or ')}; check for tax or charges.`);
    }
  }
  const { printed, picks } = totals;
  lap('resolve');

  const markById = new Map(strokes.marks.map((m) => [m.id, m]));
  const describeMarks = (ids: string[]) => {
    const kinds = new Set(ids.map((id) => markById.get(id)?.kind));
    return kinds.has('handwritten-annotation') ? 'handwriting' : 'a handwritten stroke';
  };
  const out: ReconstructedLine[] = items.map((r, i) => {
    const { choices } = withChoices[i]!;
    const own = choices[0] ?? null;
    const chosen = picks ? picks[i]! : own;
    const extra = picks && chosen !== own ? ['chosen so the line amounts add up to the printed total'] : [];
    const resolved = finalizeRow(r.reads, choices, chosen, extra);
    const notes: string[] = [];
    // Printed text under a stroke stays the evidence; the stroke explains why a value is missing.
    const reasons = resolved.reasons.map((reason) => {
      for (const k of NUMERIC_COLUMNS) {
        if (r.marks[k].length && reason.startsWith(`${FIELD_LABEL[k]} unreadable`)) {
          return reason.replace(`${FIELD_LABEL[k]} unreadable`, `${FIELD_LABEL[k]} unreadable under ${describeMarks(r.marks[k])}`);
        }
      }
      return reason;
    });
    const crossedRead = NUMERIC_COLUMNS.filter((k) => r.marks[k].length && resolved[k].basis === 'read');
    if (crossedRead.length && resolved.status === 'confirmed') {
      notes.push(`handwritten stroke through ${crossedRead.map((k) => FIELD_LABEL[k]).join(', ')}; printed value read and confirmed by qty × rate = amount`);
    }
    if (r.descMarks.length) notes.push('handwritten stroke across the line; not treated as a deletion');
    const cell = (k: NumericColumn): ReconstructedCell => ({ ...resolved[k], ...region(r.cells[k] ?? r.descBox), marks: r.marks[k] });
    const best = rankDescriptions(r.descCandidates)[0] ?? { text: r.line.text, confidence: 0, source: 'page-psm11' };
    return {
      index: i + 1,
      description: { text: best.text, candidates: rankDescriptions(r.descCandidates), marks: r.descMarks, ...region(r.line.box) },
      qty: cell('qty'),
      rate: cell('rate'),
      amount: cell('amount'),
      unit: r.unit ? { ...r.unit, ...region(r.unit.box) } : null,
      lot: r.lot
        ? {
            batch: r.lot.batch ? { ...r.lot.batch, ...region(r.lot.batch.box) } : null,
            expiry: r.lot.expiry ? { ...r.lot.expiry, ...region(r.lot.expiry.box) } : null,
          }
        : null,
      status: resolved.status,
      confidence: resolved.confidence,
      reasons,
      notes,
    };
  });
  releaseSharedValues(out);
  const sumOfLines = Math.round(out.reduce((s, l) => s + (l.amount.value ?? 0), 0) * 100) / 100;
  const matches = printed != null && Math.abs(sumOfLines - printed) < 0.01;
  if (printed != null && !matches) {
    warnings.push(`Line amounts add up to ${sumOfLines}, the printed total is ${printed}.`);
    // A struck line is kept; when the total only works without it, its meaning is for a person.
    for (const l of out) {
      if (l.description.marks.length && l.amount.value != null && Math.abs(sumOfLines - l.amount.value - printed) < 0.01) {
        l.status = 'review';
        l.reasons.push('the printed total matches only without this line; the stroke across it may mean it was struck out');
      }
    }
  }

  // Marks can run off the edge of the photo (a signature at the paper edge); keep them on it.
  const onPhoto = (p: Point): Point => ({
    x: Math.min(Math.max(p.x, 0), page.originalWidth),
    y: Math.min(Math.max(p.y, 0), page.originalHeight),
  });
  const toOriginalPoint = (p: Point) => onPhoto(applyHomography(page.toOriginal, p.x, p.y));
  return {
    engine: OCR_ENGINE_ID,
    engineVersion: OCR_ENGINE_VERSION,
    lines: out,
    total: { printed, sumOfLines, matches, reads: totalReads },
    columns: bands.map((b) => ({
      kind: b.kind,
      x0: Math.round(b.x0),
      x1: Math.round(b.x1),
      map: (NUMERIC_COLUMNS as readonly string[]).includes(b.kind) ? maps.get(b.kind as NumericColumn)! : IDENTITY_MAP,
      fittedValues: fitted.get(b.kind as NumericColumn) ?? 0,
    })),
    marks: strokes.marks.map((m) => ({ ...m, originalPath: m.path.map(toOriginalPoint), originalPolygon: boxToOriginal(page, m.box).map(onPhoto) })),
    headerText,
    pageText: wordsToText(block),
    layout: { textHeight: textH, rowPitch: Math.round(pitch * 10) / 10 },
    stages: { cellCrops, secondReadRows, suppressedVariantBuilt: suppressed !== null },
    warnings,
    timingsMs: timings,
  };
}
