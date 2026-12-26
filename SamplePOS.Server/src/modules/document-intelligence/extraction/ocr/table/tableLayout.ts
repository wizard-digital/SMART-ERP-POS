/**
 * Table layout from OCR word boxes: the header row, the table body, column bands and the
 * description rows that anchor every line item. Columns come from the header words, not from ruled
 * lines — a line on the page (printed rule, tick, strike-through) is never taken as a boundary.
 */
import type { OcrBox, OcrWord } from '../geometry/ocrWords.js';

/** `batch`: a printed batch (lot) column, with the expiry often printed under the batch code. */
export type ColumnKind = 'serial' | 'description' | 'batch' | 'qty' | 'rate' | 'unit' | 'amount';
export const NUMERIC_COLUMNS = ['qty', 'rate', 'amount'] as const;
export type NumericColumn = (typeof NUMERIC_COLUMNS)[number];

export type HeaderCell = { kind: ColumnKind; text: string; box: OcrBox; confidence: number };
/** `inferred`: no heading row was readable; the columns come from the values under them. */
export type TableHeader = { cells: Partial<Record<ColumnKind, HeaderCell>>; y0: number; y1: number; inferred?: boolean };
export type ColumnBand = { kind: ColumnKind; x0: number; x1: number; header: HeaderCell | null };
/** `unread`: a line in an item's attribute zone whose label and value could not be read. */
export type SubLineKind = 'batch' | 'expiry' | 'mfg' | 'unread';
/** A labelled line printed under an item ("Batch: A835", "Expiry: 31-Jul-28"): an attribute of that item, never an item. */
export type SubLine = { kind: SubLineKind; y: number; box: OcrBox; words: OcrWord[]; text: string; label: OcrWord | null };
export type DescriptionLine = { y: number; box: OcrBox; words: OcrWord[]; text: string; subLines?: SubLine[] };

const cx = (b: OcrBox) => (b.x0 + b.x1) / 2;
const cy = (b: OcrBox) => (b.y0 + b.y1) / 2;

function letters(text: string): string {
  return text.toLowerCase().replace(/[^a-z]/g, '');
}

export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array<number>(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return 1 - d[m]![n]! / Math.max(m, n);
}

const HEADER_WORDS: Record<ColumnKind, string[]> = {
  serial: ['si', 'sl', 'sn', 'sno', 'slno', 'no'],
  description: ['description', 'item', 'items', 'particulars', 'product', 'details', 'itemname', 'productservice'],
  batch: ['batch', 'batchno', 'lot', 'lotno', 'batchexpiry'],
  qty: ['qty', 'qnty', 'quantity', 'qtty'],
  rate: ['rate', 'price', 'unitprice', 'uprice', 'cost', 'unitcost'],
  // A bare "Unit" is not here: it is half of "Unit Cost" / "Unit Price".
  unit: ['per', 'uom'],
  // "Total" heads the amount column only on a line that also carries a description heading.
  amount: ['amount', 'amt', 'value', 'linetotal', 'total'],
};

export function headerKind(text: string): ColumnKind | null {
  if (text.trim() === '#') return 'serial';
  const w = letters(text);
  if (!w) return null;
  for (const kind of Object.keys(HEADER_WORDS) as ColumnKind[]) {
    for (const word of HEADER_WORDS[kind]) {
      if (w === word) return kind;
      if (word.length >= 6 && similarity(w, word) >= 0.72) return kind;
      // "QTY" is often read with one letter swapped ("Qry", "Qtv"); the leading Q is reliable.
      if (kind === 'qty' && word.length <= 4 && w.length === word.length && w[0] === 'q' && similarity(w, word) >= 0.66) return kind;
    }
  }
  return null;
}

