/**
 * Photo geometry for OCR: orientation (0/90/180/270), page-boundary perspective correction,
 * deskew, illumination flattening and text-size scaling — each applied only when measured as
 * needed. The source image is never modified; every processed pixel maps back to the original
 * photograph through `toOriginal`.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { opencv, withMats, type CV } from './opencvRuntime.js';
import { applyHomography, invert3, multiply3, IDENTITY3, type Matrix3 } from './homography.js';

export type GeometryStepName = 'quality' | 'orientation' | 'perspective' | 'deskew' | 'illumination' | 'scale';

/** Fast checks on a reduced copy; `problems` are reasons the photo may read poorly. */
export type PhotoQuality = { sharpness: number; contrast: number; problems: string[] };
export type GeometryStep = { name: GeometryStepName; applied: boolean; detail: string; ms: number };

export type PreparedPage = {
  /** Grayscale PNG for OCR. */
  png: Buffer;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  /** Clockwise rotation applied to make text upright. */
  rotationDegrees: 0 | 90 | 180 | 270;
  skewDegrees: number;
  scale: number;
  /** Processed (x, y) → original photograph (x, y). */
  toOriginal: Matrix3;
  steps: GeometryStep[];
  quality: PhotoQuality;
};

/** Variance of the Laplacian (focus) and the 2nd–98th percentile spread (contrast). */
function assessQuality(cv: CV, gray: CV): PhotoQuality {
  const longSide = Math.max(gray.cols, gray.rows);
  const f = longSide > 1000 ? 1000 / longSide : 1;
  const small = new cv.Mat();
  const lap = new cv.Mat();
  const mean = new cv.Mat();
  const std = new cv.Mat();
  try {
    cv.resize(gray, small, new cv.Size(0, 0), f, f, cv.INTER_AREA);
    cv.Laplacian(small, lap, cv.CV_64F);
    cv.meanStdDev(lap, mean, std);
    const sharpness = Math.round(std.data64F[0]! ** 2);
    const hist = new Array<number>(256).fill(0);
    const px = small.data as Uint8Array;
    for (let i = 0; i < px.length; i++) hist[px[i]!]!++;
    const at = (q: number) => {
      let acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v]!;
        if (acc >= px.length * q) return v;
      }
      return 255;
    };
    const contrast = at(0.98) - at(0.02);
    const problems: string[] = [];
    if (sharpness < 60) problems.push('the photo looks out of focus');
    if (contrast < 60) problems.push('the photo has very low contrast');
    if (longSide < 600) problems.push(`the photo is small (${gray.cols}×${gray.rows})`);
    return { sharpness, contrast, problems };
  } finally {
    small.delete();
    lap.delete();
    mean.delete();
    std.delete();
  }
}

/** Higher = more readable text. Used only to tell upright from upside-down. */
export type UprightScorer = (png: Buffer) => Promise<number>;

const MAX_ANALYSIS_SIDE = 1400;
const TARGET_TEXT_HEIGHT = 30;

export async function matFromImageBuffer(buffer: Buffer): Promise<{ cv: CV; gray: CV; width: number; height: number }> {
  const cv = await opencv();
  const img = await loadImage(buffer);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const rgba = cv.matFromImageData(ctx.getImageData(0, 0, img.width, img.height));
  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  rgba.delete();
  return { cv, gray, width: img.width, height: img.height };
}

export async function grayMatToPng(cv: CV, gray: CV): Promise<Buffer> {
  const rgba = new cv.Mat();
  try {
    cv.cvtColor(gray, rgba, cv.COLOR_GRAY2RGBA);
    const canvas = createCanvas(gray.cols, gray.rows);
    const ctx = canvas.getContext('2d');
    const data = ctx.createImageData(gray.cols, gray.rows);
    data.data.set(rgba.data);
    ctx.putImageData(data, 0, 0);
    return await canvas.encode('png');
  } finally {
    rgba.delete();
  }
}

