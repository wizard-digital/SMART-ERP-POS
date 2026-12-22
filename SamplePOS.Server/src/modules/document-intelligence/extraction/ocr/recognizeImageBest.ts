/**
 * Best-effort on-host image OCR: preprocess variants + multiple page-seg modes.
 * Reuses tesseract.js / CLI via localOcr — no second OCR engine.
 * Compares derived variants by invoice usefulness score; keeps the source image untouched.
 * Prioritises readable product names + qty/rate/amount structure.
 */
import { createWorker, type Worker } from 'tesseract.js';
import type { OcrRecognizeResult } from './tesseractCliOcr.js';
import { localOcr } from './localOcr.js';
import { cropGoodsTableBand, preprocessImageForOcr } from './imagePreprocess.js';
import { imageHeaderProblem } from './imageHeaderGuard.js';
import { scoreOcrInvoiceText } from './ocrTextQuality.js';

function ocrForcedOff(): boolean {
  const v = String(process.env.DOCINT_OCR_ENABLED || '').toLowerCase();
  return v === '0' || v === 'false' || v === 'no' || v === 'off';
}

let multiWorker: Promise<Worker> | null = null;

async function getMultiWorker(): Promise<Worker> {
  if (!multiWorker) {
    // errorHandler: tesseract.js otherwise re-throws a failed job as an uncaught exception.
    multiWorker = createWorker('eng', 1, { logger: () => undefined, errorHandler: () => undefined }).catch((err) => {
      multiWorker = null;
      throw err;
    });
  }
  return multiWorker;
}

const PSM_TRIES = ['6', '4', '3'] as const;

function nameReadabilityBonus(text: string): number {
  // Reward lines that look like real product phrases near money (not symbol scrap).
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let bonus = 0;
  for (const line of lines) {
    if (!/[\d,]+\.\d{2}/.test(line)) continue;
    const letters = (line.match(/[A-Za-z]/g) || []).length;
    const words = line.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z\-']{2,}$/.test(w)).length;
    if (words >= 2 && letters >= 10) bonus += 3;
    if (/\b(?:tab|tabs|syrup|caps?|inj|mg|ml|cream|condom)\b/i.test(line)) bonus += 2;
  }
  return Math.min(30, bonus);
}

async function ocrBufferWithPsms(
  work: Buffer,
): Promise<{ text: string; score: number; conf: number | null }> {
  const worker = await getMultiWorker();
  let bestText = '';
  let bestScore = -1;
  let bestConf: number | null = null;
  for (const psm of PSM_TRIES) {
    await worker.setParameters({
      tessedit_pageseg_mode: psm as never,
      // Preserve spacing — helps keep description | qty | rate columns apart.
      preserve_interword_spaces: '1' as never,
    });
    const result = await worker.recognize(Buffer.from(work));
    const text = String(result.data.text || '').trim();
    const score = scoreOcrInvoiceText(text) + nameReadabilityBonus(text);
    const conf = typeof result.data.confidence === 'number' ? result.data.confidence : null;
    if (score > bestScore) {
      bestScore = score;
      bestText = text;
      bestConf = conf;
    }
  }
  return { text: bestText, score: bestScore, conf: bestConf };
}

/**
 * Preprocess a page/photo PNG/JPEG and OCR with several PSM modes / derived variants;
 * keep the best invoice score. Variants emphasise product-name clarity.
 */
