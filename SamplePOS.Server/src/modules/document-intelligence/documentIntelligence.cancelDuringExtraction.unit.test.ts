/**
 * Cancel while an extraction runs: the cancel answers at once (it never waits minutes behind the
 * OCR on the document lock), the extraction's late result never revives the cancelled upload, and
 * racing cancels record exactly one cancellation.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

type StoredDoc = { id: string; originalName: string; mimeType: string; path: string; metadata: Record<string, unknown> };
const store = new Map<string, StoredDoc>();
const logAction = jest.fn(async () => undefined);
const updateDocumentMetadata = jest.fn(async (id: string, metadata: Record<string, unknown>) => {
  const doc = store.get(id);
  if (doc) store.set(id, { ...doc, metadata: structuredClone(metadata) });
});

let finishExtraction!: (ok: boolean) => void;
const runExtraction = jest.fn(
  () =>
    new Promise((resolve, reject) => {
      finishExtraction = (ok) =>
        ok
          ? resolve({
              providerId: 't',
              extractedAt: '2026-12-23T00:00:00.000Z',
              warnings: [],
              header: { externalDocumentNumber: 'INV-9', supplierName: 'Pharma Ltd', documentTypeHint: 'SUPPLIER_TAX_INVOICE' },
              lines: [{ sourceLineNumber: 1, description: 'Ablept 500mg', quantity: 10, unitPrice: 100 }],
            })
          : reject(new Error('ocr crashed'));
    }),
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docint-cancel-'));
const pdfPath = path.join(tmpDir, 'scan.pdf');
fs.writeFileSync(pdfPath, '%PDF-1.4\n% test\n');

jest.unstable_mockModule('./extraction/providerRegistry.js', () => ({ runExtraction }));
jest.unstable_mockModule('./documentIntelligenceMatchingService.js', () => ({
  runDocumentMatching: async () => ({ matchedAt: '2026-12-23T00:00:00.000Z', supplier: null, lines: [] }),
  applyMatchingToState: (state: Record<string, unknown>, matching: unknown) => ({ ...state, matching }),
}));
jest.unstable_mockModule('../documents/documentService.js', () => ({
  DocumentService: class {
    updateDocumentMetadata = updateDocumentMetadata;
    getDocumentFile = async () => ({ filePath: pdfPath });
    getUploadDir = () => tmpDir;
  },
}));
jest.unstable_mockModule('../audit/auditService.js', () => ({ logAction }));
jest.unstable_mockModule('./docIntCatalogueLookup.js', () => ({
  docIntCatalogueLookup: { byId: async () => null },
}));

const { DocumentIntelligenceService } = await import('./documentIntelligenceService.js');
const { createInitialDocIntelligenceState } = await import('../../../../shared/domain/documentIntelligenceSsot.js');

const USER = '11111111-1111-1111-1111-111111111111';
const actor = { userId: USER, audit: { userId: USER } };
const stateOf = (id: string) =>
  (store.get(id)!.metadata as { docIntelligence: Record<string, any> }).docIntelligence;

function put(id: string, status: string) {
  store.set(id, {
    id,
    originalName: 'scan.pdf',
    mimeType: 'application/pdf',
    path: 'scan.pdf',
    metadata: {
      docIntelligence: {
        ...createInitialDocIntelligenceState({
          contentHash: `hash-${id}`,
          detectedMimeType: 'application/pdf',
          originalFilename: 'scan.pdf',
        }),
        status,
        extraction: null,
        matching: null,
        linkedBusiness: null,
      },
    },
  });
}

function makeService() {
  const svc = new DocumentIntelligenceService({} as never);
  (svc as unknown as { repo: unknown }).repo = {
    findById: async (id: string) => structuredClone(store.get(id) ?? null),
    findByContentHash: async () => [],
    findSameDocumentNumber: async () => [],
    findGoodsReceiptStatus: async () => null,
    findPurchaseOrderStatus: async () => null,
    findRetentionPolicyOverride: async () => null,
    findBusinessDependencies: async () => [],
    updateMetadataIfUnchanged: async (id: string, expected: Record<string, unknown>, metadata: Record<string, unknown>) => {
      const doc = store.get(id);
      if (!doc || JSON.stringify(doc.metadata) !== JSON.stringify(expected)) return false;
      store.set(id, { ...doc, metadata: structuredClone(metadata) });
      return true;
    },
    updateMetadataUnlessPurging: async (id: string, metadata: Record<string, unknown>) => {
      const doc = store.get(id);
      if (!doc) return false;
      store.set(id, { ...doc, metadata: structuredClone(metadata) });
      return true;
    },
  };
  return svc;
}

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Resolves to 'pending' when the promise has not settled within `ms`. */
const settledWithin = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p.then(() => 'settled' as const), new Promise<'pending'>((r) => setTimeout(() => r('pending'), ms))]);

beforeEach(() => {
  store.clear();
  runExtraction.mockClear();
  logAction.mockClear();
});

afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('DocInt cancel while the extraction is running', () => {
  it('cancel answers at once; the finished extraction does not overwrite CANCELLED', async () => {
    put('run-1', 'QUEUED');
    const svc = makeService();
    const extraction = svc.processExtraction('run-1', undefined, { firstRunOnly: true });
    await waitFor(() => runExtraction.mock.calls.length === 1);
    expect(stateOf('run-1').status).toBe('PROCESSING');

    const cancel = svc.cancel('run-1', actor as never, 'Wrong file uploaded');
    expect(await settledWithin(cancel, 500)).toBe('settled');
    expect((await cancel).state?.status).toBe('CANCELLED');

    finishExtraction(true);
    await extraction;
    const st = stateOf('run-1');
    expect(st.status).toBe('CANCELLED');
    expect(st.extraction).toBeNull();
    expect(st.lifecycle.cancellation).toMatchObject({ by: USER, reason: 'Wrong file uploaded' });
    expect(st.lifecycle.events.map((e: { action: string }) => e.action)).toEqual(['CANCEL']);
    expect(st.statusHistory.at(-1)).toMatchObject({ to: 'CANCELLED' });
    expect(st.statusHistory.filter((h: { to: string }) => h.to === 'NEEDS_REVIEW' || h.to === 'EXTRACTED')).toEqual([]);
  });

  it('a failing extraction after the cancel leaves CANCELLED, not FAILED, and does not throw', async () => {
    put('run-2', 'QUEUED');
    const svc = makeService();
    const extraction = svc.processExtraction('run-2', undefined, { firstRunOnly: true });
    await waitFor(() => runExtraction.mock.calls.length === 1);
    await svc.cancel('run-2', actor as never, 'Not a supplier document');
    finishExtraction(false);
    await expect(extraction).resolves.toBeTruthy();
    expect(stateOf('run-2').status).toBe('CANCELLED');
    expect(stateOf('run-2').failureReason ?? null).toBeNull();
  });

  it('two cancels racing during the extraction record one cancellation; the other gets the read-only 409', async () => {
    put('run-3', 'QUEUED');
    const svc = makeService();
    const extraction = svc.processExtraction('run-3', undefined, { firstRunOnly: true });
    await waitFor(() => runExtraction.mock.calls.length === 1);
    const results = await Promise.allSettled([
      svc.cancel('run-3', actor as never, 'Wrong file uploaded'),
      svc.cancel('run-3', actor as never, 'Second tab'),
    ]);
    expect(results[0]).toMatchObject({ status: 'fulfilled', value: { state: { status: 'CANCELLED' } } });
    expect(results[1]).toMatchObject({
      status: 'rejected',
      reason: { statusCode: 409, message: 'Cancelled — the document is read-only.' },
    });
    finishExtraction(true);
    await extraction;
    await expect(svc.cancel('run-3', actor as never, 'once more')).rejects.toMatchObject({ statusCode: 409 });
    const st = stateOf('run-3');
    expect(st.lifecycle.events).toHaveLength(1);
    expect(st.lifecycle.cancellation.reason).toBe('Wrong file uploaded');
    expect(st.statusHistory.filter((h: { to: string }) => h.to === 'CANCELLED')).toHaveLength(1);
    expect(logAction.mock.calls.filter((c) => (c as unknown[])[1] && ((c as unknown[])[1] as { action: string }).action === 'CANCEL')).toHaveLength(1);
  });

  it('without a cancel the extraction result is saved as before', async () => {
    put('run-4', 'QUEUED');
    const svc = makeService();
    const extraction = svc.processExtraction('run-4', undefined, { firstRunOnly: true });
    await waitFor(() => runExtraction.mock.calls.length === 1);
    finishExtraction(true);
    await extraction;
    const st = stateOf('run-4');
    expect(['NEEDS_REVIEW', 'EXTRACTED']).toContain(st.status);
    expect(st.extraction.lines).toHaveLength(1);
  });

  it('a spreadsheet finishes while another document is still being read by OCR', async () => {
    put('slow', 'QUEUED');
    put('sheet', 'QUEUED');
    put('next-scan', 'QUEUED');
    const sheet = stateOf('sheet');
    sheet.detectedMimeType = 'text/csv';
    const svc = makeService();
    const slow = svc.processExtraction('slow', undefined, { firstRunOnly: true });
    await waitFor(() => runExtraction.mock.calls.length === 1);
    const finishSlow = finishExtraction;

    const next = svc.processExtraction('next-scan', undefined, { firstRunOnly: true });
    const spreadsheet = svc.processExtraction('sheet', undefined, { firstRunOnly: true });
    await waitFor(() => runExtraction.mock.calls.length === 2);
    const finishSheet = finishExtraction;
    expect(stateOf('next-scan').status).toBe('QUEUED');
    finishSheet(true);
    await spreadsheet;
    expect(['NEEDS_REVIEW', 'EXTRACTED']).toContain(stateOf('sheet').status);
    expect(stateOf('slow').status).toBe('PROCESSING');

    finishSlow(true);
    await slow;
    await waitFor(() => runExtraction.mock.calls.length === 3);
    finishExtraction(true);
    await next;
    expect(runExtraction).toHaveBeenCalledTimes(3);
    expect(stateOf('next-scan').extraction.lines).toHaveLength(1);
  });

  it('a cancel of a queued upload means the worker never extracts it', async () => {
    put('run-5', 'QUEUED');
    const svc = makeService();
    await svc.cancel('run-5', actor as never, 'Uploaded by mistake');
    await svc.processExtraction('run-5', undefined, { firstRunOnly: true });
    expect(runExtraction).not.toHaveBeenCalled();
    expect(stateOf('run-5').status).toBe('CANCELLED');
  });
});