/** Ink pixels white on black, from a grayscale page. */
function inkMask(cv: CV, gray: CV): CV {
  const ink = new cv.Mat();
  const block = Math.max(15, (Math.round(Math.min(gray.cols, gray.rows) / 40) | 1));
  cv.adaptiveThreshold(gray, ink, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, block, 12);
  return ink;
}

/** Long thin blobs after smearing along one axis = text lines along that axis. */
/**
 * Ink without printed rules: an unbroken run longer than six text heights along either axis is a
 * table border or underline, not text. Letters never form one continuous run that long, so table
 * borders cannot be mistaken for text lines when they outweigh the text (small print, low resolution).
 */
function withoutRules(cv: CV, ink: CV, textH: number): CV {
  const k = Math.max(15, Math.round(textH * 6));
  const out = ink.clone();
  const rules = new cv.Mat();
  for (const size of [new cv.Size(k, 1), new cv.Size(1, k)]) {
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, size);
    cv.morphologyEx(ink, rules, cv.MORPH_OPEN, kernel);
    cv.subtract(out, rules, out);
    kernel.delete();
  }
  rules.delete();
  return out;
}

function lineAxisScore(cv: CV, inkWithRules: CV, horizontal: boolean, textH: number): number {
  const k = Math.max(5, Math.round(textH * 1.2));
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, horizontal ? new cv.Size(k, 1) : new cv.Size(1, k));
  const ink = withoutRules(cv, inkWithRules, textH);
  const smeared = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.morphologyEx(ink, smeared, cv.MORPH_CLOSE, kernel);
    cv.findContours(smeared, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    let score = 0;
    for (let i = 0; i < contours.size(); i++) {
      const r = cv.boundingRect(contours.get(i));
      const along = horizontal ? r.width : r.height;
      const across = horizontal ? r.height : r.width;
      if (across < textH * 0.5 || across > textH * 3) continue;
      if (along / across >= 4) score += along;
    }
    return score;
  } finally {
    kernel.delete();
    ink.delete();
    smeared.delete();
    contours.delete();
    hierarchy.delete();
  }
}

/** Median height of letter-sized ink blobs — the page's text size in pixels. */
export function estimateTextHeight(cv: CV, ink: CV): number {
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.findContours(ink, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const sizes: number[] = [];
    const maxSide = Math.max(ink.cols, ink.rows);
    for (let i = 0; i < contours.size(); i++) {
      const r = cv.boundingRect(contours.get(i));
      const big = Math.max(r.width, r.height);
      const small = Math.min(r.width, r.height);
      if (big < 4 || big > maxSide / 15 || small < 2) continue;
      sizes.push(big);
    }
    if (!sizes.length) return 12;
    sizes.sort((a, b) => a - b);
    return sizes[Math.floor(sizes.length / 2)]!;
  } finally {
    contours.delete();
    hierarchy.delete();
  }
}

const ROTATE_CODE = (cv: CV, deg: 90 | 180 | 270) =>
  deg === 90 ? cv.ROTATE_90_CLOCKWISE : deg === 180 ? cv.ROTATE_180 : cv.ROTATE_90_COUNTERCLOCKWISE;

/** Original (x, y) → rotated (x', y') for a clockwise cardinal rotation of a w×h image. */
export function cardinalRotationMatrix(deg: 0 | 90 | 180 | 270, w: number, h: number): Matrix3 {
  switch (deg) {
    case 90:
      return [0, -1, h - 1, 1, 0, 0, 0, 0, 1];
    case 180:
      return [-1, 0, w - 1, 0, -1, h - 1, 0, 0, 1];
    case 270:
      return [0, 1, 0, -1, 0, w - 1, 0, 0, 1];
    default:
      return IDENTITY3;
  }
}

function rotateCardinal(cv: CV, src: CV, deg: 0 | 90 | 180 | 270): CV {
  const dst = new cv.Mat();
  if (deg === 0) src.copyTo(dst);
  else cv.rotate(src, dst, ROTATE_CODE(cv, deg));
  return dst;
}

