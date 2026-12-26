/**
 * Word-level OCR with bounding boxes (tesseract.js, on-host). One worker; calls are queued because
 * page-segmentation and whitelist parameters are worker-global.
 */
import { createRequire } from 'module';
import { createWorker, type Worker } from 'tesseract.js';

export type OcrBox = { x0: number; y0: number; x1: number; y1: number };
/** `line`: the engine's text-line number within one recognition call. */
export type OcrWord = { text: string; confidence: number; box: OcrBox; line?: number };
export type OcrRegion = { left: number; top: number; width: number; height: number };

export const OCR_ENGINE_ID = 'tesseract.js-5';
export const OCR_ENGINE_VERSION: string = createRequire(import.meta.url)('tesseract.js/package.json').version;

let worker: Promise<Worker> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function getWorker(): Promise<Worker> {
  if (!worker) {
    worker = createWorker('eng', 1, { logger: () => undefined, errorHandler: () => undefined }).catch((err) => {
      worker = null;
      throw err;
    });
  }
  return worker;
}

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

type RecognizeOpts = {
  psm: '6' | '7' | '11';
  region?: OcrRegion;
  /** Restrict to these characters (numeric columns). */
  whitelist?: string;
};

export function recognizeWords(png: Buffer, opts: RecognizeOpts): Promise<OcrWord[]> {
  return serialized(async () => {
    const w = await getWorker();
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
