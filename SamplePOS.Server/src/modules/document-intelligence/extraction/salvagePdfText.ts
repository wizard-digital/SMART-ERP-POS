/**
 * Recover show-text operators from PDF bytes when pdf.js / pdf-parse
 * fails (bad XRef, incremental-save damage, Tally/printer PDFs).
 * Does not invent content: only literals already in the file.
 */
import { inflateRawSync, inflateSync } from 'zlib';

const MAX_STREAM = 8 * 1024 * 1024;

function decodePdfLiteral(inner: string): string {
  return inner
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\b/g, '')
    .replace(/\\f/g, '\n')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\(\d{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8) & 255));
}

function decodePdfHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean || /[^0-9A-Fa-f]/.test(clean)) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return bytes.subarray(2).toString('utf16le'); // BE swapped below
  }
  const nul = bytes.filter((b) => b === 0).length;
  if (bytes.length >= 4 && nul >= bytes.length / 3) {
    const be = Buffer.alloc(bytes.length);
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      be[i] = bytes[i + 1];
      be[i + 1] = bytes[i];
    }
    return be.toString('utf16le').replace(/\0/g, '');
  }
  return bytes.toString('latin1');
}

function collectShowText(content: string, sink: string[]): void {
  const tjOp = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  let m: RegExpExecArray | null;
  while ((m = tjOp.exec(content))) {
    const s = decodePdfLiteral(m[1]).trim();
    if (s) sink.push(s);
  }
  const hexTj = /<([0-9A-Fa-f\s]+)>\s*Tj/g;
  while ((m = hexTj.exec(content))) {
    const s = decodePdfHex(m[1]).replace(/\s+/g, ' ').trim();
    if (s) sink.push(s);
  }
  const tjArr = /\[(.*?)\]\s*TJ/gs;
  while ((m = tjArr.exec(content))) {
    const parts: string[] = [];
    const token = /\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]+)>/g;
    let p: RegExpExecArray | null;
    while ((p = token.exec(m[1]))) {
      if (p[1] != null) parts.push(decodePdfLiteral(p[1]));
      else if (p[2] != null) parts.push(decodePdfHex(p[2]));
    }
    const joined = parts.join('').replace(/\s+/g, ' ').trim();
    if (joined) sink.push(joined);
  }
}

function inflatePdfStream(payload: Buffer): Buffer | null {
  if (payload.length === 0 || payload.length > MAX_STREAM) return null;
  const trimmed =
    payload[payload.length - 1] === 0x0a || payload[payload.length - 1] === 0x0d
      ? payload.subarray(0, payload.length - (payload[payload.length - 2] === 0x0d ? 2 : 1))
      : payload;
  for (const fn of [inflateSync, inflateRawSync]) {
    try {
      const out = fn(trimmed);
      if (out.length > 0 && out.length <= MAX_STREAM) return out;
    } catch {
      /* try next */
    }
  }
  return null;
}

export function salvagePdfText(buffer: Buffer): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const sink: string[] = [];
  const latin = buffer.toString('latin1');
  collectShowText(latin, sink);

  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let m: RegExpExecArray | null;
  let inflated = 0;
  while ((m = streamRe.exec(latin))) {
    const raw = Buffer.from(m[1], 'latin1');
    const decoded = inflatePdfStream(raw);
    if (!decoded) continue;
    inflated += 1;
    const asLatin = decoded.toString('latin1');
    collectShowText(asLatin, sink);
  }
  if (inflated > 0) {
    warnings.push(`Inflated ${inflated} PDF content stream(s) for text recovery.`);
  }

  const lines: string[] = [];
  for (const s of sink) {
    const n = s.replace(/\s+/g, ' ').trim();
    if (!n || n.length > 400) continue;
    if (lines.length > 0 && lines[lines.length - 1] === n) continue;
    lines.push(n);
  }
  return { text: lines.join('\n'), warnings };
}
