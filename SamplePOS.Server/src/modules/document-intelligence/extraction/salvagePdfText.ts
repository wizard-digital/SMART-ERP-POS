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

/** WinAnsiEncoding 0x80–0x9F (standard PDF fonts); as Latin-1 these are invisible control characters. */
const WIN_ANSI_C1: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰',
  0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•',
  0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

function winAnsiPunctuation(s: string): string {
  return s.replace(/[\x80-\x9f]/g, (c) => WIN_ANSI_C1[c.charCodeAt(0)] ?? '');
}

/** close[p] = index of the first unescaped `)` scanning a literal body from p, or -1. */
function literalCloseTable(content: string): Int32Array {
  const n = content.length;
  const close = new Int32Array(n + 2).fill(-1);
  for (let p = n - 1; p >= 0; p--) {
    const c = content.charCodeAt(p);
    if (c === 0x29) close[p] = p;
    else if (c === 0x5c) {
      const next = p + 1 < n ? content.charCodeAt(p + 1) : -1;
      close[p] = next === -1 || next === 0x0a || next === 0x0d ? -1 : close[p + 2];
    } else close[p] = close[p + 1];
  }
  return close;
}

/**
 * Same matches as `/\(((?:\\.|[^\\)])*)\)\s*Tj/g` in linear time. The regex
 * rescans to the next `)` from every `(`, which is quadratic on binary data.
 */
function literalTjBodies(content: string, close: Int32Array): string[] {
  const tail = /\s*Tj/y;
  const out: string[] = [];
  let i = content.indexOf('(');
  while (i !== -1) {
    const end = close[i + 1];
    if (end !== -1) {
      tail.lastIndex = end + 1;
      if (tail.test(content)) {
        out.push(content.slice(i + 1, end));
        i = content.indexOf('(', tail.lastIndex);
        continue;
      }
    }
    i = content.indexOf('(', i + 1);
  }
  return out;
}

/**
 * Same matches as `/\[((?:\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|[^[\]()<>])*)\]\s*TJ/g`
 * (array body = literals, hex strings, numbers) in linear time. Positions right
 * after a literal are memoized because many `[` starts can jump to the same `)`.
 */
function arrayTjBodies(content: string, close: Int32Array): string[] {
  const n = content.length;
  const tail = /\s*TJ/y;
  const hexRun = /[0-9A-Fa-f\s]*/y;
  const afterLiteral = new Map<number, number>();
  const scan = (from: number): number => {
    const landings: number[] = [];
    let result = -1;
    let p = from;
    while (p < n) {
      const c = content.charCodeAt(p);
      if (c === 0x28) {
        const end = close[p + 1];
        if (end === -1) break;
        p = end + 1;
        const known = afterLiteral.get(p);
        if (known !== undefined) {
          result = known;
          break;
        }
        landings.push(p);
      } else if (c === 0x3c) {
        hexRun.lastIndex = p + 1;
        hexRun.exec(content);
        if (content.charCodeAt(hexRun.lastIndex) !== 0x3e) break;
        p = hexRun.lastIndex + 1;
      } else if (c === 0x5d) {
        tail.lastIndex = p + 1;
        if (tail.test(content)) result = p;
        break;
      } else if (c === 0x5b || c === 0x29 || c === 0x3e) {
        break;
      } else p++;
    }
    for (const l of landings) afterLiteral.set(l, result);
    return result;
  };
  const out: string[] = [];
  let i = content.indexOf('[');
  while (i !== -1) {
    const end = scan(i + 1);
    if (end !== -1) {
      out.push(content.slice(i + 1, end));
      tail.lastIndex = end + 1;
      tail.test(content);
      i = content.indexOf('[', tail.lastIndex);
      continue;
    }
    i = content.indexOf('[', i + 1);
  }
  return out;
}

function collectShowText(content: string, sink: string[]): void {
  // Every match ends in `)Tj`, `>Tj` or `]TJ`; skipping absent operators avoids
  // seconds of scanning binary image bytes that can never match.
  const hasLiteralTj = /\)\s*Tj/.test(content);
  const hasHexTj = />\s*Tj/.test(content);
  const hasArrayTj = /\]\s*TJ/.test(content);
  const close = hasLiteralTj || hasArrayTj ? literalCloseTable(content) : null;
  if (close && hasLiteralTj) {
    for (const literal of literalTjBodies(content, close)) {
      const s = decodePdfLiteral(literal).trim();
      if (s) sink.push(s);
    }
  }
  let m: RegExpExecArray | null;
  const hexTj = /<([0-9A-Fa-f\s]+)>\s*Tj/g;
  while (hasHexTj && (m = hexTj.exec(content))) {
    const s = decodePdfHex(m[1]).replace(/\s+/g, ' ').trim();
    if (s) sink.push(s);
  }
  for (const body of close && hasArrayTj ? arrayTjBodies(content, close) : []) {
    const parts: string[] = [];
    const token = /\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]+)>/g;
    let p: RegExpExecArray | null;
    while ((p = token.exec(body))) {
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

function isImageStream(latin: string, streamAt: number): boolean {
  const window = latin.slice(Math.max(0, streamAt - 1024), streamAt);
  const end = window.lastIndexOf('endobj');
  const dict = end >= 0 ? window.slice(end) : window;
  return /\/Subtype\s*\/Image\b/.test(dict);
}

export function salvagePdfText(buffer: Buffer): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const sink: string[] = [];
  const latin = buffer.toString('latin1');
  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  const streams: string[] = [];
  const rawParts: string[] = [];
  let rawFrom = 0;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(latin))) {
    if (!isImageStream(latin, m.index)) {
      streams.push(m[1]);
      continue;
    }
    // Image bytes never hold text operators, but a stray `(` in them can swallow
    // real show-text that follows into one oversized literal.
    const bodyAt = m.index + m[0].length - 'endstream'.length - m[1].length;
    rawParts.push(latin.slice(rawFrom, bodyAt), ' '.repeat(m[1].length));
    rawFrom = bodyAt + m[1].length;
  }
  rawParts.push(latin.slice(rawFrom));
  collectShowText(rawParts.join(''), sink);

  let inflated = 0;
  for (const body of streams) {
    const raw = Buffer.from(body, 'latin1');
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
    const n = winAnsiPunctuation(s).replace(/\s+/g, ' ').trim();
    if (!n || n.length > 400) continue;
    // Adjacent equal cells are real ("UGX 100.00" unit cost and line total); keep both.
    lines.push(n);
  }
  return { text: lines.join('\n'), warnings };
}
