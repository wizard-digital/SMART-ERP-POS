/**
 * Photo → line-item table, in the calling thread. Use `runPhotoTable` (worker thread) from request
 * paths; OpenCV work here is synchronous WebAssembly.
 */
import { preparePageForOcr, type GeometryStep, type PhotoQuality } from '../geometry/imageGeometry.js';
import { uprightTextScore } from '../geometry/ocrWords.js';
import { imageHeaderProblem } from '../imageHeaderGuard.js';
import { reconstructTable, type TableReconstruction } from './tableReconstruct.js';

/** Part of every cache key: change it whenever the output for the same photo can change. */
export const PHOTO_TABLE_VERSION = 'photo-table-8';
const MAX_BYTES = 10 * 1024 * 1024;

export type PhotoTableOutcome =
  | {
      ok: true;
      version: string;
      geometry: {
        rotationDegrees: number;
        skewDegrees: number;
        scale: number;
        steps: GeometryStep[];
        width: number;
        height: number;
        quality: PhotoQuality;
      };
      original: { width: number; height: number };
      table: TableReconstruction | null;
      ms: number;
    }
  | { ok: false; version: string; reason: string; ms: number };

function ocrForcedOff(): boolean {
  const v = String(process.env.DOCINT_OCR_ENABLED || '').toLowerCase();
  return v === '0' || v === 'false' || v === 'no' || v === 'off';
}

export async function extractPhotoTable(buffer: Buffer): Promise<PhotoTableOutcome> {
  const t0 = Date.now();
  const fail = (reason: string): PhotoTableOutcome => ({ ok: false, version: PHOTO_TABLE_VERSION, reason, ms: Date.now() - t0 });
  if (ocrForcedOff()) return fail('OCR disabled (DOCINT_OCR_ENABLED=0).');
  if (buffer.length > MAX_BYTES) return fail('file exceeds 10MB limit');
  const header = imageHeaderProblem(buffer);
  if (header) return fail(header);
  try {
    const page = await preparePageForOcr(buffer, { scorer: uprightTextScore });
    const table = await reconstructTable(page);
    return {
      ok: true,
      version: PHOTO_TABLE_VERSION,
      geometry: {
        rotationDegrees: page.rotationDegrees,
        skewDegrees: Math.round(page.skewDegrees * 100) / 100,
        scale: Math.round(page.scale * 100) / 100,
        steps: page.steps,
        width: page.width,
        height: page.height,
        quality: page.quality,
      },
      original: { width: page.originalWidth, height: page.originalHeight },
      table,
      ms: Date.now() - t0,
    };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
