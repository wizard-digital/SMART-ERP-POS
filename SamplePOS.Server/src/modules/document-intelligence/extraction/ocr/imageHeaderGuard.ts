/**
 * Structural header check run before any native image decode.
 * A magic-byte match is not enough: a valid signature followed by a malformed
 * header can abort the process inside native code, where try/catch cannot help.
 */

export class MalformedImageError extends Error {
  constructor(reason: string) {
    super(`Image header is malformed — cannot decode (${reason}).`);
    this.name = 'MalformedImageError';
  }
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(buf: Buffer, sig: number[]): boolean {
  if (buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) return false;
  return true;
}

function checkPng(buf: Buffer): void {
  // Signature (8) + IHDR length (4) + "IHDR" (4) + 13 data bytes + CRC (4).
  if (buf.length < 33) throw new MalformedImageError('PNG shorter than its IHDR chunk');
  if (buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') {
    throw new MalformedImageError('PNG first chunk is not a valid IHDR');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) {
    throw new MalformedImageError('PNG dimensions are invalid');
  }
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (![1, 2, 4, 8, 16].includes(bitDepth) || ![0, 2, 3, 4, 6].includes(colorType)) {
    throw new MalformedImageError('PNG bit depth or colour type is invalid');
  }
}

function isJpegSof(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function checkJpeg(buf: Buffer): void {
  let pos = 2;
  while (pos < buf.length) {
    if (buf[pos] !== 0xff) throw new MalformedImageError('JPEG segment marker missing');
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) break;
    const marker = buf[pos];
    pos += 1;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) {
      throw new MalformedImageError('JPEG has no frame header before scan data');
    }
    if (pos + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > buf.length) {
      throw new MalformedImageError('JPEG segment length runs past the file');
    }
    if (isJpegSof(marker)) {
      if (segLen < 8) throw new MalformedImageError('JPEG frame header is too short');
      const height = buf.readUInt16BE(pos + 3);
      const width = buf.readUInt16BE(pos + 5);
      const components = buf[pos + 7];
      if (width === 0 || height === 0) throw new MalformedImageError('JPEG dimensions are invalid');
      if (components < 1 || components > 4 || segLen < 8 + components * 3) {
        throw new MalformedImageError('JPEG component table is invalid');
      }
      return;
    }
    pos += segLen;
  }
  throw new MalformedImageError('JPEG ends before its frame header');
}

function checkTiff(buf: Buffer): void {
  if (buf.length < 8) throw new MalformedImageError('TIFF shorter than its header');
  const le = buf[0] === 0x49;
  const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > buf.length) throw new MalformedImageError('TIFF directory offset runs past the file');
  const entries = u16(ifd);
  if (entries === 0 || ifd + 2 + entries * 12 + 4 > buf.length) {
    throw new MalformedImageError('TIFF directory runs past the file');
  }
  let width = 0;
  let height = 0;
  for (let i = 0; i < entries; i++) {
    const at = ifd + 2 + i * 12;
    const tag = u16(at);
    const type = u16(at + 2);
    const value = type === 3 ? u16(at + 8) : u32(at + 8);
    if (tag === 256) width = value;
    if (tag === 257) height = value;
  }
  if (width === 0 || height === 0) throw new MalformedImageError('TIFF dimensions are missing');
}

/** Throws MalformedImageError unless the buffer has a structurally valid PNG, JPEG or TIFF header. */
export function assertDecodableImageHeader(buf: Buffer): void {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new MalformedImageError('empty image');
  if (startsWith(buf, PNG_SIG)) return checkPng(buf);
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return checkJpeg(buf);
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) return checkTiff(buf);
  throw new MalformedImageError('not a PNG, JPEG or TIFF image');
}

/** Null when the header is decodable, otherwise the reason it is not. */
export function imageHeaderProblem(buf: Buffer): string | null {
  try {
    assertDecodableImageHeader(buf);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