/** The line carrying the most distinct column headings (description plus rate or amount required). */
export function findHeader(words: OcrWord[], textH: number): TableHeader | null {
  // A heading "Unit" on its own heads the unit column; followed by "Cost" / "Price" it is the rate's.
  const unitAlone = (w: OcrWord) =>
    letters(w.text) === 'unit' &&
    !words.some((n) => n !== w && Math.abs(cy(n.box) - cy(w.box)) < textH * 0.6 && n.box.x0 >= w.box.x1 - textH * 0.2 && n.box.x0 - w.box.x1 <= textH * 1.5 && /^(cost|price|prices|rate)$/.test(letters(n.text)));
  const hits = words
    .map((w) => ({ w, kind: headerKind(w.text) ?? (unitAlone(w) ? ('unit' as const) : null) }))
    .filter((h): h is { w: OcrWord; kind: ColumnKind } => !!h.kind);
  let best: { cells: Partial<Record<ColumnKind, HeaderCell>>; score: number } | null = null;
  for (const seed of hits) {
    const y = cy(seed.w.box);
    const cells: Partial<Record<ColumnKind, HeaderCell>> = {};
    for (const h of hits) {
      if (Math.abs(cy(h.w.box) - y) > textH * 2) continue;
      const prev = cells[h.kind];
      if (!prev || h.w.confidence > prev.confidence) {
        cells[h.kind] = { kind: h.kind, text: h.w.text, box: h.w.box, confidence: h.w.confidence };
      }
    }
    if (!cells.description || !(cells.rate || cells.amount)) continue;
    const score = Object.keys(cells).length;
    if (!best || score > best.score) best = { cells, score };
  }
  if (!best) return null;
  const boxes = Object.values(best.cells).map((c) => c!.box);
  return { cells: best.cells, y0: Math.min(...boxes.map((b) => b.y0)), y1: Math.max(...boxes.map((b) => b.y1)) };
}