/** Up to eight of the widest text lines of `gray` turned by `deg`, stacked on white. Null if too few. */
function lineStrip(cv: CV, gray: CV, deg: 0 | 90 | 180 | 270, textH: number, minWidth = 8): CV | null {
  const rotated = rotateCardinal(cv, gray, deg);
  const ink = inkMask(cv, rotated);
  const k = Math.max(5, Math.round(textH * 1.2));
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, 1));
  const smeared = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.morphologyEx(ink, smeared, cv.MORPH_CLOSE, kernel);
    cv.findContours(smeared, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (let i = 0; i < contours.size(); i++) {
      const r = cv.boundingRect(contours.get(i));
      if (r.height < textH * 0.6 || r.height > textH * 2.5 || r.width < textH * minWidth) continue;
      rects.push(r);
    }
    if (rects.length < 3) return null;
    const pad = Math.round(textH * 0.4);
    const chosen = rects
      .sort((a, b) => b.width - a.width)
      .slice(0, 8)
      .map((r) => {
        const y0 = Math.max(0, r.y - pad);
        const y1 = Math.min(rotated.rows, r.y + r.height + pad);
        return { x: r.x, y: y0, width: r.width, height: y1 - y0 };
      })
      .sort((a, b) => a.y - b.y);
    const width = Math.max(...chosen.map((r) => r.width)) + pad * 2;
    const height = chosen.reduce((h, r) => h + r.height + pad, pad);
    // Binarised slices: grey slices on white read as picture blocks to the engine.
    cv.bitwise_not(ink, smeared);
    const strip = new cv.Mat(height, width, cv.CV_8U, new cv.Scalar(255));
    let y = pad;
    for (const r of chosen) {
      const src = smeared.roi(new cv.Rect(r.x, r.y, r.width, r.height));
      const dst = strip.roi(new cv.Rect(pad, y, r.width, r.height));
      src.copyTo(dst);
      src.delete();
      dst.delete();
      y += r.height + pad;
    }
    return strip;
  } finally {
    rotated.delete();
    ink.delete();
    kernel.delete();
    smeared.delete();
    contours.delete();
    hierarchy.delete();
  }
}

/**
 * Text-line axis from morphology (cheap); upright vs upside-down from the scorer on the two
 * candidates of that axis.
 */
