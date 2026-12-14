/**
 * Render PDF pages to PNG buffers for on-host OCR (hybrid DocInt).
 * Uses pdfjs-dist + @napi-rs/canvas — tenant bytes never leave the process.
 */
import { createCanvas } from '@napi-rs/canvas';

export interface PdfPageRaster {
  pageNumber: number;
  png: Buffer;
  width: number;
  height: number;
}

type PdfjsModule = {
  getDocument: (src: { data: Uint8Array; useSystemFonts?: boolean }) => {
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
    useSystemFonts: true,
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
      png: canvas.toBuffer('image/png'),
      width,
      height,
    });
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
