/**
 * Once goods are received from a document, that document — and any other upload of the same
 * file or the same supplier invoice — must never be used for a PO or GR again.
 */
import { jest } from '@jest/globals';

const createPO = jest.fn();
const createGR = jest.fn();
const submitPO = jest.fn();
const getPOById = jest.fn(async () => null);
const findOpenPoByNoteContains = jest.fn(async () => null);
const findDraftGRByPurchaseOrderId = jest.fn(async () => null);
const logAction = jest.fn(async () => undefined);

type StoredDoc = { id: string; originalName: string; mimeType: string; metadata: Record<string, unknown> };
const store = new Map<string, StoredDoc>();
const grStatus = new Map<string, { status: string; receiptNumber: string }>();
const poStatus = new Map<string, { status: string; orderNumber: string }>();
const updateDocumentMetadata = jest.fn(async (id: string, metadata: Record<string, unknown>) => {
  const doc = store.get(id);
  if (doc) store.set(id, { ...doc, metadata: structuredClone(metadata) });
});
/** Mirrors the SQL compare-and-set: writes only while the stored metadata equals `expected`. */
const updateMetadataIfUnchanged = jest.fn(
  async (id: string, expected: Record<string, unknown>, metadata: Record<string, unknown>) => {
    const doc = store.get(id);
    if (!doc || JSON.stringify(doc.metadata) !== JSON.stringify(expected)) return false;
    store.set(id, { ...doc, metadata: structuredClone(metadata) });
    return true;
  },
);
const writeCount = () => updateDocumentMetadata.mock.calls.length + updateMetadataIfUnchanged.mock.calls.length;

jest.unstable_mockModule('../purchase-orders/purchaseOrderService.js', () => ({
  purchaseOrderService: { createPO, submitPO },
}));
jest.unstable_mockModule('../purchase-orders/purchaseOrderRepository.js', () => ({
  purchaseOrderRepository: { getPOById, findOpenPoByNoteContains },
}));
jest.unstable_mockModule('../goods-receipts/goodsReceiptService.js', () => ({
  goodsReceiptService: { createGR },
}));
jest.unstable_mockModule('../goods-receipts/goodsReceiptRepository.js', () => ({
  goodsReceiptRepository: { findDraftGRByPurchaseOrderId },
}));
jest.unstable_mockModule('../documents/documentService.js', () => ({
  DocumentService: class {
    updateDocumentMetadata = updateDocumentMetadata;
  },
}));
jest.unstable_mockModule('../audit/auditService.js', () => ({ logAction }));
jest.unstable_mockModule('../../utils/dateRange.js', () => ({
  BUSINESS_TIMEZONE: 'Africa/Kampala',
  getBusinessDate: () => '2026-12-18',
  getBusinessYear: () => 2026,
  getBusinessMonth: () => 12,
  getBusinessDay: () => 18,
}));
jest.unstable_mockModule('./docIntCatalogueLookup.js', () => ({
  docIntCatalogueLookup: {
    byId: async () => ({
      productId: 'prod-1',
      sku: 'ORA-15',
      barcode: null,
      name: 'Oracure Gel 15gm',
      baseUomName: 'EA',
      isActive: true,
      trackExpiry: true,
    }),
  },
}));

const { DocumentIntelligenceService } = await import('./documentIntelligenceService.js');
const { createInitialDocIntelligenceState, docIntDocumentInUse } = await import(
  '../../../../shared/domain/documentIntelligenceSsot.js'
);
const { docIntelligenceWorkbench } = await import(
  '../../../../shared/domain/documentIntelligenceWorkflowSsot.js'
);