async function detectOrientation(
  cv: CV,
  gray: CV,
  scorer: UprightScorer | undefined,
): Promise<{ deg: 0 | 90 | 180 | 270; detail: string }> {
  const longSide = Math.max(gray.cols, gray.rows);
  const f = longSide > MAX_ANALYSIS_SIDE ? MAX_ANALYSIS_SIDE / longSide : 1;
  const small = new cv.Mat();
  const ink = (() => {
    cv.resize(gray, small, new cv.Size(0, 0), f, f, cv.INTER_AREA);
    return inkMask(cv, small);
  })();
  try {
    const textH = estimateTextHeight(cv, ink);
    const h = lineAxisScore(cv, ink, true, textH);
    const v = lineAxisScore(cv, ink, false, textH);
    const candidates: Array<0 | 90 | 180 | 270> = v > h * 1.25 ? [90, 270] : [0, 180];
    const axis = candidates[0] === 0 ? 'horizontal' : 'vertical';
    if (!scorer) {
      return { deg: candidates[0]!, detail: `text lines ${axis} (h=${h}, v=${v}); upright not checked` };
    }
    const s = Math.min(3, Math.max(1, TARGET_TEXT_HEIGHT / Math.max(6, textH)));
    const scoreMat = async (mat: CV, maxSide = Infinity) => {
      const scaled = new cv.Mat();
      try {
        const factor = Math.min(s, Math.max(1, maxSide / Math.max(mat.cols, mat.rows)));
        cv.resize(mat, scaled, new cv.Size(0, 0), factor, factor, cv.INTER_CUBIC);
        return await scorer(await grayMatToPng(cv, scaled));
      } finally {
        scaled.delete();
      }
    };
    // Stage 1: the widest text lines stacked into one strip, read as is and turned 180°. Stage 2
    // (the whole page, both ways) only when stage 1 is weak or close.
    let scores: number[] = [];
    let stage = 'text-line strip';
    const pair = async (a: Promise<number>, b: Promise<number>): Promise<number[]> => {
      const results = await Promise.allSettled([a, b]);
      return results.map((r) => {
        if (r.status === 'rejected') throw r.reason;
        return r.value;
      });
    };
    const decisive = (v: number[]) => v.length === 2 && Math.max(...v) >= 150 && Math.max(...v) >= 3 * Math.min(...v);
    const readStrip = async (strip: CV): Promise<number[]> => {
      const flipped = new cv.Mat();
      try {
        cv.rotate(strip, flipped, cv.ROTATE_180);
        return await pair(scoreMat(strip), scoreMat(flipped));
      } finally {
        strip.delete();
        flipped.delete();
      }
    };
    const strip = lineStrip(cv, small, candidates[0]!, textH);
    const hadStrip = strip !== null;
    if (strip) scores = await readStrip(strip);
    if (!hadStrip) {
      // Short description cells can still give a small, decisive orientation sample.
      const short = lineStrip(cv, small, candidates[0]!, textH, 3);
      if (short) {
        scores = await readStrip(short);
        stage = 'short text-line strip';
      }
    }
    if (!decisive(scores)) {
      stage = hadStrip || scores.length
        ? `whole page; strip ${scores.join(' vs ')} was weak or close`
        : 'whole page; too few text lines for a strip';
      const rotated = candidates.map((deg) => rotateCardinal(cv, small, deg));
      try {
        // Orientation needs only enough resolution to read words; the full page is read later.
        scores = await pair(scoreMat(rotated[0]!, 2200), scoreMat(rotated[1]!, 2200));
        if (!decisive(scores) && s * Math.max(small.cols, small.rows) > 2200) {
          scores = await pair(scoreMat(rotated[0]!), scoreMat(rotated[1]!));
        }
      } finally {
        for (const mat of rotated) mat.delete();
      }
    }
    const best = scores[1]! > scores[0]! ? 1 : 0;
    return {
      deg: candidates[best]!,
      detail: `text lines ${axis} (h=${h}, v=${v}); upright score (${stage}) ${candidates[0]}°=${scores[0]} vs ${candidates[1]}°=${scores[1]}`,
    };
  } finally {
    small.delete();
    ink.delete();
  }
}

/** Order 4 points: top-left, top-right, bottom-right, bottom-left. */
function orderQuad(pts: Array<{ x: number; y: number }>) {
  const bySum = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => a.y - a.x - (b.y - b.x));
  return [bySum[0]!, byDiff[0]!, bySum[3]!, byDiff[3]!];
}

/**
 * The page's own quadrilateral, when its four edges are visible. A page touching other paper or
 * the frame edge has no clean quad — then no warp is applied (never guess a boundary).
 */
function detectPageQuad(cv: CV, gray: CV): Array<{ x: number; y: number }> | null {
  const blur = new cv.Mat();
  const bin = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    cv.threshold(blur, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.findContours(bin, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const area = gray.cols * gray.rows;
    let best: Array<{ x: number; y: number }> | null = null;
    let bestArea = 0;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const a = cv.contourArea(c);
      if (a < area * 0.3 || a > area * 0.97) continue;
      const approx = new cv.Mat();
      try {
        cv.approxPolyDP(c, approx, cv.arcLength(c, true) * 0.02, true);
        if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;
        const pts = [];
        for (let k = 0; k < 4; k++) pts.push({ x: approx.data32S[k * 2]!, y: approx.data32S[k * 2 + 1]! });
        const margin = Math.min(gray.cols, gray.rows) * 0.01;
        const touchesFrame = pts.some(
          (p) => p.x <= margin || p.y <= margin || p.x >= gray.cols - 1 - margin || p.y >= gray.rows - 1 - margin,
        );
        if (touchesFrame) continue;
        if (a > bestArea) {
          bestArea = a;
          best = orderQuad(pts);
        }
      } finally {
        approx.delete();
      }
    }
    return best;
  } finally {
    blur.delete();
    bin.delete();
    contours.delete();
    hierarchy.delete();
  }
}

