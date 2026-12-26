/**
 * Reconstructed photo table → extraction lines. Each value keeps its evidence: every OCR reading,
 * how the value was settled, and where it sits on the original photograph or rendered PDF page.
 */
import type {
  DocFieldValidationStatus,
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
  DocIntelligenceProvenance,
  DocLotFlag,
} from '../../../../../../../shared/domain/documentIntelligenceSsot.js';
import { annotateProposedLot, emptyProposedLot } from '../../../../../../../shared/domain/documentIntelligenceLotSsot.js';
import type { PhotoTableOutcome } from './photoTable.js';
import type { OcrBox } from '../geometry/ocrWords.js';
import type { Point, ReconstructedCell, ReconstructedLine, ReconstructedMark } from './tableReconstruct.js';

type OkOutcome = Extract<PhotoTableOutcome, { ok: true }>;

const round = (n: number) => Math.round(n * 10) / 10;

export function polygonBounds(poly: Point[]): { x: number; y: number; width: number; height: number } {
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x: round(x), y: round(y), width: round(Math.max(...xs) - x), height: round(Math.max(...ys) - y) };
}

/**
 * The arithmetic check proves the numbers, not the name: a description is settled only when two
 * independent readings give the same text with good confidence.
 */
function descriptionStatus(line: ReconstructedLine): DocFieldValidationStatus {
  const [top, ...rest] = line.description.candidates;
  if (!top || line.status !== 'confirmed' || top.confidence < 75) return 'WARNED';
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  return rest.some((c) => c.source !== top.source && norm(c.text) === norm(top.text)) ? 'EXTRACTED' : 'WARNED';
}

function cellStatus(line: ReconstructedLine, cell: ReconstructedCell): DocFieldValidationStatus {
  if (cell.value == null) return 'MISSING';
  return line.status === 'confirmed' && cell.basis === 'read' ? 'EXTRACTED' : 'WARNED';
}

const roundBox = (b: OcrBox) => ({ x0: round(b.x0), y0: round(b.y0), x1: round(b.x1), y1: round(b.y1) });
const roundPoly = (poly: Point[]) => poly.map((p) => ({ x: round(p.x), y: round(p.y) }));
/** At most `n` points of a path, ends kept (stored per line; full paths are hundreds of points). */
function thinPath(path: Point[], n = 16): Point[] {
  if (path.length <= n) return path;
  return Array.from({ length: n }, (_, i) => path[Math.round((i * (path.length - 1)) / (n - 1))]!);
}

/**
 * One value with its evidence. `originalText` is the OCR text the value came from (null when it was
 * computed, not read); `region`/`polygon` are on the original photo, `processedBox` on the prepared page.
 */
function cellEvidence(cell: ReconstructedCell) {
  const source = cell.value == null ? undefined : (cell.reads.find((r) => r.value === cell.value) ?? cell.reads[0]);
  return {
    value: cell.value,
    basis: cell.basis,
    originalText: cell.basis === 'derived' ? null : (source?.text ?? null),
    normalizedText: cell.value == null ? null : String(cell.value),
    confidence: cell.basis === 'derived' || !source ? null : Math.round(source.confidence),
    region: polygonBounds(cell.originalPolygon),
    polygon: roundPoly(cell.originalPolygon),
    processedBox: roundBox(cell.box),
    marks: cell.marks,
    reads: cell.reads.map((r) => ({
      text: r.text,
      value: r.value,
      confidence: Math.round(r.confidence),
      source: r.source,
      ...(r.alternate ? { alternate: true } : {}),
    })),
  };
}

type Attribute = { value: string | null; agreed: boolean; reads: Array<{ text: string; source: string; confidence: number }>; originalPolygon: Point[]; box: OcrBox };

