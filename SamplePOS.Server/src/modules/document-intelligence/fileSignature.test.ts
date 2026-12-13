import { detectFileSignature, DOC_INTELLIGENCE_ALLOWED_KINDS } from './fileSignature.js';
import { assertPathInsideRoot, resolveSafeDocumentPath } from '../documents/pathSafety.js';
import path from 'path';
import {
  canTransitionDocIntelligenceStatus,
  createInitialDocIntelligenceState,
  applyDocIntelligenceStatus,
  canReprocessDocIntelligence,
} from '../../../../shared/domain/documentIntelligenceSsot.js';

describe('document intelligence Increment 1 — signatures & lifecycle', () => {
  it('detects PDF from magic bytes and ignores filename lies', () => {
    const buf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('hello')]);
    const detected = detectFileSignature(buf, 'invoice.exe');
    expect(detected.kind).toBe('pdf');
    expect(detected.mimeType).toBe('application/pdf');
  });

  it('detects PNG signature', () => {
    const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(detectFileSignature(buf).kind).toBe('png');
  });

  it('detects JPEG signature', () => {
    const buf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
    expect(detectFileSignature(buf).kind).toBe('jpeg');
  });

  it('detects CSV as text/csv', () => {
    const buf = Buffer.from('sku,qty,price\nA1,2,3.5\n');
    const detected = detectFileSignature(buf, 'lines.csv');
    expect(detected.kind).toBe('csv');
    expect(DOC_INTELLIGENCE_ALLOWED_KINDS.has(detected.kind)).toBe(true);
  });

  it('rejects path jail escapes', () => {
    const root = path.resolve('/tmp/uploads/documents');
    expect(() => assertPathInsideRoot(root, path.join(root, '..', 'secrets'))).toThrow(/escapes/);
    expect(() => resolveSafeDocumentPath(root, '../etc/passwd')).toThrow();
    const safe = resolveSafeDocumentPath(root, path.join('2026', '12', 'a.pdf'));
    expect(safe.startsWith(path.resolve(root))).toBe(true);
  });

  it('enforces lifecycle transitions', () => {
    expect(canTransitionDocIntelligenceStatus('UPLOADED', 'QUEUED')).toBe(true);
    expect(canTransitionDocIntelligenceStatus('CANCELLED', 'PROCESSING')).toBe(false);
    expect(canTransitionDocIntelligenceStatus('NEEDS_REVIEW', 'READY_FOR_ADAPTER')).toBe(true);
    expect(canReprocessDocIntelligence('FAILED')).toBe(true);
    expect(canReprocessDocIntelligence('READY_FOR_ADAPTER')).toBe(true);
    expect(canReprocessDocIntelligence('CANCELLED')).toBe(false);

    let state = createInitialDocIntelligenceState({
      contentHash: 'abc',
      detectedMimeType: 'application/pdf',
      originalFilename: 'a.pdf',
    });
    state = applyDocIntelligenceStatus(state, 'QUEUED');
    expect(state.status).toBe('QUEUED');
    expect(() => applyDocIntelligenceStatus(state, 'CANCELLED')).not.toThrow();
  });
});
