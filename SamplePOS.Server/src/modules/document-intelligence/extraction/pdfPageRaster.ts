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

  try {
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
      (page as unknown as { cleanup?: () => void }).cleanup?.();
      // pdf.js continues rendering through microtasks only; without a macrotask
      // yield a multi-page PDF blocks every HTTP request until all pages finish.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return out;
  } finally {
    await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
  }
}

export interface PdfTextPosition {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Embedded text positions in the same pixel space as the rendered page, for preview highlights. */
export async function readPdfPageTextPositions(
  pdfBuffer: Buffer,
  pageNumber: number,
  scale: number,
): Promise<{ page: number; pageCount: number; width: number; height: number; items: PdfTextPosition[] } | null> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;
  try {
    if (pageNumber < 1 || pageNumber > doc.numPages) return null;
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale }) as {
      width: number;
      height: number;
      convertToViewportPoint: (x: number, y: number) => number[];
    };
    const content = await (
      page as unknown as {
        getTextContent: () => Promise<{
          items: Array<{ str?: string; width?: number; height?: number; transform?: number[] }>;
        }>;
      }
    ).getTextContent();
    const items: PdfTextPosition[] = [];
    for (const item of content.items) {
      if (!item.str?.trim() || !item.transform) continue;
      const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number];
      const len = Math.hypot(a, b) || 1;
      const hlen = Math.hypot(c, d) || 1;
      const w = item.width ?? 0;
      const h = item.height || hlen;
      const dx = (a / len) * w;
      const dy = (b / len) * w;
      const hx = (c / hlen) * h;
      const hy = (d / hlen) * h;
      const pts = [
        viewport.convertToViewportPoint(e, f),
        viewport.convertToViewportPoint(e + dx, f + dy),
        viewport.convertToViewportPoint(e + hx, f + hy),
        viewport.convertToViewportPoint(e + dx + hx, f + dy + hy),
      ];
      const xs = pts.map((p) => p[0]!);
      const ys = pts.map((p) => p[1]!);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      items.push({ text: item.str, x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y });
    }
    return {
      page: pageNumber,
      pageCount: doc.numPages,
      width: Math.ceil(viewport.width),
      height: Math.ceil(viewport.height),
      items,
    };
  } finally {
    await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
  }
}

export async function pdfPageCount(pdfBuffer: Buffer): Promise<number> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
  }).promise;
  try {
    return doc.numPages;
  } finally {
    await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
  }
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