/** An item attribute (unit, batch, expiry) with its readings and where it is printed. */
function attributeEvidence(a: Attribute, original: string | null = null, ambiguous = false) {
  return {
    value: a.value,
    basis: ambiguous ? 'ambiguous' : a.value == null ? 'unreadable' : a.agreed ? 'read' : 'conflict',
    originalText: original ?? a.reads[0]?.text ?? null,
    region: polygonBounds(a.originalPolygon),
    polygon: roundPoly(a.originalPolygon),
    processedBox: roundBox(a.box),
    marks: [] as string[],
    reads: a.reads.map((r) => ({ text: r.text, confidence: Math.round(r.confidence), source: r.source })),
  };
}

/**
 * Batch and expiry printed under the item, as one proposed lot of that item. Settled only when the
 * readings agree; otherwise proposed for confirmation. Never filled in from anywhere else.
 */
function proposedLotOf(l: ReconstructedLine, page: number, asOf: string): DocIntelligenceProposedLot[] | undefined {
  if (!l.lot) return undefined;
  const { batch, expiry } = l.lot;
  const batchNumber = batch?.value ?? null;
  const expiryDate = expiry?.iso ?? null;
  const flags: DocLotFlag[] = [];
  if (batch && !batchNumber) flags.push('MISSING_BATCH');
  if (expiry && !expiryDate) flags.push(expiry.ambiguous ? 'AMBIGUOUS_DATE' : expiry.original ? 'INVALID_DATE' : 'MISSING_EXPIRY');
  // Readings that disagree keep the lot for confirmation, even once a date order is proven later.
  if ((batchNumber && !batch!.agreed) || ((expiryDate || expiry?.ambiguous) && !expiry!.agreed)) flags.push('CONFLICTING');
  if (!batchNumber && !expiryDate && !expiry?.original) {
    return [emptyProposedLot({ sourcePage: page, quantity: l.qty.value, uom: l.unit?.value ?? null, reviewStatus: 'UNREADABLE', flags: ['UNREADABLE', ...flags], fieldConfidence: 0.1 })];
  }
  const settled = !!batch?.agreed && !!expiry?.agreed && !!batchNumber && (!!expiryDate || !!expiry?.ambiguous);
  return [
    annotateProposedLot(
      emptyProposedLot({
        batchNumber,
        expiryDate,
        expiryPrecision: expiryDate ? 'DAY' : 'UNKNOWN',
        originalExpiryText: expiry?.original ?? null,
        quantity: l.qty.value,
        uom: l.unit?.value ?? null,
        sourcePage: page,
        fieldConfidence: settled ? 0.8 : 0.4,
        reviewStatus: settled ? 'EXTRACTED' : 'NEEDS_CONFIRMATION',
        flags,
      }),
      asOf,
    ),
  ];
}

