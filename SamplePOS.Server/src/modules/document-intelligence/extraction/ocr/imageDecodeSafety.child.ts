/**
 * Child-process harness for imageDecodeSafety.integrity.test.ts.
 * Runs native decode paths out of the Jest worker so a native abort shows up as a
 * non-zero exit instead of killing the test runner. Prints one JSON result line.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { assertDecodableImageHeader, MalformedImageError } from './imageHeaderGuard.js';
import { cropGoodsTableBand, preprocessImageForOcr } from './imagePreprocess.js';

const SIGNATURES: Record<string, number[]> = {
  jpeg: [0xff, 0xd8, 0xff],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  tiffLe: [0x49, 0x49, 0x2a, 0x00],
  tiffBe: [0x4d, 0x4d, 0x00, 0x2a],
};
const GARBAGE_LENGTHS = [0, 3, 4, 5, 6, 7, 8, 9, 10, 16, 64, 512, 4096];

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s & 0xff;
  };
}

function malformedCorpus(): Array<{ name: string; buf: Buffer }> {
  const out: Array<{ name: string; buf: Buffer }> = [];
  for (const [kind, sig] of Object.entries(SIGNATURES)) {
    for (const len of GARBAGE_LENGTHS) {
      const rnd = seeded(len * 31 + sig[0]);
      const tail = Buffer.from(Array.from({ length: len }, () => rnd()));
      out.push({ name: `${kind}+${len}`, buf: Buffer.concat([Buffer.from(sig), tail]) });
    }
  }
  const png = Buffer.alloc(33);
  Buffer.from(SIGNATURES.png).copy(png);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12, 'latin1');
  out.push({ name: 'png-zero-dims', buf: png });
  out.push({
    name: 'jpeg-sof-overflow',
    buf: Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0xff, 0xff, 0x08, 0x00, 0x10]),
  });
  return out;
}

function validTiff(): Buffer {
  // 1x1 8-bit greyscale, uncompressed, one strip.
  const entries: Array<[number, number, number]> = [
    [256, 3, 1], [257, 3, 1], [258, 3, 8], [259, 3, 1], [262, 3, 1],
    [273, 4, 8 + 2 + 9 * 12 + 4], [277, 3, 1], [278, 3, 1], [279, 4, 1],
  ];
  const buf = Buffer.alloc(8 + 2 + entries.length * 12 + 4 + 1);
  buf.write('II', 0, 'latin1');
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(8, 4);
  buf.writeUInt16LE(entries.length, 8);
  entries.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12;
    buf.writeUInt16LE(tag, at);
    buf.writeUInt16LE(type, at + 2);
    buf.writeUInt32LE(1, at + 4);
    if (type === 3) buf.writeUInt16LE(value, at + 8);
    else buf.writeUInt32LE(value, at + 8);
  });
  buf[buf.length - 1] = 0x80;
  return buf;
}

function validImages(): Array<{ name: string; buf: Buffer; width: number; height: number }> {
  const width = 420;
  const height = 180;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';
  ctx.font = '28px sans-serif';
  ctx.fillText('Batch : AB12345', 20, 60);
  ctx.fillText('Expiry : 30-Sep-2028', 20, 120);
  return [
    { name: 'png', buf: canvas.toBuffer('image/png'), width, height },
    { name: 'jpeg', buf: canvas.toBuffer('image/jpeg'), width, height },
  ];
}

async function outcome(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return 'ok';
  } catch (err) {
    return err instanceof MalformedImageError ? 'malformed' : 'error';
  }
}

async function main(mode: string): Promise<unknown> {
  if (mode === 'raw-canvas') {
    const results: Record<string, string> = {};
    for (const { name, buf } of malformedCorpus()) results[name] = await outcome(() => loadImage(buf));
    return results;
  }
  if (mode === 'preprocess') {
    const results: Record<string, { guard: string; crop: string; pre: string }> = {};
    for (const { name, buf } of malformedCorpus()) {
      results[name] = {
        guard: await outcome(async () => assertDecodableImageHeader(buf)),
        crop: await outcome(() => cropGoodsTableBand(buf)),
        pre: await outcome(() => preprocessImageForOcr(buf)),
      };
    }
    return results;
  }
  if (mode === 'valid') {
    const results: Record<string, unknown> = {};
    for (const img of validImages()) {
      assertDecodableImageHeader(img.buf);
      const decoded = await loadImage(img.buf);
      const crop = await cropGoodsTableBand(img.buf);
      const pre = await preprocessImageForOcr(img.buf, { upscale: 1, maxWidth: 5000 });
      const prePng = await loadImage(pre.png);
      const half = img.buf.subarray(0, Math.floor(img.buf.length / 2));
      results[img.name] = {
        decoded: [decoded.width, decoded.height],
        expected: [img.width, img.height],
        crop: [crop.width, crop.height],
        pre: [pre.width, pre.height],
        prePngDecoded: [prePng.width, prePng.height],
        truncatedHalf: await outcome(() => preprocessImageForOcr(half)),
      };
    }
    results.tiffGuard = await outcome(async () => assertDecodableImageHeader(validTiff()));
    results.tiffDecode = await outcome(() => loadImage(validTiff()));
    return results;
  }
  if (mode === 'tesseract') {
    const { tesseractJsOcr } = await import('./tesseractJsOcr.js');
    const bad = malformedCorpus().filter((c) => /^(jpeg|png)\+(3|64)$/.test(c.name));
    const failures = [];
    for (const { name, buf } of bad) {
      const r = await tesseractJsOcr.recognize(buf, name.startsWith('png') ? 'image/png' : 'image/jpeg');
      failures.push({ name, text: r.text, warnings: r.warnings });
    }
    const good = validImages()[0];
    const truncated = [];
    for (const img of validImages()) {
      const half = img.buf.subarray(0, Math.floor(img.buf.length / 2));
      const r = await tesseractJsOcr.recognize(half, `image/${img.name}`);
      truncated.push({ name: img.name, warnings: r.warnings });
    }
    const after = await tesseractJsOcr.recognize(good.buf, 'image/png');
    return { failures, truncated, afterText: after.text };
  }
  if (mode === 'provider') {
    const { imageOcrProvider } = await import('../imageOcrProvider.js');
    const results: Record<string, { text: string | null; lines: number; skipped: boolean }> = {};
    for (const { name, buf } of malformedCorpus()) {
      const kind = name.startsWith('png') ? 'png' : name.startsWith('tiff') ? 'tiff' : 'jpeg';
      const r = await imageOcrProvider.extract({
        kind,
        buffer: buf,
        detectedMimeType: `image/${kind}`,
        originalFilename: `bad.${kind}`,
      });
      results[name] = {
        text: r.header.rawTextPreview ?? null,
        lines: r.lines.length,
        skipped: r.warnings.some((w) => /header is malformed/i.test(w)),
      };
    }
    const good = validImages()[0];
    const ok = await imageOcrProvider.extract({
      kind: 'png',
      buffer: good.buf,
      detectedMimeType: 'image/png',
      originalFilename: 'good.png',
    });
    return { results, goodText: ok.header.rawTextPreview };
  }
  throw new Error(`unknown mode ${mode}`);
}

main(process.argv[2] ?? '')
  .then((result) => {
    process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
    process.exit(0);
  })
  .catch((err) => {
    process.stdout.write(`HARNESS_ERROR ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(3);
  });