const actor = {
  userId: '11111111-1111-1111-1111-111111111111',
  audit: { userId: '11111111-1111-1111-1111-111111111111' },
};

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    ...createInitialDocIntelligenceState({
      contentHash: 'hash-oracure',
      detectedMimeType: 'application/pdf',
      originalFilename: 'invoice.pdf',
    }),
    status: 'READY_FOR_ADAPTER',
    classification: 'SUPPLIER_INVOICE',
    extraction: {
      providerId: 't',
      extractedAt: '2026-12-18T00:00:00.000Z',
      warnings: [],
      header: { externalDocumentNumber: 'INV-7731', supplierName: 'Pharma Ltd' },
      lines: [
        {
          sourceLineNumber: 1,
          description: 'Oracure Gel 15gm',
          quantity: 3,
          unitPrice: 4500,
          proposedLots: [
            {
              batchNumber: '241786',
              manufacturingDate: null,
              expiryDate: '2027-07-02',
              expiryPrecision: 'DAY',
              originalExpiryText: '02/07/2027',
              originalMfgText: null,
              quantity: 3,
              uom: 'EA',
              sourcePage: 1,
              fieldConfidence: 0.9,
              reviewStatus: 'EXTRACTED',
              flags: [],
            },
          ],
        },
      ],
    },
    matching: {
      matchedAt: '2026-12-18T00:00:00.000Z',
      supplier: { status: 'MATCHED_MANUAL', supplierId: 'sup-1', matchedOn: 'MANUAL', reason: null, candidates: [] },
      lines: [
        {
          sourceLineNumber: 1,
          status: 'MATCHED_MANUAL',
          localProductId: 'prod-1',
          matchedOn: 'MANUAL',
          reason: null,
          uomCompatible: true,
          candidates: [],
        },
      ],
    },
    linkedBusiness: null,
    ...overrides,
  };
}

function put(id: string, state: Record<string, unknown>, originalName = `${id}.pdf`) {
  store.set(id, {
    id,
    originalName,
    mimeType: 'application/pdf',
    metadata: { docIntelligence: structuredClone(state) },
  });
}

function stateOf(id: string) {
  return (store.get(id)!.metadata as { docIntelligence: Record<string, any> }).docIntelligence;
}

const stateOfDoc = (d: StoredDoc) => (d.metadata as { docIntelligence: Record<string, any> }).docIntelligence;

function makeService() {
  const svc = new DocumentIntelligenceService({} as never);
  (svc as unknown as { repo: unknown }).repo = {
    findById: async (id: string) => structuredClone(store.get(id) ?? null),
    findByContentHash: async (hash: string, excludeId?: string) =>
      [...store.values()]
        .filter((d) => d.id !== excludeId && stateOfDoc(d).contentHash === hash)
        .map((d) => structuredClone(d)),
    // Mirrors the SQL: number only (case/space-insensitive); supplier is judged by the classifier.
    findSameDocumentNumber: async (docNo: string, excludeId: string) =>
      [...store.values()]
        .filter(
          (d) =>
            d.id !== excludeId &&
            String(stateOfDoc(d).extraction?.header?.externalDocumentNumber ?? '')
              .trim()
              .toLowerCase()
              .replace(/\s+/g, ' ') === docNo.trim().toLowerCase().replace(/\s+/g, ' '),
        )
        .map((d) => structuredClone(d)),
    findGoodsReceiptStatus: async (grId: string) => grStatus.get(grId) ?? null,
    findPurchaseOrderStatus: async (poId: string) => poStatus.get(poId) ?? null,
    updateMetadataIfUnchanged,
    findRetentionPolicyOverride: async () => null,
    findBusinessDependencies: async () => [],
  };
  return svc;
}

const RECEIVED_LINK = {
  purchaseOrderId: 'po-1',
  purchaseOrderNumber: 'PO-2026-0001',
  goodsReceiptId: 'gr-1',
  goodsReceiptNumber: 'GR-2026-0001',
  preparedAt: '2026-12-18T00:00:00.000Z',
  preparedBy: actor.userId,
};

beforeEach(() => {
  store.clear();
  grStatus.clear();
  poStatus.clear();
  createPO.mockReset();
  createGR.mockReset();
  submitPO.mockReset();
  updateDocumentMetadata.mockClear();
  updateMetadataIfUnchanged.mockClear();
  logAction.mockClear();
});

