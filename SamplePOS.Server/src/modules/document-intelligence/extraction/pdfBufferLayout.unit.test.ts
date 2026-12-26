// The subject is the text parser over pooled bytes; page OCR of the rendered page is not, and costs
// seconds per call over these repeated calls.
process.env.DOCINT_PAGE_OCR = '0';

import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = [
  'supplier-invoice-SBILL-2026-1908.pdf',
  'supplier-invoice-SBILL-2026-1970.pdf',
  'native-erp-supplier-invoice-sbill.pdf',
];
const RUNS = 12;

async function extract(buffer: Buffer, name: string): Promise<string> {
  const r = await pdfEmbeddedTextProvider.extract({
    buffer,
    detectedMimeType: 'application/pdf',
    originalFilename: name,
    kind: 'pdf',
  });
  return JSON.stringify({ header: r.header, lines: r.lines, warnings: r.warnings }, (k, v) =>
    k === 'extractedAt' ? undefined : v,
  );
}

describe('small PDFs read the same on every call, wherever Node pools their bytes', () => {
  it.each(FIXTURES)('%s: one result over repeated calls, no parser error', async (name) => {
    const bytes = readFileSync(join(here, '__fixtures__', name));
    expect(bytes.length).toBeLessThan(4096);
    const results = new Set<string>();
    const keep: Buffer[] = [];
    for (let i = 0; i < RUNS; i++) {
      // Shift Node's shared small-Buffer pool so each call lands at a different offset.
      keep.push(Buffer.allocUnsafe(1 + ((i * 613) % 3500)));
      const copy = Buffer.from(bytes);
      const result = await extract(copy, name);
      expect(result).not.toMatch(/bad XRef|Invalid number|Illegal character/);
      results.add(result);
    }
    expect(results.size).toBe(1);
    expect(keep.length).toBe(RUNS);
  });
});
