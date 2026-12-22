/**
 * On-host OCR via tesseract.js (WASM). Tenant bytes never leave the process.
 * Used when the Tesseract CLI is unavailable. Disable with DOCINT_OCR_ENABLED=0.
 */
import { createWorker, type Worker } from 'tesseract.js';
import type { OcrEngine, OcrRecognizeResult } from './tesseractCliOcr.js';
import { imageHeaderProblem } from './imageHeaderGuard.js';

const MAX_OCR_BYTES = 10 * 1024 * 1024;

function ocrForcedOff(): boolean {
  const v = String(process.env.DOCINT_OCR_ENABLED || '').toLowerCase();
  return v === '0' || v === 'false' || v === 'no' || v === 'off';
}

let workerPromise: Promise<Worker> | null = null;

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const worker = await createWorker('eng', 1, {
        // Keep quiet in production logs; warnings surface via recognize().
        logger: () => undefined,
        // Without this, tesseract.js re-throws a failed job as an uncaught exception
        // (process abort); the job promise still rejects and is handled by the caller.
        errorHandler: () => undefined,
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '6' as never,
      });
      return worker;
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export const tesseractJsOcr: OcrEngine = {
  id: 'tesseract-js',
  sendsDataExternally: false,
  async isAvailable(): Promise<boolean> {
    if (ocrForcedOff()) return false;
    try {
      await getWorker();
      return true;
    } catch {
      return false;
    }
  },
  async recognize(buffer: Buffer, mimeType: string): Promise<OcrRecognizeResult> {
    const warnings: string[] = [];
    if (ocrForcedOff()) {
      return {
        text: '',
        warnings: ['OCR disabled (DOCINT_OCR_ENABLED=0).'],
        meanConfidence: null,
      };
    }
    if (buffer.length > MAX_OCR_BYTES) {
      return { text: '', warnings: ['OCR skipped: file exceeds 10MB limit'], meanConfidence: null };
    }
    // tesseract.js expects raster images — not PDF binaries.
    if (mimeType.includes('pdf') || buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
      return {
        text: '',
        warnings: [
          'Scanned PDF OCR needs page images or the Tesseract CLI. Upload a photo of each page, or install Tesseract with DOCINT_OCR_ENABLED=1.',
        ],
        meanConfidence: null,
      };
    }
    const headerProblem = imageHeaderProblem(buffer);
    if (headerProblem) {
      return { text: '', warnings: [`OCR skipped: ${headerProblem}`], meanConfidence: null };
    }
    try {
      const worker = await getWorker();
      const result = await worker.recognize(Buffer.from(buffer));
      const text = String(result.data.text || '').trim();
      const meanConfidence =
        typeof result.data.confidence === 'number' ? result.data.confidence : null;
      if (!text) warnings.push('OCR returned no text — page flagged for review');
      if (meanConfidence != null && meanConfidence < 40) {
        warnings.push(
          'Photograph looks low-confidence — confirm extracted fields; values were not invented.',
        );
      }
      warnings.push(`OCR engine: tesseract.js (${mimeType || 'image'})`);
      return { text, warnings, meanConfidence, orientationDegrees: null };
    } catch (err) {
      return {
        text: '',
        warnings: [`OCR failed: ${err instanceof Error ? err.message : String(err)}`],
        meanConfidence: null,
      };
    }
  },
};
