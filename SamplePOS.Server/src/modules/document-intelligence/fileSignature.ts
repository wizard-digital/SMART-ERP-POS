/**
 * Magic-byte MIME detection. Client-supplied MIME is never trusted.
 */

export interface DetectedFileType {
  mimeType: string;
  extension: string;
  kind: 'pdf' | 'jpeg' | 'png' | 'tiff' | 'csv' | 'xlsx' | 'xml' | 'json' | 'unknown';
}

const MAX_SNIFF = 16;

function startsWith(buf: Buffer, bytes: number[]): boolean {
  if (buf.length < bytes.length) return false;
  return bytes.every((b, i) => buf[i] === b);
}

function isAsciiPrintableSample(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 512));
  let printable = 0;
  for (const b of sample) {
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)) printable += 1;
  }
  return sample.length > 0 && printable / sample.length > 0.9;
}

/**
 * Detect type from buffer contents. Extension hint is advisory only for text-like formats.
 */
export function detectFileSignature(buffer: Buffer, originalName?: string): DetectedFileType {
  const name = (originalName || '').toLowerCase();
  const head = buffer.subarray(0, Math.min(buffer.length, MAX_SNIFF));

  // PDF
  if (head.includes(Buffer.from('%PDF'))) {
    return { mimeType: 'application/pdf', extension: '.pdf', kind: 'pdf' };
  }

  // PNG
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mimeType: 'image/png', extension: '.png', kind: 'png' };
  }

  // JPEG
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return { mimeType: 'image/jpeg', extension: '.jpg', kind: 'jpeg' };
  }

  // TIFF
  if (
    startsWith(buffer, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(buffer, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return { mimeType: 'image/tiff', extension: '.tiff', kind: 'tiff' };
  }

  // ZIP container (XLSX / DOCX). Prefer xlsx when name says so; otherwise treat as xlsx if Office Open XML.
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buffer, [0x50, 0x4b, 0x05, 0x06])) {
    if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) {
      return {
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: '.xlsx',
        kind: 'xlsx',
      };
    }
    // [Content_Types].xml lives inside OOXML; quick scan for xlsx marker
    const asStr = buffer.subarray(0, Math.min(buffer.length, 8000)).toString('latin1');
    if (asStr.includes('xl/') || asStr.includes('workbook.xml')) {
      return {
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: '.xlsx',
        kind: 'xlsx',
      };
    }
    return {
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extension: '.xlsx',
      kind: 'xlsx',
    };
  }

  // XML
  const textHead = buffer.subarray(0, Math.min(buffer.length, 256)).toString('utf8').trimStart();
  if (textHead.startsWith('<?xml') || textHead.startsWith('<')) {
    return { mimeType: 'application/xml', extension: '.xml', kind: 'xml' };
  }

  // JSON
  if ((textHead.startsWith('{') || textHead.startsWith('[')) && isAsciiPrintableSample(buffer)) {
    try {
      JSON.parse(buffer.toString('utf8'));
      return { mimeType: 'application/json', extension: '.json', kind: 'json' };
    } catch {
      // fall through
    }
  }

  // CSV / plain text
  if (isAsciiPrintableSample(buffer) && (name.endsWith('.csv') || buffer.includes(Buffer.from(',')))) {
    return { mimeType: 'text/csv', extension: '.csv', kind: 'csv' };
  }

  return { mimeType: 'application/octet-stream', extension: '', kind: 'unknown' };
}

/** Formats Increment 1 will extract (embedded PDF text + tabular). Images/TIFF accepted for storage only. */
export const DOC_INTELLIGENCE_EXTRACTABLE_KINDS = new Set(['pdf', 'csv', 'xlsx', 'json', 'xml']);

export const DOC_INTELLIGENCE_ALLOWED_KINDS = new Set([
  'pdf',
  'jpeg',
  'png',
  'tiff',
  'csv',
  'xlsx',
  'xml',
  'json',
]);

export const DOC_INTELLIGENCE_MAX_BYTES = 10 * 1024 * 1024;