const MONEY_TOKEN = /^\d{1,3}(?:[.,]\d{3})*[.,]\d{2}$/;
const QTY_TOKEN = /^\d{1,4}(?:[.,]\d{1,3})?$/;
const UNIT_TOKEN = /^[A-Z]{2,4}$/;
/** A batch code: capitals and digits with at least one digit ("2AY26001", "MCL2505053", "261425"). */
const BATCH_TOKEN = /^(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{2,15}$/;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

/** Tokens grouped by an x coordinate; a new group starts at a gap wider than `gap`. */
function clusterBy(words: OcrWord[], x: (w: OcrWord) => number, gap: number): OcrWord[][] {
  const sorted = [...words].sort((a, b) => x(a) - x(b));
  const out: OcrWord[][] = [];
  for (const w of sorted) {
    const g = out[out.length - 1];
    if (g && x(w) - x(g[g.length - 1]!) <= gap) g.push(w);
    else out.push([w]);
  }
  return out;
}

const percentile = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0;

/** A heading box spanning the values under it: right-aligned values reach further left the longer they are. */
function syntheticCell(kind: ColumnKind, group: OcrWord[]): HeaderCell {
  const box = {
    x0: percentile(group.map((w) => w.box.x0), 0.1),
    x1: percentile(group.map((w) => w.box.x1), 0.9),
    y0: Math.min(...group.map((w) => w.box.y0)),
    y1: Math.min(...group.map((w) => w.box.y1)),
  };
  return { kind, text: `(inferred from ${group.length} values)`, box, confidence: 0 };
}

/**
 * Columns from the body when no heading row is readable (small print on a phone photo): money
 * values right-aligned in two columns give amount (rightmost) and rate, a tight column of small
 * whole numbers left of the rate gives qty, short capitals between rate and amount give the unit.
 * Needs at least three values in each of amount and rate; otherwise there is no table to read.
 */
export function inferHeader(words: OcrWord[], textH: number): TableHeader | null {
  const clean = (w: OcrWord) => w.text.replace(/[^\d.,]/g, '');
  const money = words.filter((w) => w.confidence >= 30 && MONEY_TOKEN.test(clean(w)) && /\d/.test(w.text));
  if (money.length < 6) return null;
  const minCount = Math.max(3, Math.round(money.length * 0.12));
  const columns = clusterBy(money, (w) => w.box.x1, textH * 2)
    .map((g) => {
      // A column's values share a right edge; stray reads further left of it are not part of it.
      const right = median(g.map((w) => w.box.x1));
      return g.filter((w) => Math.abs(w.box.x1 - right) <= textH * 1.5);
    })
    .filter((g) => g.length >= minCount);
  if (columns.length < 2) return null;
  const amount = columns[columns.length - 1]!;
  const rate = columns[columns.length - 2]!;
  const rateLeft = median(rate.map((w) => w.box.x0));
  const rateRight = median(rate.map((w) => w.box.x1));
  const amountLeft = median(amount.map((w) => w.box.x0));
  const top = Math.min(...amount.map((w) => w.box.y0), ...rate.map((w) => w.box.y0));
  const bottom = Math.max(...amount.map((w) => w.box.y1), ...rate.map((w) => w.box.y1));
  const inBody = (w: OcrWord) => w.box.y0 >= top - textH * 4 && w.box.y1 <= bottom + textH * 4;

  const qtyCands = words.filter(
    (w) => inBody(w) && w.box.x1 <= rateLeft + textH * 0.5 && w.box.x1 >= rateLeft - textH * 12 && QTY_TOKEN.test(w.text.replace(/[^\d.,]/g, '')) && /^\W*\d/.test(w.text),
  );
  const qty = clusterBy(qtyCands, (w) => w.box.x1, textH * 1.2)
    .filter((g) => g.length >= minCount && Math.max(...g.map((w) => w.box.x1)) - Math.min(...g.map((w) => w.box.x0)) <= textH * 5)
    .sort((a, b) => median(b.map((w) => w.box.x1)) - median(a.map((w) => w.box.x1)))[0];

  const unitCands = words.filter((w) => inBody(w) && w.box.x0 >= rateRight - textH * 0.3 && w.box.x1 <= amountLeft + textH * 0.3 && UNIT_TOKEN.test(w.text.replace(/[^A-Za-z]/g, '').toUpperCase()) && /[A-Z]/.test(w.text));
  const unit = clusterBy(unitCands, (w) => w.box.x0, textH * 1.5).filter((g) => g.length >= minCount).sort((a, b) => b.length - a.length)[0];

  const qtyLeft = qty ? Math.min(...qty.map((w) => w.box.x0)) : rateLeft;
  const leftText = words.filter((w) => inBody(w) && w.box.x1 < qtyLeft - textH && /[A-Za-z]{3,}/.test(w.text) && w.confidence >= 50);
  if (leftText.length < minCount) return null;
  const textX0 = percentile(leftText.map((w) => w.box.x0), 0.1);
  // Text columns between the description and qty, each left-aligned: a batch column (distinct codes of
  // capitals and digits) and a unit column (a few words repeated). Description words never line up so.
  const column = (cands: OcrWord[]) =>
    clusterBy(cands, (w) => w.box.x0, textH * 0.8)
      .filter((g) => g.length >= minCount && percentile(g.map((w) => w.box.x0), 0.9) - percentile(g.map((w) => w.box.x0), 0.1) <= textH)
      .sort((a, b) => b.length - a.length)[0];
  const textCol = (w: OcrWord) => inBody(w) && w.confidence >= 50 && w.box.x0 >= textX0 + textH * 8 && w.box.x1 <= qtyLeft;
  const batchCol = column(words.filter((w) => textCol(w) && BATCH_TOKEN.test(w.text) && !DATE_LIKE.test(w.text)));
  // Each pass reads the same print, so a column's rows are counted once however many passes saw them.
  const rowsOf = (g: OcrWord[]) => new Set(g.map((w) => Math.round(cy(w.box) / textH))).size;
  const batchOk = batchCol && new Set(batchCol.map((w) => w.text)).size >= rowsOf(batchCol) * 0.6 ? batchCol : undefined;
  const batchX0 = batchOk ? median(batchOk.map((w) => w.box.x0)) : null;
  const unitCol = column(words.filter((w) => textCol(w) && (batchX0 == null || w.box.x0 > batchX0 + textH * 3) && /^[A-Z][A-Za-z]{1,9}$/.test(w.text)));
  const textUnit = unitCol && new Set(unitCol.map((w) => w.text.toLowerCase())).size <= Math.max(4, Math.ceil(rowsOf(unitCol) * 0.7)) ? unitCol : undefined;

  const descLeftOf = Math.min(qtyLeft, batchX0 ?? Infinity, textUnit ? median(textUnit.map((w) => w.box.x0)) : Infinity);
  const descWords = leftText.filter((w) => w.box.x1 < descLeftOf - textH * 0.5);
  if (descWords.length < minCount) return null;
  const xs = descWords.map((w) => w.box.x0).sort((a, b) => a - b);
  const descX0 = xs[Math.floor(xs.length * 0.1)]!;
  const descCell: HeaderCell = { kind: 'description', text: '(inferred from text lines)', box: { x0: descX0, x1: descX0 + textH * 4, y0: top, y1: top + textH }, confidence: 0 };

  const cells: Partial<Record<ColumnKind, HeaderCell>> = { description: descCell, rate: syntheticCell('rate', rate), amount: syntheticCell('amount', amount) };
  if (qty) cells.qty = syntheticCell('qty', qty);
  if (unit) cells.unit = syntheticCell('unit', unit);
  else if (textUnit) cells.unit = syntheticCell('unit', textUnit);
  if (batchOk) cells.batch = syntheticCell('batch', batchOk);
  // The body starts about one item above the first value: on a tilted page the first item's name can
  // print above its own numbers. Header words in that band are filtered out as non-items later.
  const ays = amount.map((w) => cy(w.box)).sort((a, b) => a - b);
  const pitch = median(ays.slice(1).map((y, i) => y - ays[i]!));
  const y1 = top - Math.max(textH, pitch * 0.6);
  return { cells, y0: y1 - textH, y1, inferred: true };
}

const FOOTER_WORDS = new Set(['total', 'subtotal', 'grandtotal', 'cash', 'balance', 'nettotal']);

/** Top of the first totals line below the header; the table body ends there. */
export function findFooterY(words: OcrWord[], header: TableHeader, textH: number): { y: number; word: OcrWord } | null {
  const below = words
    .filter((w) => w.box.y0 > header.y1 + textH && FOOTER_WORDS.has(letters(w.text)))
    .sort((a, b) => a.box.y0 - b.box.y0);
  return below[0] ? { y: below[0].box.y0, word: below[0] } : null;
}

const TOTAL_LABELS = new Set(['total', 'subtotal', 'grandtotal', 'nettotal']);

/**
 * Total-labelled lines in the totals block (subtotal, total, grand total), top to bottom; tender
 * and balance lines are not totals. One entry per text line however many passes read it.
 */
export function totalLines(words: OcrWord[], footer: { y: number }, pitch: number, textH: number): Array<{ y: number; label: string; word: OcrWord }> {
  const hits = words
    .filter((w) => w.box.y0 >= footer.y - textH * 0.5 && w.box.y0 <= footer.y + pitch * 4 && TOTAL_LABELS.has(letters(w.text)))
    .sort((a, b) => cy(a.box) - cy(b.box));
  const out: Array<{ y: number; label: string; word: OcrWord }> = [];
  for (const w of hits) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(cy(w.box) - prev.y) < textH * 0.6) {
      if (w.confidence > prev.word.confidence) Object.assign(prev, { label: letters(w.text), word: w });
    } else out.push({ y: cy(w.box), label: letters(w.text), word: w });
  }
  return out;
}

