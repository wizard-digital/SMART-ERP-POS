/**
 * Photo-read line evidence (stored by the server under `raw.photoTable`) as the review screen needs it:
 * how each value was settled, what crossed it, and where it sits on the original photo.
 */
import { docIntPhotoReviewLine, type DocIntelligenceExtractedLine } from '@shared/domain/documentIntelligenceSsot';

export type Pt = { x: number; y: number };
export type PhotoField = 'description' | 'quantity' | 'unitPrice' | 'lineTotal' | 'unit' | 'batch' | 'expiry';
const FIELDS: PhotoField[] = ['description', 'quantity', 'unit', 'unitPrice', 'lineTotal', 'batch', 'expiry'];

export type PhotoValueEvidence = {
  field: PhotoField;
  label: string;
  /** read: printed value read; computed: not printed clearly, worked out from the other two. */
  /** ambiguous: a date read clearly whose day and month could be either way round. */
  basis: 'read' | 'computed' | 'unreadable' | 'conflict' | 'corrected' | 'ambiguous';
  originalText: string | null;
  crossed: boolean;
  polygon: Pt[];
};

export type PhotoMarkEvidence = { id: string; kind: string; why: string; polygon: Pt[]; path: Pt[] };

export type PhotoLineEvidence = {
  status: 'confirmed' | 'review';
  needsConfirm: boolean;
  confirmed: boolean;
  /** Page of a PDF the regions are on (1 for a photo). */
  page: number;
  photo: { width: number; height: number } | null;
  values: PhotoValueEvidence[];
  marks: PhotoMarkEvidence[];
  reasons: string[];
  notes: string[];
};

type RawCell = { basis?: string; originalText?: string | null; marks?: string[]; polygon?: Pt[] };
type RawPhoto = {
  status?: string;
  page?: number;
  photo?: { width?: number; height?: number };
  reasons?: string[];
  notes?: string[];
  description?: RawCell & { text?: string };
  quantity?: RawCell;
  unitPrice?: RawCell;
  lineTotal?: RawCell;
  unit?: RawCell;
  batch?: RawCell;
  expiry?: RawCell;
  marks?: PhotoMarkEvidence[];
};

const LABEL: Record<PhotoField, string> = {
  description: 'Product',
  quantity: 'Qty',
  unitPrice: 'Unit cost',
  lineTotal: 'Line total',
  unit: 'Unit',
  batch: 'Batch',
  expiry: 'Expiry',
};

const isPoly = (p: unknown): p is Pt[] =>
  Array.isArray(p) && p.length >= 3 && p.every((q) => q && Number.isFinite((q as Pt).x) && Number.isFinite((q as Pt).y));

function basisOf(field: PhotoField, cell: RawCell): PhotoValueEvidence['basis'] {
  if (field === 'description') return 'read';
  switch (cell.basis) {
    case 'derived':
      return 'computed';
    case 'unreadable':
    case 'conflict':
    case 'corrected':
    case 'ambiguous':
      return cell.basis;
    default:
      return 'read';
  }
}

/** Null for lines that were not read from a photo table. */
export function photoLineEvidence(line: Pick<DocIntelligenceExtractedLine, 'raw' | 'reviewConfirmed'> | null | undefined): PhotoLineEvidence | null {
  const raw = (line?.raw as { photoTable?: RawPhoto } | undefined)?.photoTable;
  if (!raw || (raw.status !== 'confirmed' && raw.status !== 'review')) return null;
  const values: PhotoValueEvidence[] = [];
  for (const field of FIELDS) {
    const cell = raw[field];
    if (!cell || !isPoly(cell.polygon)) continue;
    values.push({
      field,
      label: LABEL[field],
      basis: basisOf(field, cell),
      originalText: field === 'description' ? (cell.originalText ?? (cell as { text?: string }).text ?? null) : (cell.originalText ?? null),
      crossed: (cell.marks ?? []).length > 0,
      polygon: cell.polygon,
    });
  }
  const w = Number(raw.photo?.width);
  const h = Number(raw.photo?.height);
  const needsConfirm = docIntPhotoReviewLine(line!);
  return {
    status: raw.status,
    needsConfirm,
    confirmed: line?.reviewConfirmed === true,
    page: Number.isInteger(raw.page) && raw.page! >= 1 ? raw.page! : 1,
    photo: w > 0 && h > 0 ? { width: w, height: h } : null,
    values,
    marks: (raw.marks ?? []).filter((m) => isPoly(m.polygon)),
    reasons: raw.reasons ?? [],
    notes: raw.notes ?? [],
  };
}

export type HighlightRegion = { key: string; polygon: Pt[]; tone: 'selected' | 'line' | 'mark'; label: string };

/**
 * What to draw on the photo for a selected line: the chosen value strongly, the line's other values
 * lightly, and the handwritten marks crossing it.
 */
export function highlightRegions(ev: PhotoLineEvidence, field: PhotoField | null): HighlightRegion[] {
  const out: HighlightRegion[] = ev.values.map((v) => ({
    key: v.field,
    polygon: v.polygon,
    tone: v.field === field ? 'selected' : 'line',
    label: v.label,
  }));
  for (const m of ev.marks) out.push({ key: m.id, polygon: m.polygon, tone: 'mark', label: m.why });
  // Selected last so it draws on top.
  return out.sort((a, b) => Number(a.tone === 'selected') - Number(b.tone === 'selected'));
}

export function basisLabel(v: PhotoValueEvidence): string {
  const base =
    v.basis === 'computed'
      ? 'computed — not printed clearly'
      : v.basis === 'unreadable'
        ? 'not readable'
        : v.basis === 'conflict'
          ? 'readings disagree'
          : v.basis === 'ambiguous'
            ? `read as ${v.originalText ?? '?'}; day and month could be either way round`
          : v.basis === 'corrected'
            ? `read as ${v.originalText ?? '?'}, adjusted to fit the line`
            : 'read';
  return v.crossed ? `${base}; crossed by a handwritten stroke` : base;
}

export const svgPoints = (poly: Pt[]) => poly.map((p) => `${p.x},${p.y}`).join(' ');
