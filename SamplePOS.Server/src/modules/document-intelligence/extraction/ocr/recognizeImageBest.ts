/**
 * Best-effort on-host image OCR: preprocess variants + multiple page-seg modes.
 * Reuses tesseract.js / CLI via localOcr — no second OCR engine.
 * Compares derived variants by invoice usefulness score; keeps the source image untouched.
 * Prioritises readable product names + qty/rate/amount structure.
 */
import { createHash } from 'crypto';
import { checkExtractionCancelled, ExtractionCancelledError } from '../extractionContext.js';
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

export type OcrPass = { text: string; confidence: number | null; variant: string; psm: string };
export type BestEffortOcrOptions = {
  /** Stop when the caller has the information it needs from this page. */
  sufficient?: (pass: OcrPass, previous: readonly OcrPass[]) => boolean;
};

const PASS_CACHE_SIZE = 40;
const passCache = new Map<string, { text: string; conf: number | null }>();

async function readPass(work: Buffer, psm: (typeof PSM_TRIES)[number]): Promise<{ text: string; conf: number | null }> {
  await checkExtractionCancelled();
  const key = psm + ':' + createHash('sha256').update(work).digest('hex');
  const hit = passCache.get(key);
  if (hit) {
    passCache.delete(key);
    passCache.set(key, hit);
    return hit;
  }
  const worker = await getMultiWorker();
  await worker.setParameters({
    tessedit_pageseg_mode: psm as never,
    // Preserve spacing — helps keep description | qty | rate columns apart.
    preserve_interword_spaces: '1' as never,
  });
  const result = await worker.recognize(Buffer.from(work), {}, { text: true });
  const value = {
    text: String(result.data.text || '').trim(),
    conf: typeof result.data.confidence === 'number' ? result.data.confidence : null,
  };
  if (value.text) {
    passCache.set(key, value);
    while (passCache.size > PASS_CACHE_SIZE) passCache.delete(passCache.keys().next().value!);
  }
  return value;
}

/**
 * Preprocess a page/photo PNG/JPEG and OCR with several PSM modes / derived variants;
 * keep the best invoice score. Variants emphasise product-name clarity.
 */
// The worker's segmentation parameters are shared; one page runs at a time.
let recognitionQueue: Promise<unknown> = Promise.resolve();

export function recognizeImageBestEffort(
  imageBuffer: Buffer,
  mimeType = 'image/png',
  options?: BestEffortOcrOptions,
): Promise<OcrRecognizeResult> {
  const run = recognitionQueue.then(() => recognizePage(imageBuffer, mimeType, options));
  recognitionQueue = run.catch(() => undefined);
  return run;
}

async function recognizePage(
  imageBuffer: Buffer,
  mimeType: string,
  options?: BestEffortOcrOptions,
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

  const croppedVariant = async (): Promise<Variant | null> => {
    try {
      const cropped = await cropGoodsTableBand(imageBuffer);
      const pre = await preprocessImageForOcr(cropped.png, {
        upscale: 1.6,
        maxWidth: 2800,
        eraseInkMarks: true,
      });
      return {
        label: 'table+ink',
        png: pre.png,
        prepWarnings: [...cropped.warnings, ...pre.warnings],
      };
    } catch (err) {
      warnings.push(
        `OCR table-crop preprocess skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      const pre = await preprocessImageForOcr(imageBuffer, {
        upscale: 1.45,
        maxWidth: 2600,
        eraseInkMarks: true,
      });
      return { label: 'ink+contrast', png: pre.png, prepWarnings: pre.warnings };
    } catch (err) {
      warnings.push(
        `OCR preprocess skipped: ${err instanceof Error ? err.message : String(err)} — using original page image.`,
      );
    }
    return null;
  };
  const rawVariant: Variant = { label: 'raw', png: imageBuffer, prepWarnings: [] };

  let bestText = '';
  let bestScore = -1;
  let bestConf: number | null = null;
  let bestLabel = '';
  let bestPrep: string[] = [];

  const previous: OcrPass[] = [];
  try {
    if (options?.sufficient) {
      // Alternate the full page and the cleaned table so different readings are tried early.
      let derived: Variant | null | undefined;
      for (const psm of PSM_TRIES) {
        for (const kind of ['raw', 'derived'] as const) {
          if (kind === 'derived' && derived === undefined) derived = await croppedVariant();
          const v = kind === 'raw' ? rawVariant : derived;
          if (!v) continue;
          if (kind === 'derived' && v.png.equals(rawVariant.png)) continue;
          if (!variants.includes(v)) variants.push(v);
          const result = await readPass(v.png, psm);
          const text = result.text;
          const score = scoreOcrInvoiceText(text) + nameReadabilityBonus(text);
          const pass: OcrPass = { text, confidence: result.conf, variant: v.label, psm };
          const stopped = options.sufficient(pass, previous);
          previous.push(pass);
          const alpha = (text.match(/[A-Za-z]/g) || []).length;
          const bestAlpha = (bestText.match(/[A-Za-z]/g) || []).length;
          if (
            stopped ||
            score > bestScore ||
            (score === bestScore && nameReadabilityBonus(text) > nameReadabilityBonus(bestText)) ||
            (score === bestScore && alpha > bestAlpha + 40)
          ) {
            bestScore = score;
            bestText = text;
            bestConf = result.conf;
            bestLabel = v.label;
            bestPrep = v.prepWarnings;
          }
          if (stopped) return finishBest();
        }
      }
      return finishBest();
    }
    // General scans keep the table crop first.
    const order: Array<'derived' | 'raw'> = ['derived', 'raw'];
    const seen = new Set<string>();
    outer: for (const kind of order) {
      const v = kind === 'raw' ? rawVariant : await croppedVariant();
      if (!v) continue;
      variants.push(v);
      const hash = createHash('sha256').update(v.png).digest('hex');
      if (seen.has(hash)) continue;
      seen.add(hash);

      let variantText = '';
      let variantScore = -1;
      let variantConf: number | null = null;
      let stopped = false;
      for (const psm of PSM_TRIES) {
        const result = await readPass(v.png, psm);
        const text = result.text;
        const score = scoreOcrInvoiceText(text) + nameReadabilityBonus(text);
        const conf = result.conf;
        if (score > variantScore) {
          variantScore = score;
          variantText = text;
          variantConf = conf;
        }
        const pass: OcrPass = { text, confidence: conf, variant: v.label, psm };
        if (options?.sufficient?.(pass, previous)) {
          variantText = text;
          variantScore = score;
          variantConf = conf;
          stopped = true;
          previous.push(pass);
          break;
        }
        previous.push(pass);
      }

      const got = { text: variantText, score: variantScore, conf: variantConf };
      const alpha = (got.text.match(/[A-Za-z]/g) || []).length;
      const bestAlpha = (bestText.match(/[A-Za-z]/g) || []).length;
      const nameBonus = nameReadabilityBonus(got.text);
      const bestName = nameReadabilityBonus(bestText);
      const better =
        stopped ||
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
      if (stopped) break outer;
      if (variants.length >= 2 && bestScore >= 140 && nameReadabilityBonus(bestText) >= 12) break;
    }
  } catch (err) {
    if (err instanceof ExtractionCancelledError) throw err;
    /* fall through to localOcr single pass */
  }

  async function finishBest(): Promise<OcrRecognizeResult> {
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
  return finishBest();
}
