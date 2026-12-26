/**
 * Permanent regression: the WhatsApp photograph of Biogen Pharma bill 5851 (rotated, curved,
 * handwritten ticks through qty/rate, a foreign sheet at the edge, a signature below the totals),
 * scored against manually verified ground truth.
 *
 * The photo stays outside the repository (tenant document). Put it at
 *   %USERPROFILE%/.samplepos-fixtures/docint/biogen-5851-photo.jpeg
 * or set DOCINT_FIXTURE_DIR. Without it this suite is skipped, and says so.
 */
import { describe, expect, it } from '@jest/globals';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractPhotoTable } from './photoTable.js';
import { scoreTable, type GroundTruthLine } from './tableScoring.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const truth = JSON.parse(fs.readFileSync(path.join(here, '__fixtures__', 'biogen-5851.groundtruth.json'), 'utf8')) as {
  fixture: string;
  fixtureSha256Prefix: string;
  document: { total: number; date: string };
  lines: GroundTruthLine[];
  marks: { qtyCellsCrossedByHandwriting: number[]; signatures: number };
};
const dir = process.env.DOCINT_FIXTURE_DIR || path.join(os.homedir(), '.samplepos-fixtures', 'docint');
const photoPath = path.join(dir, truth.fixture);
const present = fs.existsSync(photoPath);
if (!present) console.warn(`[biogen-5851 regression] SKIPPED — fixture not found at ${photoPath}`);

