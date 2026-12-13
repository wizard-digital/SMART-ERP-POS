/**
 * Release-criteria unit coverage for Document Intelligence gap-fix + Inc 3 gates.
 */
import path from 'path';
import { detectFileSignature } from './fileSignature.js';
import { assertPathInsideRoot, resolveSafeDocumentPath } from '../documents/pathSafety.js';
import {
  applyDocIntelligenceStatus,
  canTransitionDocIntelligenceStatus,
  createInitialDocIntelligenceState,
  isDocIntReviewBlockingWarning,
  isReadyForAdapter,
  normalizeBusinessDocKey,
  type DocIntelligenceState,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import {
  buildBusinessDuplicateFingerprint,
  businessDuplicateNote,
} from '../../../../shared/domain/documentIntelligenceBusinessDuplicate.js';
import { pdfEmbeddedTextProvider } from './extraction/pdfEmbeddedTextProvider.js';
import { tabularProvider } from './extraction/tabularProvider.js';

function baseState(overrides: Partial<DocIntelligenceState> = {}): DocIntelligenceState {
  const state = createInitialDocIntelligenceState({
    contentHash: 'hash',
    detectedMimeType: 'text/csv',
    originalFilename: 'q.csv',
  });
  return { ...state, ...overrides };
}

describe('DocInt release criteria', () => {
  it('rejects malicious/executable uploads by magic-byte kind', () => {
    const exe = Buffer.from([0x4d, 0x5a, 0x90, 0x00]); // MZ
    const detected = detectFileSignature(exe, 'invoice.pdf');
    expect(detected.kind === 'pdf').toBe(false);
  });

  it('path jail blocks traversal (tenant storage boundary)', () => {
    const root = path.resolve('/tmp/tenant-a/documents');
    expect(() => assertPathInsideRoot(root, path.join(root, '..', 'tenant-b', 'secret'))).toThrow(
      /escapes/,
    );
    expect(() => resolveSafeDocumentPath(root, '../../other/tenant/file.pdf')).toThrow();
  });

  it('business fingerprint uses supplier + doc# + currency', () => {
    const fp = buildBusinessDuplicateFingerprint({
      externalDocumentNumber: ' INV-100 ',
      supplierName: 'Acme Ltd',
      currency: 'UGX',
    });
    expect(fp).toBe(normalizeBusinessDocKey({
      externalDocumentNumber: 'INV-100',
      supplierName: 'Acme Ltd',
      currency: 'UGX',
    }));
    expect(fp).toContain('inv-100');
    expect(fp).toContain('ugx');
    expect(businessDuplicateNote({ externalDocumentNumber: 'INV-100', currency: 'UGX' }, 'doc-2')).toMatch(
      /business duplicate/,
    );
  });

  it('READY_FOR_ADAPTER transitions are allowed from review states', () => {
    expect(canTransitionDocIntelligenceStatus('EXTRACTED', 'READY_FOR_ADAPTER')).toBe(true);
    expect(canTransitionDocIntelligenceStatus('NEEDS_REVIEW', 'READY_FOR_ADAPTER')).toBe(true);
    expect(canTransitionDocIntelligenceStatus('CANCELLED', 'READY_FOR_ADAPTER')).toBe(false);
    let state = baseState({ status: 'NEEDS_REVIEW', classification: 'SUPPLIER_QUOTATION' });
    state = applyDocIntelligenceStatus(state, 'READY_FOR_ADAPTER');
    expect(state.status).toBe('READY_FOR_ADAPTER');
  });

  it('isReadyForAdapter requires classification, supplier, and matched lines', () => {
    expect(
      isReadyForAdapter(
        baseState({
          classification: 'UNKNOWN',
          matching: {
            matchedAt: new Date().toISOString(),
            supplier: {
              status: 'MATCHED_MANUAL',
              supplierId: 's1',
              matchedOn: 'MANUAL',
              reason: null,
              candidates: [],
            },
            lines: [
              {
                sourceLineNumber: 1,
                status: 'MATCHED_SKU',
                localProductId: 'p1',
                matchedOn: 'SKU',
                reason: null,
                uomCompatible: true,
                candidates: [],
              },
            ],
          },
        }),
      ),
    ).toBe(false);

    expect(
      isReadyForAdapter(
        baseState({
          classification: 'SUPPLIER_QUOTATION',
          extraction: {
            providerId: 't',
            extractedAt: new Date().toISOString(),
            warnings: [],
            header: {},
            lines: [{ sourceLineNumber: 1 }],
          },
          matching: {
            matchedAt: new Date().toISOString(),
            supplier: {
              status: 'MATCHED_MANUAL',
              supplierId: 's1',
              matchedOn: 'MANUAL',
              reason: null,
              candidates: [],
            },
            lines: [
              {
                sourceLineNumber: 1,
                status: 'UNRESOLVED',
                localProductId: null,
                matchedOn: null,
                reason: 'no match',
                uomCompatible: null,
                candidates: [],
              },
            ],
          },
        }),
      ),
    ).toBe(false);

    expect(
      isReadyForAdapter(
        baseState({
          classification: 'SUPPLIER_QUOTATION',
          matching: {
            matchedAt: new Date().toISOString(),
            supplier: {
              status: 'MATCHED_MANUAL',
              supplierId: 's1',
              matchedOn: 'MANUAL',
              reason: null,
              candidates: [],
            },
            lines: [
              {
                sourceLineNumber: 1,
                status: 'MATCHED_MANUAL',
                localProductId: 'p1',
                matchedOn: 'MANUAL',
                reason: null,
                uomCompatible: true,
                candidates: [],
              },
              {
                sourceLineNumber: 2,
                status: 'SKIPPED',
                localProductId: null,
                matchedOn: null,
                reason: 'skip',
                uomCompatible: null,
                candidates: [],
              },
            ],
          },
        }),
      ),
    ).toBe(true);
  });

  it('PDF provenance includes fieldPath + validationStatus (even when parse fails)', async () => {
    const buf = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.from('1 0 obj<<>>endobj\n'),
      Buffer.from('trailer<<>>\n'),
    ]);
    const result = await pdfEmbeddedTextProvider.extract({
      buffer: buf,
      detectedMimeType: 'application/pdf',
      originalFilename: 'multi.pdf',
      kind: 'pdf',
    });
    expect(result.providerId).toBe('pdf-embedded-text');
    expect((result.header.provenance ?? []).length).toBeGreaterThan(0);
    expect(result.header.provenance?.every((p) => p.validationStatus != null)).toBe(true);
    expect(result.header.provenance?.some((p) => p.fieldPath?.startsWith('header.'))).toBe(true);
  });

  it('tabular lines carry fieldPath + validationStatus provenance', async () => {
    const csv = Buffer.from('SKU,Qty,Unit Price\nX,2,10\n', 'utf8');
    const result = await tabularProvider.extract({
      buffer: csv,
      detectedMimeType: 'text/csv',
      originalFilename: 'a.csv',
      kind: 'csv',
    });
    const prov = result.lines[0].provenance ?? [];
    expect(prov.some((p) => p.validationStatus === 'EXTRACTED')).toBe(true);
    expect(prov.some((p) => p.fieldPath === 'lines.0.sku' || p.fieldPath === 'lines.0.supplierProductCode')).toBe(
      true,
    );
  });

  it('parser recovery / identification notes do not block EXTRACTED status', () => {
    expect(isDocIntReviewBlockingWarning('Identified as SUPPLIER_TAX_INVOICE (95%): title: invoice')).toBe(
      false,
    );
    expect(
      isDocIntReviewBlockingWarning(
        'Inflated 1 PDF content stream(s) for text recovery.',
      ),
    ).toBe(false);
    expect(
      isDocIntReviewBlockingWarning(
        'Primary PDF parser (pdf-parse 1.1.1 / pdf.js) diagnostic: bad XRef entry. Independent stream recovery was used; this is not treated as a corrupt file.',
      ),
    ).toBe(false);
    expect(
      isDocIntReviewBlockingWarning(
        'Invoice date "12/8/2026" is ambiguous (day/month). Original text kept; confirm before posting.',
      ),
    ).toBe(true);
    expect(isDocIntReviewBlockingWarning('No line items parsed.')).toBe(true);
  });
});