/** Column x-ranges from header positions; numeric values may sit anywhere under their heading. */
export function columnBands(header: TableHeader, textH: number, pageWidth: number): ColumnBand[] {
  const numeric = ([...NUMERIC_COLUMNS, 'unit', 'batch'] as const)
    .map((k) => header.cells[k])
    .filter((c): c is HeaderCell => !!c)
    .sort((a, b) => a.box.x0 - b.box.x0);
  const bands: ColumnBand[] = [];
  // Batch codes are left-aligned under their heading and run longer than it, up to the next heading.
  const rights: number[] = numeric.map((h, i) => {
    const next = numeric[i + 1];
    if (next) return h.kind === 'batch' ? next.box.x0 - textH * 0.3 : (h.box.x1 + next.box.x0) / 2;
    return Math.min(pageWidth, h.box.x1 + Math.max(textH, 0.3 * (h.box.x1 - h.box.x0)));
  });
  numeric.forEach((h, i) => {
    const x1 = rights[i]!;
    const x0 = i > 0 ? rights[i - 1]! : h.kind === 'batch' ? Math.max(0, h.box.x0 - textH * 0.5) : Math.max(0, cx(h.box) - (x1 - cx(h.box)));
    bands.push({ kind: h.kind, x0, x1, header: h });
  });
  const desc = header.cells.description!;
  const serial = header.cells.serial;
  const descLeft = serial ? serial.box.x1 + textH * 0.2 : Math.max(0, desc.box.x0 - textH * 2);
  const descRight = bands[0]?.x0 ?? pageWidth;
  bands.unshift({ kind: 'description', x0: descLeft, x1: descRight, header: desc });
  if (serial) bands.unshift({ kind: 'serial', x0: Math.max(0, serial.box.x0 - textH), x1: descLeft, header: serial });
  return bands;
}