/** Dominant text-line angle in degrees (positive = clockwise tilt), from smeared line blobs. */
function estimateSkew(cv: CV, gray: CV, textH: number): number | null {
  const ink = inkMask(cv, gray);
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(Math.max(9, Math.round(textH * 2)), 1));
  const smeared = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  try {
    cv.morphologyEx(ink, smeared, cv.MORPH_CLOSE, kernel);
    cv.findContours(smeared, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const samples: Array<{ angle: number; weight: number }> = [];
    for (let i = 0; i < contours.size(); i++) {
      const rect = cv.minAreaRect(contours.get(i));
      let { width, height } = rect.size;
      let angle = rect.angle;
      if (width < height) {
        [width, height] = [height, width];
        angle += 90;
      }
      while (angle > 45) angle -= 90;
      while (angle < -45) angle += 90;
      if (width < gray.cols * 0.08 || width / Math.max(1, height) < 6) continue;
      if (height > textH * 3) continue;
      samples.push({ angle, weight: width });
    }
    if (samples.length < 3) return null;
    samples.sort((a, b) => a.angle - b.angle);
    const total = samples.reduce((s, x) => s + x.weight, 0);
    let acc = 0;
    for (const s of samples) {
      acc += s.weight;
      if (acc >= total / 2) return s.angle;
    }
    return samples[samples.length - 1]!.angle;
  } finally {
    ink.delete();
    kernel.delete();
    smeared.delete();
    contours.delete();
    hierarchy.delete();
  }
}

/** Background unevenness: spread of the estimated paper brightness, 0 = perfectly even. */
function backgroundUnevenness(cv: CV, bg: CV): number {
  const mean = new cv.Mat();
  const std = new cv.Mat();
  try {
    cv.meanStdDev(bg, mean, std);
    return std.data64F[0]! / Math.max(1, mean.data64F[0]!);
  } finally {
    mean.delete();
    std.delete();
  }
}

