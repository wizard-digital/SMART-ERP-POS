/**
 * Word-level OCR with bounding boxes (tesseract.js, on-host). A small pool of workers; each worker
 * runs one call at a time because page-segmentation and whitelist parameters are worker-global.
 */
import { createRequire } from 'module';
import { createWorker, type Worker } from 'tesseract.js';
import { ocrConcurrency } from '../ocrConcurrency.js';

export type OcrBox = { x0: number; y0: number; x1: number; y1: number };
/** `line`: the engine's text-line number within one recognition call. */
export type OcrWord = { text: string; confidence: number; box: OcrBox; line?: number };
export type OcrRegion = { left: number; top: number; width: number; height: number };

export const OCR_ENGINE_ID = 'tesseract.js-5';
export const OCR_ENGINE_VERSION: string = createRequire(import.meta.url)('tesseract.js/package.json').version;

type Slot = { worker: Promise<Worker>; busy: boolean };
const slots: Slot[] = [];
const waiting: Array<(slot: Slot) => void> = [];
let limit: number | null = null;

function createOcrWorker(): Promise<Worker> {
  return createWorker('eng', 1, { logger: () => undefined, errorHandler: () => undefined });
}

function acquire(): Promise<Slot> {
  const free = slots.find((s) => !s.busy);
  if (free) {
    free.busy = true;
    return Promise.resolve(free);
  }
  limit ??= ocrConcurrency();
  if (slots.length < limit) {
    const slot: Slot = { worker: createOcrWorker(), busy: true };
    slots.push(slot);
    return Promise.resolve(slot);
  }
  return new Promise<Slot>((resolve) => waiting.push(resolve));
}

function release(slot: Slot, discard = false): void {
  if (discard) {
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    // Waiting calls must still run if the only worker failed to start.
    while (waiting.length) {
      const next = waiting.shift()!;
      void acquire().then(next);
    }
    return;
  }
  const next = waiting.shift();
  if (next) next(slot);
  else slot.busy = false;
}

async function withWorker<T>(fn: (worker: Worker) => Promise<T>): Promise<T> {
  const slot = await acquire();
  let w: Worker;
  try {
    w = await slot.worker;
  } catch (err) {
    const otherSlots = slots.filter((s) => s !== slot);
    release(slot, true);
    if (otherSlots.length) {
      // An additional engine could not start: continue with the engines that exist.
      limit = Math.max(1, slots.length);
      return withWorker(fn);
    }
    throw err;
  }
  try {
    return await fn(w);
  } finally {
    release(slot);
  }
}

export function ocrWordConcurrency(): number {
  limit ??= ocrConcurrency();
  return limit;
}

type RecognizeOpts = {
  psm: '6' | '7' | '11';
  region?: OcrRegion;
  /** Restrict to these characters (numeric columns). */
  whitelist?: string;
};

export function recognizeWords(png: Buffer, opts: RecognizeOpts): Promise<OcrWord[]> {
  return withWorker(async (w) => {
    await w.setParameters({
      tessedit_pageseg_mode: opts.psm as never,
      preserve_interword_spaces: '1' as never,
      tessedit_char_whitelist: (opts.whitelist ?? '') as never,
    });
    const result = await w.recognize(png, opts.region ? { rectangle: opts.region } : {}, { blocks: true, text: false });
    const words: OcrWord[] = [];
    let lineNo = 0;
    for (const block of result.data.blocks ?? []) {
      for (const para of block.paragraphs) {
        for (const line of para.lines) {
          lineNo++;
          for (const word of line.words) {
            const text = String(word.text ?? '').trim();
            if (!text) continue;
            words.push({ text, confidence: word.confidence, box: { ...word.bbox }, line: lineNo });
          }
        }
      }
    }
    return words;
  });
}

/** Words of one recognition call back to text, one engine line per row. */
export function wordsToText(words: OcrWord[]): string {
  const rows: string[] = [];
  let current: number | undefined;
  for (const w of words) {
    if (rows.length && w.line === current) rows[rows.length - 1] += ` ${w.text}`;
    else rows.push(w.text);
    current = w.line;
  }
  return rows.join('\n');
}

/** Readable-text score: confident real words. Upside-down or sideways text scores near zero. */
export async function uprightTextScore(png: Buffer): Promise<number> {
  const words = await recognizeWords(png, { psm: '6' });
  let score = 0;
  for (const w of words) {
    if (w.confidence < 60) continue;
    if (!/^[A-Za-z][A-Za-z.\-']{2,}$/.test(w.text)) continue;
    score += w.confidence;
  }
  return Math.round(score);
}
