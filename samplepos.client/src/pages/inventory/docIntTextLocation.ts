import type { DocIntelligenceExtractedLine } from '@shared/domain/documentIntelligenceSsot';
import type { DocIntPdfPageText } from '../../api/documentIntelligence';
import type { PhotoField, PhotoLineEvidence, Pt } from './docIntPhotoEvidence';

type Item = DocIntPdfPageText['items'][number];

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

function rect(items: Item[]): Pt[] {
  const x0 = Math.min(...items.map((i) => i.x)) - 3;
  const y0 = Math.min(...items.map((i) => i.y)) - 3;
  const x1 = Math.max(...items.map((i) => i.x + i.width)) + 3;
  const y1 = Math.max(...items.map((i) => i.y + i.height)) + 3;
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function rowsOf(items: Item[]): Item[][] {
  const rows: Item[][] = [];
  const sorted = [...items].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2) || a.x - b.x);
  for (const item of sorted) {
    const cy = item.y + item.height / 2;
    const row = rows.find((r) => {
      const first = r[0]!;
      const fy = first.y + first.height / 2;
      return Math.abs(cy - fy) <= Math.max(4, Math.min(item.height, first.height) * 0.6);
    });
    if (row) row.push(item);
    else rows.push([item]);
  }
  return rows.map((r) => r.sort((a, b) => a.x - b.x));
}

/** Narrow an item to the part of its text that contains the needle. */
function subItem(item: Item, needle: string): Item {
  const target = norm(needle);
  if (!target) return item;
  let compact = '';
  const map: number[] = [];
  for (let i = 0; i < item.text.length; i++) {
    const ch = norm(item.text[i]);
    for (const c of ch) {
      compact += c;
      map.push(i);
    }
  }
  const at = compact.indexOf(target);
  if (at < 0 || !item.text.length) return item;
  const start = map[at]!;
  const end = map[at + target.length - 1]! + 1;
  return {
    ...item,
    x: item.x + (item.width * start) / item.text.length,
    width: (item.width * (end - start)) / item.text.length,
    text: item.text.slice(start, end),
  };
}

function findText(row: Item[], needle: unknown): Item[] | null {
  const target = norm(needle);
  if (!target) return null;
  for (let i = 0; i < row.length; i++) {
    let joined = '';
    for (let j = i; j < row.length && j < i + 12; j++) {
      joined += norm(row[j]!.text);
      if (joined.includes(target)) {
        if (i === j) return [subItem(row[i]!, String(needle))];
        return row.slice(i, j + 1);
      }
      if (joined.length > target.length + 80) break;
    }
  }
  return null;
}

function findNumber(row: Item[], value: number | null | undefined, exclude: Item[] = []): Item[] | null {
  if (value == null || !Number.isFinite(value)) return null;
  for (const item of row) {
    if (exclude.includes(item)) continue;
    const re = /-?\d[\d,]*(?:\.\d+)?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(item.text))) {
      const n = Number(m[0].replace(/,/g, ''));
      if (Math.abs(n - value) < 0.000001) {
        return [{
          ...item,
          x: item.x + (item.width * m.index) / item.text.length,
          width: (item.width * m[0].length) / item.text.length,
          text: m[0],
        }];
      }
    }
  }
  return null;
}

