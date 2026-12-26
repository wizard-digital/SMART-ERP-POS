/**
 * Proves draft-PO adapter calls createPO only and is idempotent on linkedBusiness.
 */
import { jest } from '@jest/globals';

const createPO = jest.fn(async () => ({
  po: { id: 'po-1', poNumber: 'PO-2026-0001', status: 'DRAFT' },
  items: [{ id: 'item-1', productId: 'prod-1', quantity: 2 }],
}));
const findOpenPoByNoteContains = jest.fn(async () => null);
const getPOById = jest.fn(async () => null);

const updateDocumentMetadata = jest.fn(async () => undefined);
const findById = jest.fn();
// No other uploads of this file/invoice; linked GR not finalized.
const noOtherUploads = {
  findByContentHash: async () => [],
  findSameDocumentNumber: async () => [],
  findRetentionPolicyOverride: async () => null,
  findBusinessDependencies: async () => [],
  findGoodsReceiptStatus: async () => null,
  findPurchaseOrderStatus: async () => null,
  // Heal writes land in the same simulated storage as plain writes.
  updateMetadataIfUnchanged: async (id: string, _expected: unknown, metadata: unknown) => {
    await (updateDocumentMetadata as (id: string, meta: unknown) => Promise<unknown>)(id, metadata);
    return true;
  },
};
const byId = jest.fn(async () => ({ id: 'prod-1', name: 'Widget' }));
const logAction = jest.fn(async () => undefined);

jest.unstable_mockModule('../purchase-orders/purchaseOrderService.js', () => ({
  purchaseOrderService: { createPO },
}));
jest.unstable_mockModule('../documents/documentService.js', () => ({
  DocumentService: class {
    updateDocumentMetadata = updateDocumentMetadata;
  },
}));
jest.unstable_mockModule('./docIntCatalogueLookup.js', () => ({
  docIntCatalogueLookup: { byId },
}));
jest.unstable_mockModule('../audit/auditService.js', () => ({
  logAction,
}));
jest.unstable_mockModule('../../utils/dateRange.js', () => ({
  BUSINESS_TIMEZONE: 'Africa/Kampala',
  getBusinessDate: () => '2026-12-13',
  getBusinessYear: () => 2026,
  getBusinessMonth: () => 12,
  getBusinessDay: () => 13,
}));
jest.unstable_mockModule('../goods-receipts/goodsReceiptService.js', () => ({
  goodsReceiptService: { createGR: jest.fn() },
}));
jest.unstable_mockModule('../goods-receipts/goodsReceiptRepository.js', () => ({
  goodsReceiptRepository: { findDraftGRByPurchaseOrderId: jest.fn() },
}));
jest.unstable_mockModule('../purchase-orders/purchaseOrderRepository.js', () => ({
  purchaseOrderRepository: { getPOById, findOpenPoByNoteContains },
}));

const { DocumentIntelligenceService, readDocIntelligenceState } = await import(
  './documentIntelligenceService.js'
);
const { createInitialDocIntelligenceState } = await import(
  '../../../../shared/domain/documentIntelligenceSsot.js'
);