export async function preparePageForOcr(buffer: Buffer, opts: { scorer?: UprightScorer } = {}): Promise<PreparedPage> {
  const loaded = await matFromImageBuffer(buffer);
  const { cv } = loaded;
  return withMats(async (_cv, track) => {
    const steps: GeometryStep[] = [];
    let clock = Date.now();
    const step = (s: Omit<GeometryStep, 'ms'>) => {
      const now = Date.now();
      steps.push({ ...s, ms: now - clock });
      clock = now;
    };
    let M: Matrix3 = IDENTITY3;
    let page = track(loaded.gray);

    // 0. Quality.
    const quality = assessQuality(cv, page);
    step({
      name: 'quality',
      applied: false,
      detail: `sharpness ${quality.sharpness}, contrast ${quality.contrast}${quality.problems.length ? ` — ${quality.problems.join('; ')}` : ''}`,
    });

    // 1. Orientation.
    const orient = await detectOrientation(cv, page, opts.scorer);
    if (orient.deg !== 0) {
      M = multiply3(cardinalRotationMatrix(orient.deg, page.cols, page.rows), M);
      page = track(rotateCardinal(cv, page, orient.deg));
    }
    step({ name: 'orientation', applied: orient.deg !== 0, detail: `${orient.deg}° — ${orient.detail}` });

    // 2. Perspective, only with a clean page quad.
    const quad = detectPageQuad(cv, page);
    if (quad) {
      const wTop = Math.hypot(quad[1]!.x - quad[0]!.x, quad[1]!.y - quad[0]!.y);
      const wBot = Math.hypot(quad[2]!.x - quad[3]!.x, quad[2]!.y - quad[3]!.y);
      const hL = Math.hypot(quad[3]!.x - quad[0]!.x, quad[3]!.y - quad[0]!.y);
      const hR = Math.hypot(quad[2]!.x - quad[1]!.x, quad[2]!.y - quad[1]!.y);
      const W = Math.round(Math.max(wTop, wBot));
      const H = Math.round(Math.max(hL, hR));
      const srcPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap((p) => [p.x, p.y])));
      const dstPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W - 1, 0, W - 1, H - 1, 0, H - 1]));
      const P = track(cv.getPerspectiveTransform(srcPts, dstPts));
      const warped = track(new cv.Mat());
      cv.warpPerspective(page, warped, P, new cv.Size(W, H), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
      M = multiply3(Array.from(P.data64F as Float64Array) as Matrix3, M);
      page = warped;
      step({ name: 'perspective', applied: true, detail: `page quad ${JSON.stringify(quad.map((p) => [p.x, p.y]))}` });
    } else {
      step({ name: 'perspective', applied: false, detail: 'no clean page boundary (page touches other paper or the frame)' });
    }

    // 3. Deskew.
    const textH = (() => {
      const ink = inkMask(cv, page);
      try {
        return estimateTextHeight(cv, ink);
      } finally {
        ink.delete();
      }
    })();
    const skew = estimateSkew(cv, page, textH);
    let skewDegrees = 0;
    if (skew != null && Math.abs(skew) >= 0.3 && Math.abs(skew) <= 15) {
      skewDegrees = skew;
      const center = new cv.Point(page.cols / 2, page.rows / 2);
      const R = track(cv.getRotationMatrix2D(center, skew, 1));
      const rotated = track(new cv.Mat());
      cv.warpAffine(page, rotated, R, new cv.Size(page.cols, page.rows), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
      const r = R.data64F as Float64Array;
      M = multiply3([r[0]!, r[1]!, r[2]!, r[3]!, r[4]!, r[5]!, 0, 0, 1], M);
      page = rotated;
    }
    step({
      name: 'deskew',
      applied: skewDegrees !== 0,
      detail: skew == null ? 'too few text lines to measure' : `measured ${skew.toFixed(2)}°`,
    });

    // 4. Illumination: divide by the estimated paper background when it is uneven.
    const bg = track(new cv.Mat());
    const k = Math.max(7, Math.round(textH * 1.5)) | 1;
    cv.dilate(page, bg, track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, k))));
    cv.medianBlur(bg, bg, Math.max(15, (k * 3) | 1));
    const uneven = backgroundUnevenness(cv, bg);
    if (uneven > 0.03) {
      const flat = track(new cv.Mat());
      cv.divide(page, bg, flat, 255);
      cv.normalize(flat, flat, 0, 255, cv.NORM_MINMAX);
      page = flat;
    }
    step({ name: 'illumination', applied: uneven > 0.03, detail: `background spread ${(uneven * 100).toFixed(1)}%` });

    // 5. Scale so letters are ~30 px tall.
    const scale = Math.min(4, Math.max(1, TARGET_TEXT_HEIGHT / Math.max(4, textH)));
    if (scale > 1.05) {
      const big = track(new cv.Mat());
      cv.resize(page, big, new cv.Size(0, 0), scale, scale, cv.INTER_CUBIC);
      M = multiply3([scale, 0, 0, 0, scale, 0, 0, 0, 1], M);
      page = big;
    }
    step({ name: 'scale', applied: scale > 1.05, detail: `text ${textH}px → ×${scale.toFixed(2)}` });

    return {
      png: await grayMatToPng(cv, page),
      width: page.cols,
      height: page.rows,
      originalWidth: loaded.width,
      originalHeight: loaded.height,
      rotationDegrees: orient.deg,
      skewDegrees,
      scale: scale > 1.05 ? scale : 1,
      toOriginal: invert3(M),
      steps,
      quality,
    };
  });
}

/** Processed-image box → original-photo polygon (4 corners, clockwise from top-left). */
export function boxToOriginal(page: Pick<PreparedPage, 'toOriginal'>, box: { x0: number; y0: number; x1: number; y1: number }) {
  return [
    applyHomography(page.toOriginal, box.x0, box.y0),
    applyHomography(page.toOriginal, box.x1, box.y0),
    applyHomography(page.toOriginal, box.x1, box.y1),
    applyHomography(page.toOriginal, box.x0, box.y1),
  ];
}