const STROKE_CHARS = /[—–_~=|]+|-{2,}/g;

export function cleanDescription(text: string): string {
  return text
    .replace(STROKE_CHARS, ' ')
    .replace(/^\s*\d{1,3}\s*[^\w\s]?\s*(?=[A-Za-z])/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Rows of text inside the description band. Lines closer than about half the row pitch are one
 * wrapped description. A line needs a real word (three letters) to count.
 */
export function descriptionLines(words: OcrWord[], band: ColumnBand, yTop: number, yBottom: number, textH: number): DescriptionLine[] {
  const inBand = words
    .filter((w) => cx(w.box) >= band.x0 && cx(w.box) < band.x1 && cy(w.box) > yTop && cy(w.box) < yBottom)
    .filter((w) => /[A-Za-z0-9]/.test(w.text.replace(STROKE_CHARS, '')))
    .sort((a, b) => a.box.x0 - b.box.x0);
  // Words chain left to right along their own baseline, so a curved printed line stays one line.
  const groups: OcrWord[][] = [];
  for (const w of inBand) {
    let best: OcrWord[] | null = null;
    let bestD = Infinity;
    for (const g of groups) {
      const last = g[g.length - 1]!;
      const gap = w.box.x0 - last.box.x1;
      const dy = Math.abs(cy(w.box) - cy(last.box));
      if (gap > textH * 4 || gap < -textH || dy > textH * 0.45) continue;
      const d = dy + Math.max(0, gap) * 0.1;
      if (d < bestD) {
        bestD = d;
        best = g;
      }
    }
    if (best) best.push(w);
    else groups.push([w]);
  }
  const meanY = (g: OcrWord[]) => g.reduce((s, x) => s + cy(x.box), 0) / g.length;
  // Pieces of one line separated by a wide gap: same height, side by side.
  for (let i = 0; i < groups.length; i++) {
    for (let j = groups.length - 1; j > i; j--) {
      const a = groups[i]!;
      const b = groups[j]!;
      const overlap = Math.min(a[a.length - 1]!.box.x1, b[b.length - 1]!.box.x1) > Math.max(a[0]!.box.x0, b[0]!.box.x0);
      if (!overlap && Math.abs(meanY(a) - meanY(b)) <= textH * 0.45) {
        groups[i] = [...a, ...b].sort((p, q) => p.box.x0 - q.box.x0);
        groups.splice(j, 1);
      }
    }
  }
  groups.sort((a, b) => meanY(a) - meanY(b));
  const all: DescriptionLine[] = groups
    .map((g) => {
      const sorted = [...g].sort((a, b) => a.box.x0 - b.box.x0);
      const box = {
        x0: Math.min(...g.map((w) => w.box.x0)),
        y0: Math.min(...g.map((w) => w.box.y0)),
        x1: Math.max(...g.map((w) => w.box.x1)),
        y1: Math.max(...g.map((w) => w.box.y1)),
      };
      return { y: g.reduce((s, x) => s + cy(x.box), 0) / g.length, box, words: sorted, text: cleanDescription(sorted.map((w) => w.text).join(' ')) };
    })
    .filter((l) => /[A-Za-z]{3,}/.test(l.text) || subLineOf(l) != null);
  // Column headings inside the band ("Description of Goods") are not items.
  let lines: DescriptionLine[] = [];
  const subs: SubLine[] = [];
  for (const l of all) {
    if (l.words.length <= 4 && l.words.some((w) => headerKind(w.text) === 'description')) continue;
    const sub = subLineOf(l);
    if (sub) subs.push(sub);
    else lines.push(l);
  }
  // Labelled lines are indented under their item. Once enough labels were read, a line starting at the
  // label indent, clearly right of the item above it, is a labelled line whose label was misread.
  if (subs.length >= 3) {
    const labelX = median(subs.map((s) => (s.label ?? s.words[0]!).box.x0));
    const strong = lines.filter((l) => productWords(l.words).length >= 1);
    const strongGaps = strong.slice(1).map((l, i) => l.y - strong[i]!.y);
    const itemPitch = strongGaps.length >= 2 ? median(strongGaps) : null;
    const kept: DescriptionLine[] = [];
    for (const l of lines) {
      const first = realWords(l.words)[0];
      const above = [...kept].reverse().find((k) => k.y < l.y);
      const aboveX = above ? realWords(above.words)[0]?.box.x0 : undefined;
      // A labelled line sits a line below its item; text barely under the item is the item wrapping.
      const below = !!above && l.y - above.y >= textH * 0.6 && (itemPitch == null || l.y - above.y < itemPitch * 0.8);
      // Product wording ("Condom (Chocolate)", "Wet Cough Syrup") is an item whose first word was lost.
      const productLike = productWords(l.words.slice(1)).length >= 2;
      const atIndent =
        !!first && below && !productLike && Math.abs(first.box.x0 - labelX) <= textH * 1.0 && aboveX != null && first.box.x0 - aboveX >= textH * 0.8;
      // An unreadable fragment in the attribute zone of the item above is that item's attribute.
      const fragment = !atIndent && below && itemPitch != null && productWords(l.words).length === 0;
      if (fragment) {
        subs.push({ kind: 'unread', y: l.y, box: l.box, words: l.words, text: l.text, label: null });
        continue;
      }
      if (!atIndent) {
        kept.push(l);
        continue;
      }
      const words = realWords(l.words);
      const lw = letters(first!.text);
      const looksDate = DATE_LIKE.test(words.map((w) => w.text).join(' '));
      const kind: SubLineKind = looksDate || similarity(lw, 'expiry') > similarity(lw, 'batch') ? 'expiry' : 'batch';
      const value = words.slice(1);
      subs.push({ kind, y: l.y, box: l.box, words: value, text: value.map((w) => w.text).join(' ').replace(/^[:;.'’\s]+/, '').trim(), label: first! });
    }
    lines = kept;
  }
  let merged: DescriptionLine[] = lines;
  if (lines.length >= 3) {
    const gaps = lines.slice(1).map((l, i) => l.y - lines[i]!.y).sort((a, b) => a - b);
    const pitch = gaps[Math.floor(gaps.length / 2)]!;
    merged = [];
    for (const l of lines) {
      const prev = merged[merged.length - 1];
      // A wrapped description continues the line above; an item with labelled lines under it is complete.
      const subBetween = prev && subs.some((s) => s.y > prev.y && s.y < l.y);
      if (prev && !subBetween && l.y - prev.y < pitch * 0.55) {
        prev.words.push(...l.words);
        prev.text = `${prev.text} ${l.text}`.trim();
        prev.box = { x0: Math.min(prev.box.x0, l.box.x0), y0: prev.box.y0, x1: Math.max(prev.box.x1, l.box.x1), y1: Math.max(prev.box.y1, l.box.y1) };
      } else merged.push({ ...l, words: [...l.words] });
    }
  }
  for (const s of subs) {
    const owner = [...merged].reverse().find((l) => l.y < s.y);
    if (owner) (owner.subLines ??= []).push(s);
  }
  return merged;
}

const LABELS: Array<{ kind: SubLineKind; words: string[] }> = [
  { kind: 'batch', words: ['batch', 'batchno', 'bno', 'lot', 'lotno'] },
  { kind: 'expiry', words: ['expiry', 'exp', 'expdate', 'expirydate', 'expires'] },
  { kind: 'mfg', words: ['mfg', 'mfd', 'mfgdate', 'mfddate'] },
];
const DATE_LIKE = /\b\d{1,2}\s*[-/.]\s*[A-Za-z0-9]{2,4}\s*[-/.]\s*\d{2,4}\b/;

/** Confidently read words of four or more letters: the vocabulary of a product name. */
function productWords(words: OcrWord[]): OcrWord[] {
  return words.filter((w) => w.confidence >= 50 && /[A-Za-z]{4,}/.test(w.text) && labelKind(w, undefined) == null);
}

/** Words without leading weak fragments (a tick or a struck serial read as "J", "A L", "{¥"). */
function realWords(words: OcrWord[]): OcrWord[] {
  let s = 0;
  while (s < words.length - 1) {
    const w = words[s]!;
    const alnum = w.text.replace(/[^A-Za-z0-9]/g, '');
    if (alnum.length === 0 || (alnum.length <= 2 && w.confidence < 60)) s++;
    else break;
  }
  return words.slice(s);
}

function labelKind(word: OcrWord, next: OcrWord | undefined): SubLineKind | null {
  const l = letters(word.text);
  if (l.length < 3 || l.length > 10) return null;
  // A label is followed by a colon or by its value; "Bare Back Condoms" is not a batch line.
  if (!/[:;’']/.test(word.text) && !(next && /\d/.test(next.text))) return null;
  for (const { kind, words } of LABELS) {
    for (const w of words) if (l === w || (w.length >= 5 && similarity(l, w) >= 0.6) || (w.length < 5 && l.length <= 5 && similarity(l, w) >= 0.66)) return kind;
  }
  return null;
}

/** True when the words carry an attribute label ("Batch:", "Expiry:") — text of a labelled line, not of the item. */
export function hasAttributeLabel(words: OcrWord[]): boolean {
  return words.some((w, i) => labelKind(w, words[i + 1]) != null);
}

/** The labelled attribute line this text line is, if any. */
export function subLineOf(l: DescriptionLine): SubLine | null {
  const words = realWords(l.words);
  const [first, second] = words;
  if (!first) return null;
  const kind = labelKind(first, second);
  if (kind) {
    const value = words.slice(1);
    return { kind, y: l.y, box: l.box, words: value, text: value.map((w) => w.text).join(' ').replace(/^[:;.'’\s]+/, '').trim(), label: first };
  }
  // A line that is only a date under an item is its expiry (label unreadable).
  if (l.words.length <= 2 && DATE_LIKE.test(l.words.map((w) => w.text).join(' '))) {
    return { kind: 'expiry', y: l.y, box: l.box, words: l.words, text: l.words.map((w) => w.text).join(' ').trim(), label: null };
  }
  return null;
}

export function rowPitch(lines: DescriptionLine[], textH: number): number {
  if (lines.length < 2) return textH * 1.6;
  const gaps = lines.slice(1).map((l, i) => l.y - lines[i]!.y).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

/** Words inside a band on one text line joined into one token ("4,00" + "0.00"). */
export function bandTokens(words: OcrWord[], band: ColumnBand, yTop: number, yBottom: number, textH: number): OcrWord[] {
  const inBand = words
    .filter((w) => cx(w.box) >= band.x0 && cx(w.box) < band.x1 && cy(w.box) > yTop && cy(w.box) < yBottom && /\d/.test(w.text))
    .sort((a, b) => cy(a.box) - cy(b.box) || a.box.x0 - b.box.x0);
  const out: OcrWord[] = [];
  for (const w of inBand) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(cy(prev.box) - cy(w.box)) < textH * 0.5 && w.box.x0 - prev.box.x1 < textH * 0.6 && w.box.x0 >= prev.box.x0) {
      out[out.length - 1] = {
        text: prev.text + w.text,
        confidence: Math.min(prev.confidence, w.confidence),
        box: { x0: prev.box.x0, y0: Math.min(prev.box.y0, w.box.y0), x1: Math.max(prev.box.x1, w.box.x1), y1: Math.max(prev.box.y1, w.box.y1) },
      };
    } else out.push(w);
  }
  return out;
}