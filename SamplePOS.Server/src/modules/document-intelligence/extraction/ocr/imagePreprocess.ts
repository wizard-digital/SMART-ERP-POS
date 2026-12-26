/**
 * Derived-image preprocessing for on-host OCR.
 * Never mutates the uploaded source file — callers pass rendered/copied buffers only.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { assertDecodableImageHeader } from './imageHeaderGuard.js';

function loadCheckedImage(buf: Buffer): ReturnType<typeof loadImage> {
  assertDecodableImageHeader(buf);
  return loadImage(buf);
}

export interface PreprocessOptions {
  /** Upscale factor after load (default 1.35 for phone photos). */
  upscale?: number;
  /** Target max width in px to bound memory/time. */
  maxWidth?: number;
  /** Suppress red/blue pen marks that strike through printed text. */
  eraseInkMarks?: boolean;
  /** Mild adaptive contrast (local) after global stretch. */
  adaptiveContrast?: boolean;
}

export interface PreprocessResult {
  png: Buffer;
  width: number;
  height: number;
  warnings: string[];
  rotationApplied?: number;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, n | 0));
}

/** Let queued requests run between full-page pixel passes (each pass is one blocking loop). */
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Estimate rotation via projection variance heuristic (0 / 90 / 180 / 270).
 * Returns degrees clockwise to apply before OCR when confidence is clear.
 */
export function estimateCardinalRotationDegrees(
  grayWidth: number,
  grayHeight: number,
  gray: Uint8Array,
): number {
  const score = (w: number, h: number, get: (x: number, y: number) => number) => {
    let best = 0;
    const step = Math.max(1, Math.floor(h / 80));
    for (let y = 0; y < h; y += step) {
      let sum = 0;
      let sum2 = 0;
      let n = 0;
      for (let x = 0; x < w; x += 2) {
        const v = get(x, y);
        sum += v;
        sum2 += v * v;
        n += 1;
      }
      if (n < 2) continue;
      const mean = sum / n;
      const variance = sum2 / n - mean * mean;
      best += variance;
    }
    return best;
  };

  const s0 = score(grayWidth, grayHeight, (x, y) => gray[y * grayWidth + x]);
  const s90 = score(grayHeight, grayWidth, (x, y) => gray[(grayHeight - 1 - x) * grayWidth + y]);
  const s180 = score(grayWidth, grayHeight, (x, y) => gray[(grayHeight - 1 - y) * grayWidth + (grayWidth - 1 - x)]);
  const s270 = score(grayHeight, grayWidth, (x, y) => gray[x * grayWidth + (grayWidth - 1 - y)]);

  const ranked = [
    { deg: 0, s: s0 },
    { deg: 90, s: s90 },
    { deg: 180, s: s180 },
    { deg: 270, s: s270 },
  ].sort((a, b) => b.s - a.s);
  if (ranked[0].s > ranked[1].s * 1.2 && ranked[0].deg !== 0) return ranked[0].deg;
  return 0;
}

async function rotatePngBuffer(png: Buffer, degrees: number): Promise<Buffer> {
  if (degrees === 0) return png;
  const img = await loadCheckedImage(png);
  const swap = degrees === 90 || degrees === 270;
  const w = swap ? img.height : img.width;
  const h = swap ? img.width : img.height;
  const out = createCanvas(w, h);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  return out.encode('png');
}

/**
 * Grayscale + contrast stretch + mild unsharp + optional ink-mark erase + orientation.
 * Improves shadowed / WhatsApp invoice photos without inventing content.
 */