export async function recognizeImageBestEffort(
  imageBuffer: Buffer,
  mimeType = 'image/png',
): Promise<OcrRecognizeResult> {
  const warnings: string[] = [];
  if (ocrForcedOff()) {
    return { text: '', warnings: ['OCR disabled (DOCINT_OCR_ENABLED=0).'], meanConfidence: null };
  }
  if (!(await localOcr.isAvailable())) {
    return {
      text: '',
      warnings: ['On-host OCR is not available.'],
      meanConfidence: null,
    };
  }

  type Variant = { label: string; png: Buffer; prepWarnings: string[] };
  const variants: Variant[] = [];

  const headerProblem = imageHeaderProblem(imageBuffer);
  if (headerProblem) {
    warnings.push(`OCR preprocess skipped: ${headerProblem}`);
    const single = await localOcr.recognize(imageBuffer, mimeType.includes('jpeg') ? 'image/jpeg' : 'image/png');
    warnings.push(...single.warnings);
    return {
      text: single.text,
      warnings,
      meanConfidence: single.meanConfidence ?? null,
      orientationDegrees: single.orientationDegrees ?? null,
    };
  }

  // Variant A: table-band crop + ink clean + higher res (best for product names).
  try {
    const cropped = await cropGoodsTableBand(imageBuffer);
    const pre = await preprocessImageForOcr(cropped.png, {
      upscale: 1.6,
      maxWidth: 2800,
      eraseInkMarks: true,
    });
    variants.push({
      label: 'table+ink',
      png: pre.png,
      prepWarnings: [...cropped.warnings, ...pre.warnings],
    });
  } catch (err) {
    warnings.push(
      `OCR table-crop preprocess skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Variant B: raw raster (often sharper product-name glyphs than aggressive preprocess).
  variants.push({ label: 'raw', png: imageBuffer, prepWarnings: [] });

  // Variant C: full-page ink clean only when table crop failed.
  if (!variants.some((v) => v.label === 'table+ink')) {
    try {
      const pre = await preprocessImageForOcr(imageBuffer, {
        upscale: 1.45,
        maxWidth: 2600,
        eraseInkMarks: true,
      });
      variants.push({ label: 'ink+contrast', png: pre.png, prepWarnings: pre.warnings });
    } catch (err) {
      warnings.push(
        `OCR preprocess skipped: ${err instanceof Error ? err.message : String(err)} — using original page image.`,
      );
    }
  }

  let bestText = '';
  let bestScore = -1;
  let bestConf: number | null = null;
  let bestLabel = '';
  let bestPrep: string[] = [];

  try {
    // Always compare at least table+ink vs raw when both exist.
    const mustCompare = Math.min(2, variants.length);
    for (let i = 0; i < variants.length; i++) {
      const v = variants[i];
      const got = await ocrBufferWithPsms(v.png);
      const alpha = (got.text.match(/[A-Za-z]/g) || []).length;
      const bestAlpha = (bestText.match(/[A-Za-z]/g) || []).length;
      const nameBonus = nameReadabilityBonus(got.text);
      const bestName = nameReadabilityBonus(bestText);
      const better =
        got.score > bestScore ||
        (got.score === bestScore && nameBonus > bestName) ||
        (got.score === bestScore && nameBonus === bestName && alpha > bestAlpha + 40);
      if (better) {
        bestScore = got.score;
        bestText = got.text;
        bestConf = got.conf;
        bestLabel = v.label;
        bestPrep = v.prepWarnings;
      }
      if (i + 1 >= mustCompare && bestScore >= 140 && nameReadabilityBonus(bestText) >= 12) break;
    }
  } catch {
    /* fall through to localOcr single pass */
  }

  if (bestText) {
    warnings.push(...bestPrep);
    warnings.push(`OCR multi-PSM best score=${bestScore} variant=${bestLabel} (engine: tesseract.js)`);
    if (bestConf != null && bestConf < 40) {
      warnings.push(
        'Photograph looks low-confidence — confirm extracted fields; values were not invented.',
      );
    }
    return { text: bestText, warnings, meanConfidence: bestConf, orientationDegrees: null };
  }

  const work = variants[0]?.png ?? imageBuffer;
  const single = await localOcr.recognize(work, mimeType.includes('jpeg') ? 'image/jpeg' : 'image/png');
  warnings.push(...single.warnings);
  return {
    text: single.text,
    warnings,
    meanConfidence: single.meanConfidence ?? null,
    orientationDegrees: single.orientationDegrees ?? null,
  };
}
