/**
 * Proves draft-GR adapter uses createGR only (never finalizeGR) and is idempotent.
 */
import { jest } from '@jest/globals';

const createGR = jest.fn(async () => ({
  gr: { id: 'gr-1', grNumber: 'GR-2026-0001', status: 'DRAFT' },
  items: [{ id: 'gri-1', productId: 'prod-1' }],
}));
const submitPO = jest.fn(async () => ({ id: 'po-1', status: 'PENDING', poNumber: 'PO-1' }));
const getPOById = jest.fn();
const findDraftGRByPurchaseOrderId = jest.fn(async () => null);
const updateDocumentMetadata = jest.fn(async () => undefined);
const findById = jest.fn();
const logAction = jest.fn(async () => undefined);

jest.unstable_mockModule('../purchase-orders/purchaseOrderService.js', () => ({
  purchaseOrderService: { createPO: jest.fn(), submitPO },
}));
jest.unstable_mockModule('../purchase-orders/purchaseOrderRepository.js', () => ({
  purchaseOrderRepository: { getPOById },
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
  getBusinessDate: () => '2026-12-13',
  getBusinessYear: () => 2026,
  getBusinessMonth: () => 12,
  getBusinessDay: () => 13,
}));

const { DocumentIntelligenceService } = await import('./documentIntelligenceService.js');
const { createInitialDocIntelligenceState } = await import(
  '../../../../shared/domain/documentIntelligenceSsot.js'
);

function makeDoc(overrides: Record<string, unknown> = {}) {
  const state = {
    ...createInitialDocIntelligenceState({
      contentHash: 'h',
      detectedMimeType: 'text/csv',
      originalFilename: 'dn.csv',
    }),
    status: 'READY_FOR_ADAPTER',
    classification: 'DELIVERY_NOTE',
    extraction: {
      providerId: 't',
      extractedAt: new Date().toISOString(),
      warnings: [],
      header: { externalDocumentNumber: 'DN-1' },
      lines: [{ sourceLineNumber: 1, quantity: 2, unitPrice: 10 }],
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
    linkedBusiness: {
      purchaseOrderId: 'po-1',
      purchaseOrderNumber: 'PO-1',
      preparedAt: '2026-12-13T00:00:00.000Z',
      preparedBy: '11111111-1111-1111-1111-111111111111',
    },
    ...overrides,
  };
  return {
    id: 'doc-1',
    originalName: 'dn.csv',
    mimeType: 'text/csv',
    metadata: { docIntelligence: state },
  };
}

describe('DocInt draft GR adapter', () => {
  const actor = {
    userId: '11111111-1111-1111-1111-111111111111',
    audit: { userId: '11111111-1111-1111-1111-111111111111' },
  };

  beforeEach(() => {
    createGR.mockClear();
    submitPO.mockClear();
    getPOById.mockReset();
    findDraftGRByPurchaseOrderId.mockReset();
    findDraftGRByPurchaseOrderId.mockResolvedValue(null as never);
    updateDocumentMetadata.mockClear();
    findById.mockReset();
    logAction.mockClear();
  });

  it('submits DRAFT PO then createGR once; never finalize', async () => {
    const doc = makeDoc();
    getPOById
      .mockResolvedValueOnce({
        po: { id: 'po-1', status: 'DRAFT', poNumber: 'PO-1' },
        items: [
          {
            id: 'poi-1',
            productId: 'prod-1',
            productName: 'Widget',
            quantity: 5,
            unitCost: 10,
            uomId: null,
          },
        ],
      } as never)
      .mockResolvedValueOnce({
        po: { id: 'po-1', status: 'PENDING', poNumber: 'PO-1' },
        items: [
          {
            id: 'poi-1',
            productId: 'prod-1',
            productName: 'Widget',
            quantity: 5,
            unitCost: 10,
            uomId: null,
          },
        ],
      } as never);

    findById.mockResolvedValueOnce(doc as never).mockImplementation(async () => {
      const latestMeta = updateDocumentMetadata.mock.calls.at(-1)?.[1] as
        | { docIntelligence?: unknown }
        | undefined;
      return { ...doc, metadata: latestMeta ?? doc.metadata } as never;
    });

    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: { findById: typeof findById } }).repo = { findById };

    const result = await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect(submitPO).toHaveBeenCalledWith(expect.anything(), 'po-1', actor.userId);
    expect(createGR).toHaveBeenCalledTimes(1);
    expect(createGR.mock.calls[0]?.[1]).toMatchObject({
      purchaseOrderId: 'po-1',
      items: [expect.objectContaining({ productId: 'prod-1', receivedQuantity: 2 })],
    });
    expect(result.alreadyPrepared).toBe(false);
    expect(result.poSubmitted).toBe(true);
    const persisted = updateDocumentMetadata.mock.calls.at(-1)?.[1] as {
      docIntelligence: { linkedBusiness: { goodsReceiptId: string } };
    };
    expect(persisted.docIntelligence.linkedBusiness.goodsReceiptId).toBe('gr-1');
  });

  it('reuses existing draft GR without createGR', async () => {
    const doc = makeDoc();
    getPOById.mockResolvedValue({
      po: { id: 'po-1', status: 'PENDING', poNumber: 'PO-1' },
      items: [{ id: 'poi-1', productId: 'prod-1', productName: 'W', quantity: 1, unitCost: 1 }],
    } as never);
    findDraftGRByPurchaseOrderId.mockResolvedValue({
      id: 'gr-existing',
      grNumber: 'GR-EXIST',
      status: 'DRAFT',
    } as never);
    findById.mockResolvedValue(doc as never);

    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: { findById: typeof findById } }).repo = { findById };

    const result = await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect(createGR).not.toHaveBeenCalled();
    expect(submitPO).not.toHaveBeenCalled();
    expect(result.alreadyPrepared).toBe(true);
  });

  it('rejects when no linked PO', async () => {
    const doc = makeDoc({ linkedBusiness: null });
    findById.mockResolvedValue(doc as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: { findById: typeof findById } }).repo = { findById };
    await expect(svc.prepareDraftGoodsReceipt('doc-1', actor as never)).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});
