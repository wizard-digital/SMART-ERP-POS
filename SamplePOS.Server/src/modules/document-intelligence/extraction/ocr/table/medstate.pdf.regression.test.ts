/**
 * Permanent regression: the Medstate two-page supplier invoice — a scanned PDF with no embedded
 * text. 27 lines; batch and expiry printed in their own column; unit in its own column; the totals
 * block on page 2 only.
 *
 * The PDF stays outside the repository. Put it at
 *   %USERPROFILE%/.samplepos-fixtures/docint/medstate-2page-invoice.pdf
 * or set DOCINT_FIXTURE_DIR. Without it this suite is skipped, and says so.
 */
process.env.DOCINT_PAGE_OCR = '1';

import { describe, expect, it } from '@jest/globals';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { linesInDocumentDateOrder } from '../../../../../../../shared/domain/documentIntelligenceLotSsot.js';
import { pdfEmbeddedTextProvider } from '../../pdfEmbeddedTextProvider.js';
import { textSimilarity } from './tableScoring.js';

type TruthLine = { description: string; qty: number; rate: number; amount: number; unit: string; batch: string; expiry: string };
const here = path.dirname(fileURLToPath(import.meta.url));
const truth = JSON.parse(fs.readFileSync(path.join(here, '__fixtures__', 'medstate-2page.groundtruth.json'), 'utf8')) as {
  fixture: string;
  fixtureSha256Prefix: string;
  document: { total: number; taxTotal: number };
  lines: TruthLine[];
};
const dir = process.env.DOCINT_FIXTURE_DIR || path.join(os.homedir(), '.samplepos-fixtures', 'docint');
const pdfPath = path.join(dir, truth.fixture);
const present = fs.existsSync(pdfPath);
if (!present) console.warn(`[medstate regression] SKIPPED — fixture not found at ${pdfPath}`);
const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

(present ? describe : describe.skip)('Medstate two-page invoice (scanned PDF)', () => {
  it('reads every line with its own values, batch, expiry and unit, adding up to the printed total', async () => {
    const buffer = fs.readFileSync(pdfPath);
    expect(createHash('sha256').update(buffer).digest('hex').toUpperCase().startsWith(truth.fixtureSha256Prefix)).toBe(true);
    const r = await pdfEmbeddedTextProvider.extract({ kind: 'pdf', buffer, detectedMimeType: 'application/pdf', originalFilename: 'medstate.pdf' });

    expect(r.providerId).toBe('pdf-embedded-text');
    // Totals block is on page 2 only.
    expect(r.header.total).toBe(truth.document.total);
    expect(r.header.taxTotal).toBe(truth.document.taxTotal);
    expect(r.warnings.join('\n')).toContain('All 2 pages: line amounts add up to the printed total 1249045.75.');
    expect(r.warnings.join('\n')).not.toMatch(/Line amounts add up to [\d.]+, the printed total is/);

    // The persist step settles d/m dates by the order the document proves (31/07/2029 is DMY).
    const lines = linesInDocumentDateOrder(r.lines, r.header);
    expect(lines).toHaveLength(truth.lines.length);
    const pages = [...Array(19).fill(1), ...Array(8).fill(2)];
    expect(lines.map((l) => (l.raw as { photoTable?: { page?: number } })?.photoTable?.page)).toEqual(pages);
    lines.forEach((l, i) => expect(new Set((l.provenance ?? []).map((p) => p.pageNumber))).toEqual(new Set([pages[i]])));

    let descExact = 0;
    let batchRight = 0;
    lines.forEach((l, i) => {
      const t = truth.lines[i]!;
      const lot = l.proposedLots?.[0];
      expect(l.sourceLineNumber).toBe(i + 1);
      // Money: every printed value, unchanged.
      expect([l.quantity, l.unitPrice, l.lineTotal]).toEqual([t.qty, t.rate, t.amount]);
      // A batch code or expiry is never part of the product name.
      expect(norm(l.description)).not.toContain(norm(t.batch));
      expect(l.description ?? '').not.toMatch(/\bexp\b|\d{1,2}\/\d{1,2}\/\d{4}/i);
      expect(textSimilarity(l.description ?? '', t.description)).toBeGreaterThanOrEqual(0.8);
      if (textSimilarity(l.description ?? '', t.description) === 1) descExact++;
      // Unit, batch and expiry are this line's own.
      expect(norm(l.uom)).toBe(norm(t.unit));
      expect(lot?.expiryDate).toBe(t.expiry);
      if (lot?.batchNumber === t.batch) batchRight++;
      // A batch read wrong is never settled silently.
      else expect(lot?.reviewStatus).not.toBe('EXTRACTED');
    });
    expect(descExact).toBeGreaterThanOrEqual(26);
    expect(batchRight).toBeGreaterThanOrEqual(25);

    const sum = Math.round(lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0) * 100) / 100;
    expect(sum).toBe(truth.document.total);
  }, 300_000);
});