function makeDoc(stateOverrides: Record<string, unknown> = {}) {
  const state = {
    ...createInitialDocIntelligenceState({
      contentHash: 'h',
      detectedMimeType: 'text/csv',
      originalFilename: 'q.csv',
    }),
    status: 'READY_FOR_ADAPTER',
    classification: 'SUPPLIER_QUOTATION',
    extraction: {
      providerId: 'tabular-structured',
      extractedAt: new Date().toISOString(),
      warnings: [],
      header: { externalDocumentNumber: 'Q-1', dueDate: null },
      lines: [
        {
          sourceLineNumber: 1,
          description: 'Widget',
          quantity: 2,
          unitPrice: 10,
        },
      ],
    },
    matching: {
      matchedAt: new Date().toISOString(),
      supplier: {
        status: 'MATCHED_MANUAL',
        supplierId: 'sup-1',
        matchedOn: 'MANUAL',
        reason: null,
        candidates: [],
      },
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
    ...stateOverrides,
  };
  return {
    id: 'doc-1',
    originalName: 'q.csv',
    mimeType: 'text/csv',
    metadata: { docIntelligence: state },
  };
}

describe('DocInt draft PO adapter', () => {
  const actor = {
    userId: '11111111-1111-1111-1111-111111111111',
    audit: { userId: '11111111-1111-1111-1111-111111111111' },
  };

  beforeEach(() => {
    createPO.mockClear();
    updateDocumentMetadata.mockClear();
    findById.mockReset();
    byId.mockClear();
    logAction.mockClear();
    findOpenPoByNoteContains.mockReset();
    findOpenPoByNoteContains.mockResolvedValue(null as never);
    getPOById.mockReset();
    getPOById.mockResolvedValue(null as never);
  });

  it('prepareDraftPurchaseOrder calls createPO once and stores linkedBusiness', async () => {
    const doc = makeDoc();
    findById.mockResolvedValue(doc as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    // First get after persist uses findById again
    findById
      .mockResolvedValueOnce(doc as never)
      .mockImplementation(async () => {
        const latestMeta = updateDocumentMetadata.mock.calls.at(-1)?.[1] as
          | { docIntelligence?: { linkedBusiness?: { purchaseOrderId?: string } } }
          | undefined;
        return {
          ...doc,
          metadata: latestMeta ?? doc.metadata,
        } as never;
      });

    const result = await svc.prepareDraftPurchaseOrder('doc-1', actor as never);
    expect(createPO).toHaveBeenCalledTimes(1);
    expect(createPO.mock.calls[0]?.[1]).toMatchObject({
      supplierId: 'sup-1',
      createdBy: actor.userId,
      items: [{ productId: 'prod-1', quantity: 2, unitCost: 10 }],
    });
    expect(result.alreadyPrepared).toBe(false);
    expect(result.purchaseOrder?.po.poNumber).toBe('PO-2026-0001');
    const persisted = updateDocumentMetadata.mock.calls.at(-1)?.[1] as {
      docIntelligence: { linkedBusiness: { purchaseOrderId: string }; status: string };
    };
    expect(persisted.docIntelligence.linkedBusiness.purchaseOrderId).toBe('po-1');
    expect(persisted.docIntelligence.status).toBe('READY_FOR_ADAPTER');
  });

  it('concurrent prepareDraftPurchaseOrder calls createPO only once', async () => {
    const doc = makeDoc();
    let stored = doc;
    findById.mockImplementation(async () => stored as never);
    updateDocumentMetadata.mockImplementation(async (_id: string, meta: unknown) => {
      stored = { ...stored, metadata: meta as typeof stored.metadata };
    });
    createPO.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return {
        po: { id: 'po-1', poNumber: 'PO-2026-0001', status: 'DRAFT' },
        items: [{ id: 'item-1', productId: 'prod-1', quantity: 2 }],
      };
    });

    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    const [a, b] = await Promise.all([
      svc.prepareDraftPurchaseOrder('doc-1', actor as never),
      svc.prepareDraftPurchaseOrder('doc-1', actor as never),
    ]);
    expect(createPO).toHaveBeenCalledTimes(1);
    expect([a.alreadyPrepared, b.alreadyPrepared].sort()).toEqual([false, true]);
  });

  it('prepareDraftPurchaseOrder reuses an existing PO tagged with this staging document', async () => {
    const doc = makeDoc();
    findById.mockImplementation(async () => doc as never);
    findOpenPoByNoteContains.mockResolvedValue({
      id: 'po-existing',
      poNumber: 'PO-2026-0004',
      status: 'PENDING',
    } as never);
    getPOById.mockResolvedValue({
      po: { id: 'po-existing', poNumber: 'PO-2026-0004', status: 'PENDING' },
      items: [{ id: 'item-x', productId: 'prod-1', quantity: 2 }],
    } as never);

    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    const result = await svc.prepareDraftPurchaseOrder('doc-1', actor as never);
    expect(createPO).not.toHaveBeenCalled();
    expect(result.alreadyPrepared).toBe(true);
    expect(result.purchaseOrder?.po.poNumber).toBe('PO-2026-0004');
  });

  it('prepareDraftPurchaseOrder is idempotent when linkedBusiness already set', async () => {
    const doc = makeDoc({
      linkedBusiness: {
        purchaseOrderId: 'po-existing',
        purchaseOrderNumber: 'PO-EXIST',
        preparedAt: '2026-12-01T00:00:00.000Z',
        preparedBy: actor.userId,
      },
    });
    findById.mockResolvedValue(doc as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    const result = await svc.prepareDraftPurchaseOrder('doc-1', actor as never);
    expect(createPO).not.toHaveBeenCalled();
    expect(result.alreadyPrepared).toBe(true);
  });

  it('markReadyForAdapter rejects incomplete matching', async () => {
    const doc = makeDoc({
      status: 'NEEDS_REVIEW',
      matching: {
        matchedAt: new Date().toISOString(),
        supplier: {
          status: 'UNRESOLVED',
          supplierId: null,
          matchedOn: null,
          reason: 'missing',
          candidates: [],
        },
        lines: [],
      },
    });
    findById.mockResolvedValue(doc as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    await expect(svc.markReadyForAdapter('doc-1', actor as never)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('readDocIntelligenceState round-trips staging metadata', () => {
    const doc = makeDoc();
    const state = readDocIntelligenceState(doc as never);
    expect(state?.status).toBe('READY_FOR_ADAPTER');
    expect(state?.matching?.supplier?.supplierId).toBe('sup-1');
  });
});
