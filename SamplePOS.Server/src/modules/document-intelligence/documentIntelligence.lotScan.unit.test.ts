/**
 * Opening a document never runs PDF page OCR in the request: the scan runs once in the
 * background, saves without overwriting concurrent edits, and backs off after a failure.
 * An upload's queued job and its inline image kick extract the document once, not twice.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

type Line = Record<string, unknown> & { sourceLineNumber: number };
type Hybrid = { lines: Line[]; warnings: string[]; status: string; ocrPageCount: number };

const enrichPdfLinesWithPageOcr = jest.fn<(args: { lines: Line[] }) => Promise<Hybrid>>();
const runExtraction = jest.fn(async () => {
  throw new Error('extractor-called');
});
const logAction = jest.fn(async () => undefined);

type StoredDoc = { id: string; originalName: string; mimeType: string; path: string; metadata: Record<string, unknown> };
const store = new Map<string, StoredDoc>();
const updateDocumentMetadata = jest.fn(async (id: string, metadata: Record<string, unknown>) => {
  const doc = store.get(id);
  if (doc) store.set(id, { ...doc, metadata: structuredClone(metadata) });
});
const updateMetadataIfUnchanged = jest.fn(
  async (id: string, expected: Record<string, unknown>, metadata: Record<string, unknown>) => {
    const doc = store.get(id);
    if (!doc || JSON.stringify(doc.metadata) !== JSON.stringify(expected)) return false;
    store.set(id, { ...doc, metadata: structuredClone(metadata) });
    return true;
  },
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docint-lotscan-'));
const pdfPath = path.join(tmpDir, 'invoice.pdf');
fs.writeFileSync(pdfPath, '%PDF-1.4\n% test\n');

jest.unstable_mockModule('./extraction/hybridPdfLotEnrichment.js', () => ({
  enrichPdfLinesWithPageOcr,
  ocrEntirePdfToText: async () => {
    throw new Error('Unexpected full-page OCR');
  },
  extractionNeedsLotHeal: (ext: { lines?: Line[]; lotEnrichment?: unknown } | null | undefined) =>
    Boolean(ext?.lines?.length) && !ext?.lotEnrichment,
  buildLotEnrichmentMeta: (status: string, ocrPageCount?: number) => ({
    revision: 1,
    status,
    at: '2026-12-23T00:00:00.000Z',
    ocrPageCount,
  }),
}));
jest.unstable_mockModule('./extraction/providerRegistry.js', () => ({ runExtraction }));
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

const actor = {
  userId: '11111111-1111-1111-1111-111111111111',
  audit: { userId: '11111111-1111-1111-1111-111111111111' },
};

const LINES: Line[] = [
  { sourceLineNumber: 1, description: 'Ablept 500mg', quantity: 10, unitPrice: 100 },
  { sourceLineNumber: 2, description: 'Manix 20mg', quantity: 5, unitPrice: 200 },
];

const lot = (batchNumber: string, expiryDate: string, quantity: number) => ({
  batchNumber,
  manufacturingDate: null,
  expiryDate,
  expiryPrecision: 'DAY',
  originalExpiryText: expiryDate,
  originalMfgText: null,
  quantity,
  uom: 'EA',
  sourcePage: 1,
  fieldConfidence: 0.9,
  reviewStatus: 'EXTRACTED',
  flags: [],
});

const SCANNED: Line[] = [
  { ...LINES[0]!, proposedLots: [lot('AB123', '2027-05-31', 10)] },
  { ...LINES[1]!, proposedLots: [lot('MX456', '2028-01-31', 5)] },
];

function makeState(status = 'NEEDS_REVIEW') {
  return {
    ...createInitialDocIntelligenceState({
      contentHash: 'hash-scan',
      detectedMimeType: 'application/pdf',
      originalFilename: 'invoice.pdf',
    }),
    status,
    classification: 'SUPPLIER_TAX_INVOICE',
    extraction: {
      providerId: 't',
      extractedAt: '2026-12-23T00:00:00.000Z',
      warnings: [],
      header: { externalDocumentNumber: null, supplierName: 'Pharma Ltd', rawTextPreview: '' },
      lines: structuredClone(LINES),
      pageCount: 2,
      lotEnrichment: null,
    },
    matching: { matchedAt: '2026-12-23T00:00:00.000Z', supplier: null, lines: [] },
    linkedBusiness: null,
  };
}

function put(id: string, state: Record<string, unknown>) {
  store.set(id, {
    id,
    originalName: 'invoice.pdf',
    mimeType: 'application/pdf',
    path: 'invoice.pdf',
    metadata: { docIntelligence: structuredClone(state) },
  });
}

const stateOf = (id: string) =>
  (store.get(id)!.metadata as { docIntelligence: Record<string, any> }).docIntelligence;

function makeService() {
  const svc = new DocumentIntelligenceService({} as never);
  (svc as unknown as { repo: unknown }).repo = {
    findById: async (id: string) => structuredClone(store.get(id) ?? null),
    findByContentHash: async () => [],
    findSameDocumentNumber: async () => [],
    findGoodsReceiptStatus: async () => null,
    findPurchaseOrderStatus: async () => null,
    updateMetadataIfUnchanged,
    findRetentionPolicyOverride: async () => null,
    findBusinessDependencies: async () => [],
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

function deferredScan() {
  let resolve!: (h: Hybrid) => void;
  let reject!: (e: Error) => void;
  enrichPdfLinesWithPageOcr.mockImplementation(
    () =>
      new Promise<Hybrid>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
  );
  return {
    finish: () => resolve({ lines: structuredClone(SCANNED), warnings: [], status: 'COMPLETE', ocrPageCount: 2 }),
    fail: () => reject(new Error('raster crashed')),
  };
}

beforeEach(() => {
  store.clear();
  enrichPdfLinesWithPageOcr.mockReset();
  runExtraction.mockClear();
  updateDocumentMetadata.mockClear();
  updateMetadataIfUnchanged.mockClear();
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('DocInt open: PDF lot scan never runs inside the request', () => {
  it('five concurrent opens return at once and start exactly one background scan', async () => {
    put('scan-1', makeState());
    const scan = deferredScan();
    const svc = makeService();

    const opened = await Promise.all(Array.from({ length: 5 }, () => svc.get('scan-1')));
    // Every open answered while the scan is still unresolved.
    for (const r of opened) expect(r.lotScanPending).toBe(true);
    await waitFor(() => enrichPdfLinesWithPageOcr.mock.calls.length === 1);
    expect(stateOf('scan-1').extraction.lotEnrichment).toBeNull();

    scan.finish();
    await waitFor(() => stateOf('scan-1').extraction.lotEnrichment?.status === 'COMPLETE');
    const stored = stateOf('scan-1').extraction.lines;
    expect(stored.map((l: Line) => l.sourceLineNumber)).toEqual([1, 2]);
    expect(stored[0].proposedLots).toEqual([expect.objectContaining({ batchNumber: 'AB123', quantity: 10 })]);
    expect(stored[1].proposedLots).toEqual([expect.objectContaining({ batchNumber: 'MX456', quantity: 5 })]);

    // Healed: later opens neither rescan nor rewrite.
    const writes = updateMetadataIfUnchanged.mock.calls.length + updateDocumentMetadata.mock.calls.length;
    for (let i = 0; i < 3; i++) expect((await svc.get('scan-1')).lotScanPending).toBe(false);
    expect(enrichPdfLinesWithPageOcr).toHaveBeenCalledTimes(1);
    expect(updateMetadataIfUnchanged.mock.calls.length + updateDocumentMetadata.mock.calls.length).toBe(writes);
  });

  it('an edit made during the scan is kept; untouched lines still get the scanned lots', async () => {
    put('scan-2', makeState());
    const scan = deferredScan();
    const svc = makeService();

    await svc.get('scan-2');
    await waitFor(() => enrichPdfLinesWithPageOcr.mock.calls.length === 1);
    // Operator corrects line 2 while the scan runs (the scan holds no document lock).
    await svc.correct('scan-2', 'lines.1.description', 'Manix 20mg tablets', actor as never);
    expect(stateOf('scan-2').extraction.lines[1].description).toBe('Manix 20mg tablets');

    scan.finish();
    await waitFor(() => stateOf('scan-2').extraction.lotEnrichment?.status === 'COMPLETE');
    const stored = stateOf('scan-2').extraction.lines;
    expect(stored[1].description).toBe('Manix 20mg tablets');
    expect(stored[1].proposedLots ?? []).toEqual([]);
    expect(stored[0].proposedLots).toEqual([expect.objectContaining({ batchNumber: 'AB123' })]);
    expect(stateOf('scan-2').corrections).toHaveLength(1);
  });

  it('a failed scan is not retried on every open (backs off)', async () => {
    put('scan-3', makeState());
    const scan = deferredScan();
    const svc = makeService();

    await svc.get('scan-3');
    await waitFor(() => enrichPdfLinesWithPageOcr.mock.calls.length === 1);
    scan.fail();
    await new Promise((r) => setTimeout(r, 30));

    for (let i = 0; i < 3; i++) expect((await svc.get('scan-3')).lotScanPending).toBe(false);
    expect(enrichPdfLinesWithPageOcr).toHaveBeenCalledTimes(1);
    expect(stateOf('scan-3').extraction.lotEnrichment).toBeNull();
  });

  it('the scan adds lots only: no rows added, numbers/quantities kept, renumbered rows paired by description', async () => {
    put('scan-5', makeState());
    const svc = makeService();
    enrichPdfLinesWithPageOcr.mockImplementation(async () => ({
      lines: [
        // Same product as line 1 but carrying another printed number; number 1 is a different product.
        { sourceLineNumber: 7, description: 'ABLEPT 500MG', quantity: 99, unitPrice: 1, proposedLots: [lot('AB123', '2027-05-31', 10)] },
        { sourceLineNumber: 1, description: 'Recovered product A', quantity: 3, unitPrice: 50, proposedLots: [lot('ZZ1', '2027-01-31', 3)] },
        { sourceLineNumber: 2, description: 'Manix 20mg', quantity: 5, unitPrice: 200, proposedLots: [lot('MX456', '2028-01-31', 5)] },
        { sourceLineNumber: 8, description: 'Recovered product B', quantity: 1, unitPrice: 10, proposedLots: [] },
      ],
      warnings: [],
      status: 'COMPLETE',
      ocrPageCount: 2,
    }));

    await svc.get('scan-5');
    await waitFor(() => stateOf('scan-5').extraction.lotEnrichment?.status === 'COMPLETE');
    const stored = stateOf('scan-5').extraction;
    expect(stored.lines.map((l: Line) => [l.sourceLineNumber, l.description, l.quantity, l.unitPrice])).toEqual([
      [1, 'Ablept 500mg', 10, 100],
      [2, 'Manix 20mg', 5, 200],
    ]);
    expect(stored.lines[0].proposedLots).toEqual([expect.objectContaining({ batchNumber: 'AB123' })]);
    expect(stored.lines[1].proposedLots).toEqual([expect.objectContaining({ batchNumber: 'MX456' })]);
    expect(stored.warnings).toEqual(
      expect.arrayContaining([expect.stringMatching(/found 2 product row\(s\) not in this extraction.*reprocess/)]),
    );
  });

  it('a copy blocked from reuse (same file already received) never starts a scan', async () => {
    put('used', { ...makeState('COMMITTED'), linkedBusiness: { purchaseOrderId: 'po-1', goodsReceiptId: 'gr-1' } });
    put('copy', makeState());
    const svc = makeService();
    const repo = (svc as unknown as { repo: Record<string, unknown> }).repo;
    repo.findByContentHash = async (_hash: string, excludeId: string) =>
      [...store.values()].filter((d) => d.id !== excludeId).map((d) => structuredClone(d));

    for (let i = 0; i < 3; i++) {
      const res = await svc.get('copy');
      expect(res.state?.reuseBlock).toMatchObject({ otherDocumentId: 'used', match: 'SAME_FILE' });
      expect(res.lotScanPending).toBe(false);
    }
    await svc.runLotHeal('copy');
    await new Promise((r) => setTimeout(r, 20));
    expect(enrichPdfLinesWithPageOcr).not.toHaveBeenCalled();
    expect(stateOf('copy').extraction.lotEnrichment).toBeNull();
  });

  it('closed uploads (committed or cancelled) never start a scan', async () => {
    put('scan-4', makeState('CANCELLED'));
    const svc = makeService();
    expect((await svc.get('scan-4')).lotScanPending).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(enrichPdfLinesWithPageOcr).not.toHaveBeenCalled();
  });
});

describe('DocInt extraction: queued job + inline image kick extract once', () => {
  it('the second first-run call on an extracted document is a no-op (no OCR, no write)', async () => {
    put('img-1', makeState('NEEDS_REVIEW'));
    const svc = makeService();
    const before = JSON.stringify(store.get('img-1')!.metadata);

    for (let i = 0; i < 2; i++) await svc.processExtraction('img-1', undefined, { firstRunOnly: true });
    expect(runExtraction).not.toHaveBeenCalled();
    expect(updateDocumentMetadata).not.toHaveBeenCalled();
    expect(JSON.stringify(store.get('img-1')!.metadata)).toBe(before);
  });

  it('an operator retry (not first-run) still re-extracts', async () => {
    put('img-2', makeState('NEEDS_REVIEW'));
    await expect(makeService().processExtraction('img-2', actor as never)).rejects.toThrow('extractor-called');
    expect(runExtraction).toHaveBeenCalledTimes(1);
  });

  it('Retry processing returns at once (PROCESSING) and extracts exactly once in the background', async () => {
    put('img-3', makeState('NEEDS_REVIEW'));
    let release!: () => void;
    runExtraction.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          release = () => reject(new Error('extractor-called'));
        }),
    );
    const svc = makeService();

    await svc.reprocess('img-3', actor as never);
    expect(stateOf('img-3').status).toBe('PROCESSING');
    expect(stateOf('img-3').statusHistory.at(-1)).toMatchObject({ to: 'PROCESSING', note: 'reprocess-requested' });
    // A second click while it runs does not queue another extraction.
    await svc.reprocess('img-3', actor as never);
    await waitFor(() => runExtraction.mock.calls.length === 1);

    release();
    await waitFor(() => stateOf('img-3').status === 'FAILED');
    await new Promise((r) => setTimeout(r, 30));
    expect(runExtraction).toHaveBeenCalledTimes(1);
  });
});

describe('DocInt corrections: only allowlisted fields, addressed by printed line number', () => {
  const reject400 = async (svc: ReturnType<typeof makeService>, id: string, path: string, value: unknown) => {
    await expect(svc.correct(id, path, value, actor as never)).rejects.toMatchObject({ statusCode: 400 });
  };

  it('prototype paths are refused and nothing in the process or the record changes', async () => {
    put('c-1', makeState());
    const svc = makeService();
    const before = JSON.stringify(store.get('c-1')!.metadata);
    for (const path of ['__proto__.polluted', 'lines.__proto__.polluted', 'constructor.prototype.polluted', 'header.__proto__', 'lines.0.__proto__']) {
      await reject400(svc, 'c-1', path, 'yes');
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    expect(JSON.stringify(store.get('c-1')!.metadata)).toBe(before);
    expect(updateMetadataIfUnchanged).not.toHaveBeenCalled();
    expect(updateDocumentMetadata).not.toHaveBeenCalled();
  });

  it('no sparse rows, no line-number edits, no fields outside the allowlist', async () => {
    put('c-2', makeState());
    const svc = makeService();
    await reject400(svc, 'c-2', 'lines.5.description', 'ghost');
    await reject400(svc, 'c-2', 'lineNo.99.quantity', 1);
    await reject400(svc, 'c-2', 'lines.0.sourceLineNumber', 2);
    await reject400(svc, 'c-2', 'lines.0.raw', {});
    await reject400(svc, 'c-2', 'providerId', 'x');
    await reject400(svc, 'c-2', 'lines.0.quantity', 'ten');
    expect(stateOf('c-2').extraction.lines.map((l: Line) => l.sourceLineNumber)).toEqual([1, 2]);
    expect(stateOf('c-2').corrections).toEqual([]);
  });

  it('a lineNo correction lands on that printed line even if the array order differs', async () => {
    const s = makeState();
    s.extraction.lines.reverse();
    put('c-3', s);
    const svc = makeService();
    await svc.correct('c-3', 'lineNo.1.quantity', '12', actor as never);
    const lines = stateOf('c-3').extraction.lines as Line[];
    expect(lines.find((l) => l.sourceLineNumber === 1)?.quantity).toBe(12);
    expect(lines.find((l) => l.sourceLineNumber === 2)?.quantity).toBe(5);
    expect(stateOf('c-3').corrections.at(-1)).toMatchObject({ path: 'lineNo.1.quantity', previousValue: 10, newValue: 12 });
  });

  it('header numbers accept "354,000" as 354000; repeating the same value writes nothing', async () => {
    put('c-4', makeState());
    const svc = makeService();
    await svc.correct('c-4', 'header.total', '354,000', actor as never);
    expect(stateOf('c-4').extraction.header.total).toBe(354000);
    const writes = updateMetadataIfUnchanged.mock.calls.length + updateDocumentMetadata.mock.calls.length;
    await svc.correct('c-4', 'header.total', 354000, actor as never);
    expect(updateMetadataIfUnchanged.mock.calls.length + updateDocumentMetadata.mock.calls.length).toBe(writes);
    expect(stateOf('c-4').corrections).toHaveLength(1);
  });
});

describe('DocInt extraction killed by a restart (stuck PROCESSING)', () => {
  function processingSince(msAgo: number) {
    const s = makeState('PROCESSING');
    s.statusHistory = [
      ...s.statusHistory,
      { from: 'NEEDS_REVIEW', to: 'PROCESSING', at: new Date(Date.now() - msAgo).toISOString(), by: null, note: 'extraction-start' },
    ];
    return s;
  }

  it('opening it resumes the extraction exactly once, however many opens race', async () => {
    put('dead-1', processingSince(5 * 60 * 1000));
    const svc = makeService();
    await Promise.all(Array.from({ length: 4 }, () => svc.get('dead-1')));
    await waitFor(() => stateOf('dead-1').status === 'FAILED');
    await svc.get('dead-1');
    await new Promise((r) => setTimeout(r, 30));
    expect(runExtraction).toHaveBeenCalledTimes(1);
  });

  it('a run that just started is left alone', async () => {
    put('dead-2', processingSince(5 * 1000));
    await makeService().get('dead-2');
    await new Promise((r) => setTimeout(r, 30));
    expect(runExtraction).not.toHaveBeenCalled();
    expect(stateOf('dead-2').status).toBe('PROCESSING');
  });

  it('a long extraction still running in this process is not started twice', async () => {
    put('dead-3', makeState('NEEDS_REVIEW'));
    let release!: () => void;
    runExtraction.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          release = () => reject(new Error('extractor-called'));
        }),
    );
    const svc = makeService();
    await svc.reprocess('dead-3', actor as never);
    await waitFor(() => runExtraction.mock.calls.length === 1);
    const st = stateOf('dead-3');
    for (const h of st.statusHistory) h.at = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    for (let i = 0; i < 3; i++) await svc.get('dead-3');
    release();
    await waitFor(() => stateOf('dead-3').status === 'FAILED');
    await new Promise((r) => setTimeout(r, 30));
    expect(runExtraction).toHaveBeenCalledTimes(1);
  });
});
