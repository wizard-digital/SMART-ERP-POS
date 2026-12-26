/**
 * Permanent regression: a phone photograph of a monitor showing this app's own supplier invoice
 * SBILL-2026-1908 (headings "Product/Service | Qty | Unit Cost | Total", a summary panel with
 * Total / Paid / Balance above the table, the mouse pointer over the Total line), scored against
 * operator-confirmed ground truth.
 *
 * The photo stays outside the repository (tenant document). Put it at
 *   %USERPROFILE%/.samplepos-fixtures/docint/sbill-1908-screen-photo.jpeg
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
const truth = JSON.parse(fs.readFileSync(path.join(here, '__fixtures__', 'sbill-1908.groundtruth.json'), 'utf8')) as {
  fixture: string;
  fixtureSha256Prefix: string;
  document: { number: string; supplier: string; subtotal: number; total: number; paid: number; balance: number };
  lines: GroundTruthLine[];
};
const dir = process.env.DOCINT_FIXTURE_DIR || path.join(os.homedir(), '.samplepos-fixtures', 'docint');
const photoPath = path.join(dir, truth.fixture);
const present = fs.existsSync(photoPath);
if (!present) console.warn(`[sbill-1908 regression] SKIPPED — fixture not found at ${photoPath}`);

(present ? describe : describe.skip)('photo table — SBILL-2026-1908 screen photograph', () => {
  it('reads all 5 lines through qty × unit cost = total and takes the total the lines and subtotal agree on', async () => {
    const buffer = fs.readFileSync(photoPath);
    expect(createHash('sha256').update(buffer).digest('hex').toUpperCase().startsWith(truth.fixtureSha256Prefix)).toBe(true);

    const out = await extractPhotoTable(buffer);
    if (!out.ok) throw new Error(out.reason);
    const table = out.table!;
    expect(table).not.toBeNull();

    // This app's headings give all three numeric columns.
    expect(table.columns.map((c) => c.kind)).toEqual(['description', 'qty', 'rate', 'amount']);
    expect(table.warnings.filter((w) => /column heading/.test(w))).toEqual([]);

    const score = scoreTable(table.lines, truth.lines);
    const report = score.rows.map((r) => `${r.truth.description}: ${Object.entries(r.cells).map(([f, c]) => `${f}=${c.shown}(${c.outcome})`).join(' ')}`);
    console.log(`[sbill-1908] ${JSON.stringify(score.counts)} valuesRight=${score.valuesRight}/15 confirmedRows=${score.rowsFullyCorrect}\n${report.join('\n')}`);

    expect(score.counts.incorrect).toBe(0);
    expect(score.spurious).toEqual([]);
    expect(score.missing).toBe(0);
    // Exactly the 5 products: the summary panel and payment rows are not line items.
    expect(table.lines).toHaveLength(truth.lines.length);
    expect(score.rows.map((r) => r.line)).toEqual(truth.lines.map((_, i) => i + 1));
    expect(score.valuesRight).toBe(15);
    expect(score.rowsFullyCorrect).toBe(5);
    for (const l of table.lines) {
      expect(l.status).toBe('confirmed');
      expect([l.qty.basis, l.rate.basis, l.amount.basis]).toEqual(['read', 'read', 'read']);
      expect(l.qty.value! * l.rate.value!).toBeCloseTo(l.amount.value!, 2);
      // Quantities print as "1 EA"; the unit stays in the qty column, not in the description.
      expect(l.description.text).not.toMatch(/\bEA\b/);
    }

    // Total: the subtotal and total lines agree with the line sum (the pointer over the Total line
    // does not decide it), and the paid / balance figures are never taken as the total.
    const sum = truth.lines.reduce((s, l) => s + l.amount, 0);
    expect(sum).toBe(truth.document.subtotal);
    expect(table.total.printed).toBe(truth.document.total);
    expect(table.total.sumOfLines).toBe(truth.document.total);
    expect(table.total.matches).toBe(true);
    const readValues = table.total.reads.filter((r) => !r.alternate).map((r) => r.value);
    expect(readValues).not.toContain(truth.document.paid);
    expect(readValues).not.toContain(truth.document.balance);
    expect(new Set(table.total.reads.map((r) => Math.round(r.box!.y0 / 20))).size).toBeGreaterThanOrEqual(2);
    expect(table.warnings.filter((w) => /total/i.test(w))).toEqual([]);

    expect(table.headerText).toContain(truth.document.number);
    expect(table.headerText).toContain(truth.document.supplier);
  }, 300_000);
});
