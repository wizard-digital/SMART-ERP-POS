/**
 * A malformed image upload must never abort the server process.
 * Native decoders run in a child process so an abort is observed as a non-zero exit.
 */
import { describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDecodableImageHeader, imageHeaderProblem, MalformedImageError } from './imageHeaderGuard.js';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, '../../../../..');
const harness = join(here, 'imageDecodeSafety.child.ts');

function runHarness(mode: string): any {
  const run = spawnSync(process.execPath, ['--import', 'tsx', harness, mode], {
    cwd: serverRoot,
    encoding: 'utf8',
    timeout: 240_000,
    env: { ...process.env, DOCINT_OCR_ENABLED: '1' },
  });
  const line = String(run.stdout || '').split(/\r?\n/).find((l) => l.startsWith('RESULT '));
  expect({ mode, status: run.status, signal: run.signal, harnessError: /HARNESS_ERROR/.test(run.stdout || '') }).toEqual({
    mode,
    status: 0,
    signal: null,
    harnessError: false,
  });
  expect(line).toBeDefined();
  return JSON.parse(line!.slice('RESULT '.length));
}

const CORPUS_SIZE = 4 * 13 + 2;

describe('image header guard', () => {
  it('rejects every signature-only or truncated header with MalformedImageError', () => {
    const cases: Buffer[] = [
      Buffer.alloc(0),
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08]),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0x49, 0x49, 0x2a, 0x00, 0xff, 0xff, 0xff, 0x7f]),
      Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00]),
      Buffer.from('%PDF-1.7'),
    ];
    for (const buf of cases) {
      expect(() => assertDecodableImageHeader(buf)).toThrow(MalformedImageError);
      expect(imageHeaderProblem(buf)).toMatch(/header is malformed/);
    }
  });
});

describe('image decode safety (child process)', () => {
  it('upgraded @napi-rs/canvas rejects every malformed header instead of aborting', () => {
    const results = runHarness('raw-canvas');
    expect(Object.keys(results)).toHaveLength(CORPUS_SIZE);
    expect(Object.values(results).every((o) => o === 'error')).toBe(true);
  }, 300_000);

  it('the header guard stops every malformed header before decode in every preprocess path', () => {
    const results = runHarness('preprocess') as Record<string, { guard: string; crop: string; pre: string }>;
    expect(Object.keys(results)).toHaveLength(CORPUS_SIZE);
    for (const [name, r] of Object.entries(results)) {
      expect({ name, ...r }).toEqual({ name, guard: 'malformed', crop: 'malformed', pre: 'malformed' });
    }
  }, 300_000);

  it('valid images still decode at their true size; truncated bodies never abort', () => {
    const r = runHarness('valid');
    for (const kind of ['png', 'jpeg']) {
      expect(r[kind].decoded).toEqual(r[kind].expected);
      expect(r[kind].pre).toEqual(r[kind].expected);
      expect(r[kind].prePngDecoded).toEqual(r[kind].expected);
      expect(r[kind].crop[0]).toBeGreaterThan(0);
      expect(r[kind].crop[1]).toBeGreaterThan(0);
      expect(['ok', 'error']).toContain(r[kind].truncatedHalf);
    }
    expect(r.tiffGuard).toBe('ok');
    expect(['ok', 'error']).toContain(r.tiffDecode);
  }, 300_000);

  it('tesseract never receives malformed bytes, survives a corrupt body, and still reads afterwards', () => {
    const r = runHarness('tesseract');
    expect(r.failures).toHaveLength(4);
    for (const f of r.failures) {
      expect(f.text).toBe('');
      expect(f.warnings.join(' ')).toMatch(/OCR skipped: Image header is malformed/);
    }
    expect(r.truncated).toHaveLength(2);
    expect(r.afterText).toMatch(/Batch\s*:\s*AB12345/);
    expect(r.afterText).toMatch(/Expiry\s*:\s*30-Sep-2028/);
  }, 300_000);

  it('image provider returns an unreadable result for every malformed upload and still reads a good one', () => {
    const r = runHarness('provider');
    expect(Object.keys(r.results)).toHaveLength(CORPUS_SIZE);
    for (const [name, v] of Object.entries(r.results) as Array<[string, any]>) {
      expect({ name, ...v }).toEqual({ name, text: null, lines: 0, skipped: true });
    }
    expect(r.goodText).toMatch(/AB12345/);
  }, 300_000);
});
