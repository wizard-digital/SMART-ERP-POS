/**
 * Render PDF pages to PNG buffers for on-host OCR (hybrid DocInt).
 * Uses pdfjs-dist + @napi-rs/canvas — tenant bytes never leave the process.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';

// Node has no system fonts for pdf.js: without the bundled standard fonts every
// non-embedded Helvetica/Times glyph is dropped and OCR sees a blank page.
const STANDARD_FONT_DATA_URL =
  path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts').replace(/\\/g, '/') + '/';

export interface PdfPageRaster {
  pageNumber: number;
  png: Buffer;
  width: number;
  height: number;
}

type PdfjsModule = {
  getDocument: (src: { data: Uint8Array; useSystemFonts?: boolean; standardFontDataUrl?: string }) => {
    promise: Promise<{
      numPages: number;
      getPage: (n: number) => Promise<{
        getViewport: (opts: { scale: number }) => { width: number; height: number };
        render: (opts: { canvasContext: unknown; viewport: unknown }) => { promise: Promise<void> };
      }>;
    }>;
  };
};

let pdfjsModule: PdfjsModule | null = null;

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsModule) {
    pdfjsModule = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsModule;
  }
  return pdfjsModule;
}

/**
 * Render selected pages (1-based). Empty `pageNumbers` → all pages.
 * Scale 2 balances OCR accuracy vs time for multi-page invoices.
 */
export async function rasterizePdfPages(
  pdfBuffer: Buffer,
  opts?: { pageNumbers?: number[]; scale?: number; maxPages?: number },
): Promise<PdfPageRaster[]> {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(pdfBuffer);
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;

  const scale = opts?.scale ?? 2;
  const maxPages = opts?.maxPages ?? 40;
  const want = opts?.pageNumbers?.length
    ? opts.pageNumbers.filter((n) => n >= 1 && n <= doc.numPages)
    : Array.from({ length: Math.min(doc.numPages, maxPages) }, (_, i) => i + 1);

  const out: PdfPageRaster[] = [];
  for (const pageNumber of want) {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    await page.render({
      canvasContext: ctx,
      viewport,
    }).promise;
    out.push({
      pageNumber,
      // encode() runs off the main thread; toBuffer() would hold every request for the whole encode.
      png: await canvas.encode('png'),
      width,
      height,
    });
    // pdf.js continues rendering through microtasks only; without a macrotask
    // yield a multi-page PDF blocks every HTTP request until all pages finish.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return out;
}

export async function pdfPageCount(pdfBuffer: Buffer): Promise<number> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
  }).promise;
  return doc.numPages;
}

/** True when @napi-rs/canvas + pdfjs can load (used to skip hybrid OCR gracefully). */
export async function pdfRasterAvailable(): Promise<boolean> {
  try {
    await loadPdfjs();
    createCanvas(1, 1);
    return true;
  } catch {
    return false;
  }
}
