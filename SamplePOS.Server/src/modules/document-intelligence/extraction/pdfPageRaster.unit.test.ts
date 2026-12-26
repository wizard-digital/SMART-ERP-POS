/**
 * Page images handed to OCR must carry the page's text. PDFs that use the standard
 * (non-embedded) Helvetica — every PDF this system prints — rendered blank before.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { rasterizePdfPages } from './pdfPageRaster.js';

const fixture = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', name));

/** Near-black pixels in the page body (below the coloured banner); bars and boxes are never this dark. */
async function textPixels(png: Buffer): Promise<number> {
  const img = await loadImage(png);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const top = Math.round(img.height * 0.15);
  const { data } = ctx.getImageData(0, top, img.width, Math.round(img.height * 0.5));
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]! < 80) dark++;
  }
  return dark;
}

describe('rasterizePdfPages', () => {
  it.each(['supplier-invoice-SBILL-2026-1908.pdf', 'goods-receipt-note-GR-2026-1988.pdf'])(
    '%s: standard-font text is drawn, not dropped',
    async (name) => {
      const [page] = await rasterizePdfPages(fixture(name), { scale: 1 });
      expect(page).toBeDefined();
      expect(await textPixels(page!.png)).toBeGreaterThan(300);
    },
  );
});