describe('DocInt reuse SSOT (pure)', () => {
  it('an upload is in use once it has a PO/GR or goods were received; cancelled is not', () => {
    expect(docIntDocumentInUse({ status: 'COMMITTED', linkedBusiness: null } as never)).toBe(true);
    expect(docIntDocumentInUse({ status: 'READY_FOR_ADAPTER', linkedBusiness: { purchaseOrderId: 'p' } } as never)).toBe(true);
    expect(docIntDocumentInUse({ status: 'READY_FOR_ADAPTER', linkedBusiness: null } as never)).toBe(false);
    expect(docIntDocumentInUse({ status: 'CANCELLED', linkedBusiness: null } as never)).toBe(false);
  });

  it('a reuse-blocked upload may only be cancelled; every other action is closed with the reason', () => {
    const wb = docIntelligenceWorkbench(
      makeState({
        reuseBlock: {
          otherDocumentId: 'doc-1',
          otherFilename: 'invoice.pdf',
          match: 'SAME_FILE',
          otherReceived: true,
          purchaseOrderNumber: 'PO-2026-0001',
          goodsReceiptNumber: 'GR-2026-0001',
        },
      }) as never,
    );
    expect(wb.actions.cancel.allowed).toBe(true);
    for (const a of ['markReady', 'draftPo', 'draftGr', 'retry', 'rematch', 'editLots', 'editProduct'] as const) {
      expect(wb.actions[a].allowed).toBe(false);
      expect(wb.actions[a].reason).toMatch(/goods were already received on GR-2026-0001.*cannot be used again/);
    }
    expect(wb.primaryAction).toBeFalsy();
  });

  it('a COMMITTED upload is closed for every action, including cancel', () => {
    const wb = docIntelligenceWorkbench(makeState({ status: 'COMMITTED', linkedBusiness: RECEIVED_LINK }) as never);
    for (const gate of Object.values(wb.actions)) expect(gate.allowed).toBe(false);
  });
});