function descriptionMatch(rows: Item[][], description: string | null | undefined): number[] {
  const target = norm(description);
  if (!target) return [];
  const exact: number[] = [];
  rows.forEach((r, i) => {
    if (norm(r.map((x) => x.text).join(' ')).includes(target)) exact.push(i);
  });
  if (exact.length) return exact;

  const tokens = String(description ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
  if (!tokens.length) return [];
  let best = 0;
  let hits: number[] = [];
  rows.forEach((r, i) => {
    const text = norm(r.map((x) => x.text).join(' '));
    const score = tokens.filter((t) => text.includes(t)).length / tokens.length;
    if (score > best) {
      best = score;
      hits = [i];
    } else if (score === best && score > 0) hits.push(i);
  });
  return best >= 0.6 ? hits : [];
}

/** Locate a line on a PDF with embedded text. Returns null when the line cannot be found. */
export function locateTextLine(
  page: DocIntPdfPageText,
  line: DocIntelligenceExtractedLine,
  allLines: DocIntelligenceExtractedLine[],
  exactOnly = false,
): PhotoLineEvidence | null {
  const rows = rowsOf(page.items);
  const target = norm(line.description);
  const matches = exactOnly
    ? rows.flatMap((r, i) => (target && norm(r.map((x) => x.text).join(' ')).includes(target) ? [i] : []))
    : descriptionMatch(rows, line.description);
  if (!matches.length) return null;

  const same = allLines.filter(
    (l) =>
      norm(l.description) === norm(line.description) &&
      (l.provenance?.find((p) => p.pageNumber)?.pageNumber ?? page.page) === page.page,
  );
  const occurrence = Math.max(0, same.findIndex((l) => l.sourceLineNumber === line.sourceLineNumber));
  let rowIndex = matches[Math.min(occurrence, matches.length - 1)]!;

  // Prefer the occurrence whose amounts also agree, when several rows share a description.
  if (matches.length > 1 && same.length <= 1) {
    const scored = matches.find((i) => findNumber(rows[i]!, line.lineTotal) != null);
    if (scored != null) rowIndex = scored;
  }
  const row = rows[rowIndex]!;
  const values: PhotoLineEvidence['values'] = [];
  const push = (field: PhotoField, label: string, found: Item[] | null) => {
    if (!found?.length) return;
    values.push({
      field,
      label,
      basis: 'read',
      originalText: found.map((f) => f.text).join(' '),
      crossed: false,
      polygon: rect(found),
    });
  };

  let desc = findText(row, line.description);
  if (!desc) {
    const tokens = String(line.description ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
    const found = row.filter((item) => tokens.some((t) => norm(item.text).includes(t)));
    desc = found.length ? found : null;
  }
  push('description', 'Product', desc);

  // Search numeric columns to the right of the description so digits inside a product name
  // are not highlighted as quantities.
  const descEnd = desc?.length ? Math.max(...desc.map((d) => d.x + d.width)) : -Infinity;
  const right = row.filter((item) => item.x + item.width > descEnd + 1).map((item) => {
    if (item.x >= descEnd - 1) return item;
    const cut = Math.min(item.text.length, Math.round(((descEnd - item.x) / (item.width || 1)) * item.text.length));
    return { ...item, text: item.text.slice(cut), x: item.x + (item.width * cut) / item.text.length, width: item.width * (1 - cut / item.text.length) };
  });

  const quantity = findNumber(right, line.quantity);
  push('quantity', 'Qty', quantity);

  const unit = line.uom
    ? right.find((item) => {
        const words = item.text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        return words.includes(norm(line.uom)) || norm(item.text) === norm(line.uom);
      })
    : undefined;
  if (unit) push('unit', 'Unit', [subItem(unit, String(line.uom))]);

  const remainingAfter = (found: Item[] | null): Item[] => {
    if (!found?.length) return right;
    const f = found[0]!;
    return right
      .filter((item) => item.x + item.width > f.x + f.width + 0.5)
      .map((item) => {
        if (item.x >= f.x + f.width - 0.5) return item;
        const end = f.x + f.width;
        const cut = Math.min(item.text.length, Math.round(((end - item.x) / (item.width || 1)) * item.text.length));
        return {
          ...item,
          text: item.text.slice(cut),
          x: item.x + (item.width * cut) / item.text.length,
          width: item.width * (1 - cut / item.text.length),
        };
      });
  };

  let cost = findNumber(remainingAfter(quantity), line.unitPrice);
  if (!cost) cost = findNumber(right, line.unitPrice);
  push('unitPrice', 'Unit cost', cost);
  let total = findNumber(remainingAfter(cost ?? quantity), line.lineTotal);
  if (!total) total = findNumber(right, line.lineTotal);
  push('lineTotal', 'Line total', total);

  const lot = line.proposedLots?.[0];
  if (lot) {
    const nearby = rows.slice(rowIndex, rowIndex + 3);
    for (const [field, label, needles] of [
      ['batch', 'Batch', [lot.batchNumber]],
      ['expiry', 'Expiry', [lot.originalExpiryText, lot.expiryDate]],
    ] as const) {
      let found: Item[] | null = null;
      for (const r of nearby) {
        for (const n of needles) {
          if (n && !found) found = findText(r, n);
        }
        if (found) break;
      }
      push(field, label, found);
    }
  }
  if (!values.length) return null;
  return {
    status: 'confirmed',
    needsConfirm: false,
    confirmed: false,
    page: page.page,
    photo: { width: page.width, height: page.height },
    values,
    marks: [],
    reasons: [],
    notes: [],
  };
}