export function photoTableToExtraction(
  out: OkOutcome,
  ctx: { providerId: string; providerVersion: string; extractedAt: string; page?: number; lineOffset?: number },
): { lines: DocIntelligenceExtractedLine[]; warnings: string[]; total: number | null; totalMatchesLines: boolean } {
  const table = out.table;
  if (!table) return { lines: [], warnings: [], total: null, totalMatchesLines: false };
  const page = ctx.page ?? 1;
  const offset = ctx.lineOffset ?? 0;
  const asOf = ctx.extractedAt.slice(0, 10);
  const warnings: string[] = [...table.warnings];
  const markById = new Map<string, ReconstructedMark>(table.marks.map((m) => [m.id, m]));
  const lines = table.lines.map((l, i): DocIntelligenceExtractedLine => {
    const idx = offset + i;
    const lineNo = offset + l.index;
    const markIds = [...new Set([...l.description.marks, ...l.qty.marks, ...l.rate.marks, ...l.amount.marks])];
    const prov = (field: string, status: DocFieldValidationStatus, poly: Point[], confidence: number): DocIntelligenceProvenance => ({
      providerId: ctx.providerId,
      providerVersion: ctx.providerVersion,
      extractedAt: ctx.extractedAt,
      pageNumber: page,
      fieldPath: `lines.${idx}.${field}`,
      region: polygonBounds(poly),
      validationStatus: status,
      fieldConfidence: Math.round(confidence * 100) / 100,
    });
    if (l.status === 'review') warnings.push(`Line ${lineNo} (${l.description.text}): ${l.reasons.join('; ') || 'needs review'}`);
    const proposedLots = proposedLotOf(l, page, asOf);
    const attrProv: DocIntelligenceProvenance[] = [];
    if (l.unit) attrProv.push(prov('uom', l.unit.agreed ? 'EXTRACTED' : 'WARNED', l.unit.originalPolygon, l.unit.agreed ? 0.8 : 0.4));
    if (l.lot?.batch) attrProv.push(prov('proposedLots.0.batchNumber', l.lot.batch.agreed ? 'EXTRACTED' : 'WARNED', l.lot.batch.originalPolygon, l.lot.batch.agreed ? 0.8 : 0.3));
    if (l.lot?.expiry) attrProv.push(prov('proposedLots.0.expiryDate', l.lot.expiry.agreed ? 'EXTRACTED' : 'WARNED', l.lot.expiry.originalPolygon, l.lot.expiry.agreed ? 0.8 : 0.3));
    return {
      sourceLineNumber: lineNo,
      description: l.description.text,
      quantity: l.qty.value,
      unitPrice: l.rate.value,
      lineTotal: l.amount.value,
      uom: l.unit?.value ?? null,
      ...(proposedLots ? { proposedLots } : {}),
      raw: {
        photoTable: {
          version: out.version,
          engine: table.engine,
          engineVersion: table.engineVersion,
          page,
          /** Pixel size of the original photo the regions are drawn on. */
          photo: { width: out.original.width, height: out.original.height },
          status: l.status,
          confidence: l.confidence,
          reasons: l.reasons,
          notes: l.notes,
          description: {
            text: l.description.text,
            originalText: l.description.candidates[0]?.text ?? null,
            candidates: l.description.candidates,
            region: polygonBounds(l.description.originalPolygon),
            polygon: roundPoly(l.description.originalPolygon),
            processedBox: roundBox(l.description.box),
            marks: l.description.marks,
          },
          quantity: cellEvidence(l.qty),
          unitPrice: cellEvidence(l.rate),
          lineTotal: cellEvidence(l.amount),
          ...(l.unit ? { unit: attributeEvidence(l.unit) } : {}),
          ...(l.lot?.batch ? { batch: attributeEvidence(l.lot.batch) } : {}),
          ...(l.lot?.expiry ? { expiry: attributeEvidence(l.lot.expiry, l.lot.expiry.original, l.lot.expiry.ambiguous) } : {}),
          marks: markIds
            .map((id) => markById.get(id))
            .filter((m): m is ReconstructedMark => !!m)
            .map((m) => ({ id: m.id, kind: m.kind, why: m.why, polygon: roundPoly(m.originalPolygon), path: roundPoly(thinPath(m.originalPath)) })),
        },
      },
      provenance: [
        prov('description', descriptionStatus(l), l.description.originalPolygon, (l.description.candidates[0]?.confidence ?? 0) / 100),
        prov('quantity', cellStatus(l, l.qty), l.qty.originalPolygon, l.confidence),
        prov('unitPrice', cellStatus(l, l.rate), l.rate.originalPolygon, l.confidence),
        prov('lineTotal', cellStatus(l, l.amount), l.amount.originalPolygon, l.confidence),
        ...attrProv,
      ],
    };
  });
  const review = table.lines.filter((l) => l.status === 'review').length;
  const g = out.geometry;
  warnings.unshift(
    `Photo table: ${table.lines.length} line(s) read, ${table.lines.length - review} confirmed by qty × rate = amount, ${review} need review.` +
      (table.total.printed != null ? ` Line amounts ${table.total.matches ? 'match' : 'do not match'} the printed total ${table.total.printed}.` : ''),
    `Photo geometry: turned ${g.rotationDegrees}°, deskewed ${g.skewDegrees}°, scaled ×${g.scale}.`,
  );
  return { lines, warnings, total: table.total.printed, totalMatchesLines: table.total.matches };
}