describe('DocInt: received document is never used again', () => {
  it('finalized GR marks the upload COMMITTED once (idempotent on repeated open)', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    grStatus.set('gr-1', { status: 'COMPLETED', receiptNumber: 'GR-2026-0001' });
    const svc = makeService();

    const first = await svc.get('doc-1');
    expect(first.state?.status).toBe('COMMITTED');
    expect(first.state?.linkedBusiness?.goodsReceivedAt).toBeTruthy();
    expect(first.state?.statusHistory.at(-1)).toMatchObject({
      from: 'READY_FOR_ADAPTER',
      to: 'COMMITTED',
      note: 'goods-received:GR-2026-0001',
    });
    const writes = writeCount();

    for (let i = 0; i < 3; i++) await svc.get('doc-1');
    expect(writeCount()).toBe(writes);
    expect(stateOf('doc-1').statusHistory.filter((h: { to: string }) => h.to === 'COMMITTED')).toHaveLength(1);
  });

  it('a GR still in DRAFT does not mark the upload received', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    grStatus.set('gr-1', { status: 'DRAFT', receiptNumber: 'GR-2026-0001' });
    const res = await makeService().get('doc-1');
    expect(res.state?.status).toBe('READY_FOR_ADAPTER');
  });

  it('draft GR on the received upload creates nothing', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    grStatus.set('gr-1', { status: 'COMPLETED', receiptNumber: 'GR-2026-0001' });
    const res = await makeService().prepareDraftGoodsReceipt('doc-1', actor as never);
    expect(res.alreadyPrepared).toBe(true);
    expect(createGR).not.toHaveBeenCalled();
    expect(stateOf('doc-1').status).toBe('COMMITTED');
  });

  it('re-upload of the same file is blocked from mark-ready, draft PO, and draft GR (repeated attempts)', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }), 'invoice.pdf');
    grStatus.set('gr-1', { status: 'COMPLETED', receiptNumber: 'GR-2026-0001' });
    put('doc-2', makeState({ status: 'NEEDS_REVIEW' }), 'invoice-copy.pdf');
    const svc = makeService();

    for (let i = 0; i < 2; i++) {
      await expect(svc.markReadyForAdapter('doc-2', actor as never)).rejects.toMatchObject({ statusCode: 409 });
      await expect(svc.prepareDraftPurchaseOrder('doc-2', actor as never)).rejects.toThrow(
        /This same file was already used \(upload "invoice.pdf"\) — goods were already received on GR-2026-0001/,
      );
      await expect(svc.prepareDraftGoodsReceipt('doc-2', actor as never)).rejects.toMatchObject({ statusCode: 409 });
    }
    expect(createPO).not.toHaveBeenCalled();
    expect(createGR).not.toHaveBeenCalled();
    expect(stateOf('doc-2').status).toBe('NEEDS_REVIEW');
    expect(stateOf('doc-2').reuseBlock).toMatchObject({ otherDocumentId: 'doc-1', match: 'SAME_FILE', otherReceived: true });
  });

  it('same supplier invoice in a different file (doc# case/space differs) is blocked', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    grStatus.set('gr-1', { status: 'COMPLETED', receiptNumber: 'GR-2026-0001' });
    const copy = makeState({ contentHash: 'hash-photo' });
    (copy.extraction as { header: Record<string, unknown> }).header.externalDocumentNumber = ' inv-7731 ';
    put('doc-2', copy);

    await expect(makeService().prepareDraftPurchaseOrder('doc-2', actor as never)).rejects.toThrow(
      /This supplier invoice was already used/,
    );
    expect(createPO).not.toHaveBeenCalled();
    expect(stateOf('doc-2').reuseBlock).toMatchObject({ match: 'SAME_INVOICE' });
  });

  it('same invoice number from a different supplier (different supplier on the paper) is not blocked', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    const other = makeState({ contentHash: 'hash-other' });
    (other.matching as { supplier: { supplierId: string } }).supplier.supplierId = 'sup-2';
    (other.extraction as { header: Record<string, unknown> }).header.supplierName = 'Other Supplier Co';
    put('doc-2', other);
    const res = await makeService().get('doc-2');
    expect(res.state?.reuseBlock ?? null).toBeNull();
  });

  it('a copy of the same paper invoice matched to the wrong supplier is blocked as a probable duplicate', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    grStatus.set('gr-1', { status: 'COMPLETED', receiptNumber: 'GR-2026-0001' });
    const copy = makeState({ contentHash: 'hash-photo' });
    (copy.matching as { supplier: { supplierId: string } }).supplier.supplierId = 'sup-wrong';
    put('doc-2', copy);
    const svc = makeService();
    const res = await svc.get('doc-2');
    expect(res.state?.reuseBlock).toMatchObject({
      otherDocumentId: 'doc-1',
      match: 'PROBABLE_INVOICE',
      differences: ['matched supplier differs'],
    });
    expect(res.state?.businessDuplicateHints).toEqual([
      expect.objectContaining({ otherDocumentId: 'doc-1', kind: 'BUSINESS_DOCUMENT' }),
    ]);
    await expect(svc.prepareDraftPurchaseOrder('doc-2', actor as never)).rejects.toMatchObject({ statusCode: 409 });
    expect(createPO).not.toHaveBeenCalled();
  });

  it('a copy of an upload that is only on a draft PO is also blocked (one invoice → one PO)', async () => {
    put('doc-1', makeState({ linkedBusiness: { purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-2026-0001' } }));
    put('doc-2', makeState());
    await expect(makeService().prepareDraftPurchaseOrder('doc-2', actor as never)).rejects.toThrow(
      /already on purchase order PO-2026-0001/,
    );
  });

  it('a cancelled earlier upload does not block the new one, and the block clears when the original is cancelled', async () => {
    put('doc-1', makeState({ status: 'CANCELLED' }));
    put('doc-2', makeState());
    const svc = makeService();
    const res = await svc.get('doc-2');
    expect(res.state?.reuseBlock ?? null).toBeNull();
    expect(docIntelligenceWorkbench(res.state as never).actions.draftPo.allowed).toBe(true);

    put('doc-3', makeState({ linkedBusiness: { purchaseOrderId: 'po-9', purchaseOrderNumber: 'PO-9' } }));
    expect((await svc.get('doc-2')).state?.reuseBlock).toMatchObject({ otherDocumentId: 'doc-3' });
    put('doc-3', makeState({ status: 'CANCELLED' }));
    expect((await svc.get('doc-2')).state?.reuseBlock ?? null).toBeNull();
  });

  it('the upload that owns the PO/GR is never blocked by its own copies', async () => {
    put('doc-1', makeState({ linkedBusiness: { purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-1' } }));
    put('doc-2', makeState({ linkedBusiness: { purchaseOrderId: 'po-2', purchaseOrderNumber: 'PO-2' } }));
    const res = await makeService().get('doc-1');
    expect(res.state?.reuseBlock ?? null).toBeNull();
  });

  it('two copies drafting a PO at the same time produce exactly one PO', async () => {
    put('doc-1', makeState());
    put('doc-2', makeState());
    let n = 0;
    createPO.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      n += 1;
      return { po: { id: `po-${n}`, poNumber: `PO-${n}` }, items: [{ id: `poi-${n}` }] };
    });
    const svc = makeService();
    const results = await Promise.allSettled([
      svc.prepareDraftPurchaseOrder('doc-1', actor as never),
      svc.prepareDraftPurchaseOrder('doc-2', actor as never),
    ]);
    expect(createPO).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(rejected.reason?.message)).toMatch(/already on purchase order PO-1/);
  });

  it('list shows received status and reuse block from live rows (no stale status)', async () => {
    put('doc-1', makeState({ linkedBusiness: RECEIVED_LINK }));
    grStatus.set('gr-1', { status: 'COMPLETED', receiptNumber: 'GR-2026-0001' });
    put('doc-2', makeState());
    const svc = makeService();
    (svc as unknown as { repo: Record<string, unknown> }).repo.list = async () => ({
      documents: [...store.values()].map((d) => structuredClone(d)),
      total: store.size,
    });
    const page = await svc.list({ page: 1, limit: 20 });
    const byId = Object.fromEntries(page.items.map((i) => [i.document.id, i.state]));
    expect(byId['doc-1']?.status).toBe('COMMITTED');
    expect(byId['doc-2']?.reuseBlock).toMatchObject({ otherDocumentId: 'doc-1', otherReceived: true });
  });
});

describe('DocInt: a cancelled purchase order releases the upload', () => {
  const PO_LINK = {
    purchaseOrderId: 'po-1',
    purchaseOrderNumber: 'PO-2026-0001',
    preparedAt: '2026-12-18T00:00:00.000Z',
    preparedBy: actor.userId,
  };

  it('open releases the link once, returns the upload to review, and repeated opens write nothing', async () => {
    put('doc-1', makeState({ linkedBusiness: PO_LINK }));
    poStatus.set('po-1', { status: 'CANCELLED', orderNumber: 'PO-2026-0001' });
    const svc = makeService();

    const first = await svc.get('doc-1');
    expect(first.state?.linkedBusiness ?? null).toBeNull();
    expect(first.state?.status).toBe('NEEDS_REVIEW');
    expect(first.state?.statusHistory.at(-1)).toMatchObject({
      from: 'READY_FOR_ADAPTER',
      to: 'NEEDS_REVIEW',
      note: 'purchase-order-cancelled:PO-2026-0001',
    });
    const writes = writeCount();
    for (let i = 0; i < 3; i++) await svc.get('doc-1');
    expect(writeCount()).toBe(writes);
    expect(
      stateOf('doc-1').statusHistory.filter((h: { note?: string }) => h.note?.startsWith('purchase-order-cancelled')),
    ).toHaveLength(1);
  });

  it('a copy is no longer blocked by an upload whose purchase order was cancelled', async () => {
    put('doc-1', makeState({ linkedBusiness: PO_LINK }));
    poStatus.set('po-1', { status: 'CANCELLED', orderNumber: 'PO-2026-0001' });
    put('doc-2', makeState());
    const res = await makeService().get('doc-2');
    expect(res.state?.reuseBlock ?? null).toBeNull();
    expect(stateOf('doc-1').linkedBusiness ?? null).toBeNull();
  });

  it('a live (not cancelled) purchase order keeps the link and still blocks the copy', async () => {
    put('doc-1', makeState({ linkedBusiness: PO_LINK }));
    poStatus.set('po-1', { status: 'PENDING', orderNumber: 'PO-2026-0001' });
    put('doc-2', makeState());
    const res = await makeService().get('doc-2');
    expect(res.state?.reuseBlock).toMatchObject({ otherDocumentId: 'doc-1', purchaseOrderNumber: 'PO-2026-0001' });
    expect(stateOf('doc-1').linkedBusiness).toMatchObject({ purchaseOrderId: 'po-1' });
  });

  it('draft PO after the cancellation creates exactly one new PO; repeating it creates none', async () => {
    put('doc-1', makeState({ linkedBusiness: PO_LINK }));
    poStatus.set('po-1', { status: 'CANCELLED', orderNumber: 'PO-2026-0001' });
    createPO.mockImplementation(async () => ({
      po: { id: 'po-2', poNumber: 'PO-2026-0002' },
      items: [{ id: 'poi-1' }],
    }));
    const svc = makeService();

    const res = await svc.prepareDraftPurchaseOrder('doc-1', actor as never);
    expect(res.alreadyPrepared).toBe(false);
    expect(stateOf('doc-1').linkedBusiness).toMatchObject({ purchaseOrderId: 'po-2', purchaseOrderNumber: 'PO-2026-0002' });

    poStatus.set('po-2', { status: 'DRAFT', orderNumber: 'PO-2026-0002' });
    const again = await svc.prepareDraftPurchaseOrder('doc-1', actor as never);
    expect(again.alreadyPrepared).toBe(true);
    expect(createPO).toHaveBeenCalledTimes(1);
  });
});

describe('DocInt: every extracted row must be matched or skipped before a draft PO', () => {
  it('a stored READY upload with an extracted row that has no matching row is refused', async () => {
    const st = makeState();
    const ext = st.extraction as { lines: Array<Record<string, unknown>> };
    ext.lines.push({ sourceLineNumber: 2, description: 'Recovered row', quantity: 1, unitPrice: 10 });
    put('doc-1', st);
    await expect(makeService().prepareDraftPurchaseOrder('doc-1', actor as never)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(createPO).not.toHaveBeenCalled();
  });
});

describe('DocInt: heals on open never overwrite a concurrent change (no lost update)', () => {
  it('a reuse heal that read the upload before a PO was linked does not erase the link', async () => {
    put('doc-1', makeState({ status: 'CANCELLED' }));
    put('doc-2', makeState());
    const svc = makeService();
    const repo = (svc as unknown as { repo: Record<string, (...a: never[]) => Promise<unknown>> }).repo;
    const original = repo.findSameDocumentNumber;
    let linked = false;
    repo.findSameDocumentNumber = (async (...args: never[]) => {
      if (!linked) {
        // A locked writer links doc-2 to a PO while the open is between its read and its write.
        linked = true;
        put('doc-2', { ...stateOf('doc-2'), linkedBusiness: { purchaseOrderId: 'po-7', purchaseOrderNumber: 'PO-7' } });
      }
      return original(...args);
    }) as never;

    await svc.get('doc-2');
    expect(linked).toBe(true);
    expect(stateOf('doc-2').linkedBusiness).toMatchObject({ purchaseOrderId: 'po-7' });
    expect(stateOf('doc-2').duplicateMatches).toEqual([
      expect.objectContaining({ otherDocumentId: 'doc-1', kind: 'EXACT_FILE' }),
    ]);
  });
});