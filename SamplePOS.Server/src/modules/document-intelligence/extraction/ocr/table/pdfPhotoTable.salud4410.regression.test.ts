/**
 * Permanent regression: a phone photograph of a printed two-page supplier invoice (42 items, each
 * with Batch and Expiry lines under it, a "per" unit column, handwriting and a stamp) saved as an
 * image-only PDF. Scored against ground truth for every row and field.
 *
 * The PDF stays outside the repository (tenant document). Put it at
 *   %USERPROFILE%/.samplepos-fixtures/docint/salud-4410-scan.pdf
 * or set DOCINT_FIXTURE_DIR. Without it this suite is skipped, and says so.
 *
 * Business invariants are exact (no row carries another row's values, no wrong money value presented
 * as settled, no batch/expiry text as a product or in a name, pages and numbering continuous). Field
 * accuracy floors are the measured result of this engine on this scan, so a regression fails.
 */
import { describe, expect, it } from '@jest/globals';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractPhotoTable } from './photoTable.js';
import { extractImagePdfTable } from './pdfPhotoTable.js';
import { formatInvoiceScore, scoreInvoice, type InvoiceTruthLine } from './invoiceScoring.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const truth = JSON.parse(fs.readFileSync(path.join(here, '__fixtures__', 'salud-4410.groundtruth.json'), 'utf8')) as {
  fixture: string;
  fixtureSha256Prefix: string;
  document: { number: string; total: number; pages: number; pageSums: number[] };
  lines: InvoiceTruthLine[];
};
const dir = process.env.DOCINT_FIXTURE_DIR || path.join(os.homedir(), '.samplepos-fixtures', 'docint');
const pdfPath = path.join(dir, truth.fixture);
const present = fs.existsSync(pdfPath);
if (!present) console.warn(`[salud-4410 regression] SKIPPED — fixture not found at ${pdfPath}`);

(present ? describe : describe.skip)('image-only PDF table — two-page invoice 4410', () => {
  it('reads all 42 rows in page order, each with its own values, and flags what it could not settle', async () => {
    const buffer = fs.readFileSync(pdfPath);
    expect(createHash('sha256').update(buffer).digest('hex').toUpperCase().startsWith(truth.fixtureSha256Prefix)).toBe(true);

    const t = await extractImagePdfTable(buffer, { providerId: 'test', providerVersion: '1', extractedAt: '2026-12-24T00:00:00.000Z' }, extractPhotoTable);
    const lines = t.lines;
    const s = scoreInvoice(lines, truth.lines);
    console.log(formatInvoiceScore(s, { printed: t.total, truth: truth.document.total }));

    // Every printed row is one line, in order; page 2 continues page 1.
    expect(t.pages.map((p) => p.lineCount)).toEqual([23, 19]);
    expect(lines.map((l) => l.sourceLineNumber)).toEqual(truth.lines.map((l) => l.sl));
    expect(lines.map((l) => (l.raw as { photoTable: { page: number } }).photoTable.page)).toEqual(truth.lines.map((l) => l.page));
    expect(s.orderPreserved).toBe(true);
    expect(s.pagesInOrder).toBe(true);

    // Batch / Expiry text is an attribute, never a product and never in a product name.
    expect(lines.filter((l) => /\b(?:batch|bat[co]h|expiry|exp)\s*[:;.]/i.test(l.description ?? '')).map((l) => l.description)).toEqual([]);

    // No line carries another row's values; no wrong qty / rate / amount presented as settled.
    expect(s.misassociated).toBe(0);
    expect(s.silentMoneyErrors).toEqual([]);
    // No lot value settled wrongly: a batch or expiry is either right or proposed for confirmation.
    expect(s.perField.batch.wrong).toBe(0);
    expect(s.perField.expiry.wrong).toBe(0);
    // A unit shown as read must be right.
    expect(s.perField.unit.wrong).toBe(0);

    // Every value has its page region for the review screen.
    for (const l of lines) {
      for (const f of ['quantity', 'unitPrice', 'lineTotal']) {
        const p = l.provenance?.find((x) => x.fieldPath === `lines.${l.sourceLineNumber - 1}.${f}`);
        expect(p?.pageNumber).toBe((l.raw as { photoTable: { page: number } }).photoTable.page);
        expect(p?.region?.width).toBeGreaterThan(0);
      }
    }

    // The printed total is under a stamp and not machine-readable on this scan: it is reported as
    // not read rather than invented, and never as another number.
    expect(t.total === null || t.total === truth.document.total).toBe(true);

    // Measured accuracy on this scan (regression floors).
    expect(s.accounted).toBeGreaterThanOrEqual(41);
    expect(s.moneyRowsCorrect).toBeGreaterThanOrEqual(32);
    expect(s.perField.qty.correct).toBeGreaterThanOrEqual(33);
    expect(s.perField.rate.correct).toBeGreaterThanOrEqual(33);
    expect(s.perField.amount.correct).toBeGreaterThanOrEqual(38);
    expect(s.perField.unit.correct).toBeGreaterThanOrEqual(30);
    expect(s.perField.expiry.correct).toBeGreaterThanOrEqual(8);
    expect(s.descriptionClose).toBeGreaterThanOrEqual(30);
  }, 900_000);
});