(present ? describe : describe.skip)('photo table — Biogen 5851 WhatsApp photograph', () => {
  it('reconstructs all 17 lines against verified ground truth with no wrong value presented as confirmed', async () => {
    const buffer = fs.readFileSync(photoPath);
    expect(createHash('sha256').update(buffer).digest('hex').toUpperCase().startsWith(truth.fixtureSha256Prefix)).toBe(true);

    const out = await extractPhotoTable(buffer);
    if (!out.ok) throw new Error(out.reason);
    const table = out.table!;
    expect(table).not.toBeNull();
    expect(out.geometry.rotationDegrees).toBe(270);

    const score = scoreTable(table.lines, truth.lines);
    const report = score.rows.map((r) => `${r.truth.description}: ${Object.entries(r.cells).map(([f, c]) => `${f}=${c.shown}(${c.outcome})`).join(' ')}`);
    console.log(`[biogen-5851] ${JSON.stringify(score.counts)} valuesRight=${score.valuesRight}/51 confirmedRows=${score.rowsFullyCorrect}\n${report.join('\n')}`);

    // Failure conditions from the specification.
    expect(score.counts.incorrect).toBe(0);
    expect(score.spurious).toEqual([]);
    expect(score.missing).toBe(0);
    // Every product row is associated with its own ground-truth row, in order.
    expect(score.rows.map((r) => r.line)).toEqual(truth.lines.map((_, i) => i + 1));
    // Proven state on this photo; any regression fails.
    expect(score.valuesRight).toBe(51);
    expect(score.rowsFullyCorrect).toBeGreaterThanOrEqual(12);

    // Confirmed rows satisfy the business rule; review rows say why.
    for (const l of table.lines) {
      if (l.status === 'confirmed') {
        expect(l.qty.value! * l.rate.value!).toBeCloseTo(l.amount.value!, 2);
        expect([l.qty.basis, l.rate.basis, l.amount.basis]).toEqual(['read', 'read', 'read']);
      } else {
        expect(l.reasons.length).toBeGreaterThan(0);
      }
    }

    // Printed total read and reconciled with the lines.
    expect(table.total.printed).toBe(truth.document.total);
    expect(table.total.matches).toBe(true);

    // Nothing from the foreign sheet at the right edge: every amount reading lies inside the amount column.
    const amountCol = table.columns.find((c) => c.kind === 'amount')!;
    for (const l of table.lines) for (const r of l.amount.reads) if (r.box) expect(r.box.x1).toBeLessThanOrEqual(amountCol.x1 + 1);

    // Evidence maps to the original photograph: inside it, rows run right-to-left (the photo is
    // turned 90° counter-clockwise) and qty → rate → amount run top-to-bottom.
    const centre = (poly: Array<{ x: number; y: number }>) => ({ x: poly.reduce((s, p) => s + p.x, 0) / 4, y: poly.reduce((s, p) => s + p.y, 0) / 4 });
    for (const l of table.lines) {
      for (const c of [l.qty, l.rate, l.amount]) {
        for (const p of c.originalPolygon) {
          expect(p.x).toBeGreaterThanOrEqual(-2);
          expect(p.y).toBeGreaterThanOrEqual(-2);
          expect(p.x).toBeLessThanOrEqual(out.original.width + 2);
          expect(p.y).toBeLessThanOrEqual(out.original.height + 2);
        }
      }
      const [q, r, a] = [l.qty, l.rate, l.amount].map((c) => centre(c.originalPolygon));
      expect(q!.y).toBeLessThan(r!.y);
      expect(r!.y).toBeLessThan(a!.y);
    }
    for (let i = 1; i < table.lines.length; i++) {
      expect(centre(table.lines[i]!.amount.originalPolygon).x).toBeLessThan(centre(table.lines[i - 1]!.amount.originalPolygon).x);
    }

    // Marks: ticks through the values are handwriting, never deletions or table borders.
    const byId = new Map(table.marks.map((m) => [m.id, m]));
    const kindsOf = (ids: string[]) => ids.map((id) => byId.get(id)?.kind);
    const crossedQty = table.lines.filter((l) => l.qty.marks.length > 0).map((l) => l.index);
    expect(crossedQty).toEqual(truth.marks.qtyCellsCrossedByHandwriting);
    for (const l of table.lines) {
      for (const ids of [l.qty.marks, l.rate.marks, l.amount.marks, l.description.marks]) {
        for (const k of kindsOf(ids)) expect(['handwritten-stroke', 'handwritten-annotation', 'underline']).toContain(k);
      }
      // A crossed row is still a row: nothing struck out was dropped or treated as deleted.
      expect(l.notes.concat(l.reasons).join(' ')).not.toMatch(/deleted|removed/i);
    }
    const itemTop = Math.min(...table.lines.map((l) => l.description.box.y0));
    const itemBottom = Math.max(...table.lines.flatMap((l) => [l.qty.box.y1, l.rate.box.y1, l.amount.box.y1, l.description.box.y1]));
    const rules = table.marks.filter((m) => m.kind === 'printed-rule');
    expect(rules.filter((m) => m.box.x1 - m.box.x0 > (amountCol.x1 - table.columns[0]!.x0) * 0.7).length).toBeGreaterThanOrEqual(2);
    for (const m of rules) {
      const y = (m.box.y0 + m.box.y1) / 2;
      expect({ rule: m.id, insideItemRows: y > itemTop + table.layout.rowPitch && y < itemBottom - table.layout.rowPitch }).toEqual({ rule: m.id, insideItemRows: false });
    }
    // The signature sits below the totals and is not a line item.
    const signatures = table.marks.filter((m) => m.kind === 'signature');
    expect(signatures).toHaveLength(truth.marks.signatures);
    expect(signatures[0]!.box.y0).toBeGreaterThan(itemBottom);
    expect(signatures[0]!.box.y1 - signatures[0]!.box.y0).toBeGreaterThan(table.layout.textHeight * 6);
    // Every mark's evidence lies on the photograph.
    for (const m of table.marks) {
      for (const p of [...m.originalPolygon, ...m.originalPath]) {
        expect(p.x >= 0 && p.x <= out.original.width && p.y >= 0 && p.y <= out.original.height).toBe(true);
      }
    }

    // Staged work: the fast orientation check decided; second reads only where rows were unsettled.
    expect(out.geometry.steps.find((s) => s.name === 'orientation')!.detail).toMatch(/text-line strip/);
    expect(table.stages.cellCrops).toBeLessThanOrEqual(120);
    expect(table.stages.secondReadRows).toBeLessThanOrEqual(10);
    // A row settled on the first read is never re-read, so every review row had its second read.
    expect(table.stages.secondReadRows).toBeGreaterThanOrEqual(table.lines.filter((l) => l.status === 'review').length);
    // Header text is read from the region above the table.
    expect(table.headerText).toMatch(/BIOGEN PHARMA LTD/);
    expect(table.headerText).toContain(truth.document.date.split('-').reverse().join('-'));
  }, 300_000);
});