export async function preprocessImageForOcr(
  imageBuffer: Buffer,
  opts?: PreprocessOptions,
): Promise<PreprocessResult> {
  const warnings: string[] = [];
  const img = await loadCheckedImage(imageBuffer);
  const upscale = opts?.upscale ?? 1.35;
  const maxWidth = opts?.maxWidth ?? 2200;
  const eraseInk = opts?.eraseInkMarks !== false;
  let width = Math.max(1, Math.round(img.width * upscale));
  let height = Math.max(1, Math.round(img.height * upscale));
  if (width > maxWidth) {
    const s = maxWidth / width;
    width = maxWidth;
    height = Math.max(1, Math.round(height * s));
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    // Erase red pen strikes / stamps and blue checkmarks that cover printed glyphs.
    if (eraseInk) {
      if (r > g + 35 && r > b + 35 && r > 90) {
        gray[p] = 255;
        continue;
      }
      if (b > r + 35 && b > g + 25 && b > 90) {
        gray[p] = 255;
        continue;
      }
    }
    gray[p] = clampByte(0.299 * r + 0.587 * g + 0.114 * b);
  }
  await yieldToEventLoop();

  // Percentile stretch to lift shadow / reduce glare washout.
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]] += 1;
  const total = gray.length;
  const loTarget = Math.floor(total * 0.02);
  const hiTarget = Math.floor(total * 0.98);
  let cum = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (cum >= loTarget) {
      lo = v;
      break;
    }
  }
  cum = 0;
  for (let v = 255; v >= 0; v--) {
    cum += hist[v];
    if (cum >= total - hiTarget) {
      hi = v;
      break;
    }
  }
  if (hi <= lo + 8) {
    lo = 0;
    hi = 255;
  }
  const span = hi - lo;
  const stretched = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    stretched[i] = clampByte(((gray[i] - lo) * 255) / span);
  }
  await yieldToEventLoop();

  // Mild unsharp mask (3x3) to help thin printed glyphs / batch-expiry text.
  const sharp = new Uint8Array(stretched.length);
  const w = width;
  const h = height;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
        sharp[i] = stretched[i];
        continue;
      }
      const blur =
        (stretched[i - w - 1] +
          stretched[i - w] +
          stretched[i - w + 1] +
          stretched[i - 1] +
          stretched[i] +
          stretched[i + 1] +
          stretched[i + w - 1] +
          stretched[i + w] +
          stretched[i + w + 1]) /
        9;
      sharp[i] = clampByte(stretched[i] + 0.75 * (stretched[i] - blur));
    }
  }
  await yieldToEventLoop();

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const v = sharp[p];
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  await yieldToEventLoop();

  const rot = estimateCardinalRotationDegrees(width, height, sharp);
  let png = await canvas.encode('png');
  if (rot !== 0) {
    png = await rotatePngBuffer(png, rot);
    warnings.push(`OCR preprocess: auto-rotated ${rot}° on derived page image (source unchanged).`);
    const swap = rot === 90 || rot === 270;
    if (swap) {
      const tw = width;
      width = height;
      height = tw;
    }
  }

  warnings.push(
    eraseInk
      ? 'OCR preprocess: contrast stretch + ink-mark suppress + unsharp on derived page image (source unchanged).'
      : 'OCR preprocess: contrast stretch + unsharp on derived page image (source unchanged).',
  );

  return {
    png,
    width,
    height,
    warnings,
    rotationApplied: rot,
  };
}

/**
 * Crop to the goods-table band (drop header/footer chrome) so OCR focuses on
 * product names, qty, rate and amount. Source document unchanged.
 */
export async function cropGoodsTableBand(
  imageBuffer: Buffer,
  opts?: { topFrac?: number; bottomFrac?: number; leftFrac?: number; rightFrac?: number },
): Promise<PreprocessResult> {
  const warnings: string[] = [];
  const img = await loadCheckedImage(imageBuffer);
  const topFrac = opts?.topFrac ?? 0.16;
  const bottomFrac = opts?.bottomFrac ?? 0.08;
  const leftFrac = opts?.leftFrac ?? 0.02;
  const rightFrac = opts?.rightFrac ?? 0.02;
  const x0 = Math.floor(img.width * leftFrac);
  const y0 = Math.floor(img.height * topFrac);
  const x1 = Math.ceil(img.width * (1 - rightFrac));
  const y1 = Math.ceil(img.height * (1 - bottomFrac));
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, x0, y0, width, height, 0, 0, width, height);
  warnings.push(
    'OCR preprocess: cropped to goods-table band for clearer product names (source unchanged).',
  );
  return {
    png: await canvas.encode('png'),
    width,
    height,
    warnings,
  };
}
