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
  BUSINESS_TIMEZONE: 'Africa/Kampala',
  getBusinessDate: () => '2026-12-13',
  getBusinessYear: () => 2026,
  getBusinessMonth: () => 12,
  getBusinessDay: () => 13,
}));
jest.unstable_mockModule('./docIntCatalogueLookup.js', () => ({
  docIntCatalogueLookup: {
    byId: async () => ({
      productId: 'prod-1',
      sku: 'W-1',
      barcode: null,
      name: 'Widget',
      baseUomName: 'EA',
      isActive: true,
      trackExpiry: true,
    }),
  },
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
      lines: [
        {
          sourceLineNumber: 1,
          quantity: 2,
          unitPrice: 19000,
          proposedLots: [
            {
              batchNumber: 'AMX-44',
              manufacturingDate: null,
              expiryDate: '2027-08-31',
              expiryPrecision: 'DAY',
              originalExpiryText: '2027-08-31',
              originalMfgText: null,
              quantity: 2,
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
            unitCost: 999999,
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
            unitCost: 999999,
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
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    const result = await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect(submitPO).toHaveBeenCalledWith(expect.anything(), 'po-1', actor.userId);
    expect(createGR).toHaveBeenCalledTimes(1);
    expect(createGR.mock.calls[0]?.[1]).toMatchObject({
      purchaseOrderId: 'po-1',
      items: [
        expect.objectContaining({
          productId: 'prod-1',
          receivedQuantity: 2,
          // Document unit price — never PO/product catalogue cost
          unitCost: 19000,
          batchNumber: 'AMX-44',
          expiryDate: '2027-08-31',
        }),
      ],
    });
    expect(result.alreadyPrepared).toBe(false);
    expect(result.poSubmitted).toBe(true);
    const persisted = updateDocumentMetadata.mock.calls.at(-1)?.[1] as {
      docIntelligence: { linkedBusiness: { goodsReceiptId: string } };
    };
    expect(persisted.docIntelligence.linkedBusiness.goodsReceiptId).toBe('gr-1');
  });

  it('two document lines of one product: each PO item gets only its own line (GR total = document total)', async () => {
    const lot = (batch: string, qty: number) => ({
      batchNumber: batch,
      manufacturingDate: null,
      expiryDate: '2027-08-31',
      expiryPrecision: 'DAY',
      originalExpiryText: '2027-08-31',
      originalMfgText: null,
      quantity: qty,
      uom: 'EA',
      sourcePage: 1,
      fieldConfidence: 0.9,
      reviewStatus: 'EXTRACTED',
      flags: [],
    });
    const base = makeDoc();
    const st = base.metadata.docIntelligence as Record<string, any>;
    st.extraction.lines = [
      { sourceLineNumber: 1, quantity: 10, unitPrice: 100, proposedLots: [lot('A', 10)] },
      { sourceLineNumber: 2, quantity: 5, unitPrice: 100, proposedLots: [lot('B', 5)] },
    ];
    st.matching.lines = [1, 2].map((n) => ({
      sourceLineNumber: n,
      status: 'MATCHED_MANUAL',
      localProductId: 'prod-1',
      matchedOn: 'MANUAL',
      reason: null,
      uomCompatible: true,
      candidates: [],
    }));
    const poItems = [
      { id: 'poi-1', productId: 'prod-1', productName: 'Widget', quantity: 10, unitCost: 100, uomId: null },
      { id: 'poi-2', productId: 'prod-1', productName: 'Widget', quantity: 5, unitCost: 100, uomId: null },
    ];
    getPOById.mockResolvedValue({ po: { id: 'po-1', status: 'PENDING', poNumber: 'PO-1' }, items: poItems } as never);
    findById.mockResolvedValue(base as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    const items = (createGR.mock.calls[0]?.[1] as { items: Array<Record<string, unknown>> }).items;
    expect(items.map((i) => [i.poItemId, i.receivedQuantity, i.batchNumber])).toEqual([
      ['poi-1', 10, 'A'],
      ['poi-2', 5, 'B'],
    ]);
    expect(items.reduce((s, i) => s + Number(i.receivedQuantity), 0)).toBe(15);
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
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };

    const result = await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect(createGR).not.toHaveBeenCalled();
    expect(submitPO).not.toHaveBeenCalled();
    expect(result.alreadyPrepared).toBe(true);
  });

  it('rejects when no linked PO', async () => {
    const doc = makeDoc({ linkedBusiness: null });
    findById.mockResolvedValue(doc as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await expect(svc.prepareDraftGoodsReceipt('doc-1', actor as never)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('supplier tax invoice seeds document qty+cost; does not invent expiry when document has none', async () => {
    // Catalogue mock returns trackExpiry:true — BR-INV-011 blocks when document+OCR still have no expiry.
    const doc = makeDoc({
      classification: 'SUPPLIER_TAX_INVOICE',
      extraction: {
        providerId: 't',
        extractedAt: new Date().toISOString(),
        warnings: [],
        header: { externalDocumentNumber: 'PP/SAL/014/26', total: 354000 },
        lines: [
          {
            sourceLineNumber: 1,
            description: 'Ruby Flow A3',
            quantity: 2,
            unitPrice: 35000,
            lineTotal: 70000,
            proposedLots: [
              {
                batchNumber: 'Rfa2459',
                manufacturingDate: null,
                expiryDate: null,
                expiryPrecision: 'UNKNOWN',
                originalExpiryText: null,
                originalMfgText: null,
                quantity: 2,
                uom: 'Pc',
                sourcePage: 1,
                fieldConfidence: 0.55,
                reviewStatus: 'EXTRACTED',
                flags: [],
              },
            ],
          },
        ],
      },
    });
    getPOById.mockResolvedValue({
      po: { id: 'po-1', status: 'PENDING', poNumber: 'PO-1' },
      items: [
        {
          id: 'poi-1',
          productId: 'prod-1',
          productName: 'Ruby Flow A3',
          quantity: 2,
          unitCost: 1,
          uomId: null,
        },
      ],
    } as never);
    findById.mockResolvedValue(doc as never);

    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await expect(svc.prepareDraftGoodsReceipt('doc-1', actor as never)).rejects.toMatchObject({
      statusCode: 409,
      code: 'BR-INV-011',
    });
    expect(createGR).not.toHaveBeenCalled();
  });

  it('supplier tax invoice with DAY expiry seeds qty+cost+expiry (BR-INV-011 satisfied)', async () => {
    const doc = makeDoc({
      classification: 'SUPPLIER_TAX_INVOICE',
      extraction: {
        providerId: 't',
        extractedAt: new Date().toISOString(),
        warnings: [],
        header: { externalDocumentNumber: 'PP/SAL/014/26', total: 70000 },
        lines: [
          {
            sourceLineNumber: 1,
            description: 'Ruby Flow A3',
            quantity: 2,
            unitPrice: 35000,
            lineTotal: 70000,
            proposedLots: [
              {
                batchNumber: 'LOT-1',
                manufacturingDate: null,
                expiryDate: '2027-08-31',
                expiryPrecision: 'DAY',
                originalExpiryText: '2027-08-31',
                originalMfgText: null,
                quantity: 2,
                uom: 'Pc',
                sourcePage: 1,
                fieldConfidence: 0.9,
                reviewStatus: 'EXTRACTED',
                flags: [],
              },
            ],
          },
        ],
      },
    });
    getPOById.mockResolvedValue({
      po: { id: 'po-1', status: 'PENDING', poNumber: 'PO-1' },
      items: [
        {
          id: 'poi-1',
          productId: 'prod-1',
          productName: 'Ruby Flow A3',
          quantity: 2,
          unitCost: 1,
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
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect(createGR.mock.calls[0]?.[1]).toMatchObject({
      items: [
        expect.objectContaining({
          receivedQuantity: 2,
          unitCost: 35000,
          batchNumber: 'LOT-1',
          expiryDate: '2027-08-31',
        }),
      ],
    });
  });

  const oracureLot = (over: Record<string, unknown> = {}) => ({
    batchNumber: null,
    manufacturingDate: null,
    expiryDate: '2027-07-02',
    expiryPrecision: 'DAY',
    originalExpiryText: '2027-07-02',
    originalMfgText: null,
    quantity: 3,
    uom: 'PCS',
    sourcePage: 1,
    fieldConfidence: 0.8,
    reviewStatus: 'EXTRACTED',
    flags: [],
    ...over,
  });
  const oracureDoc = (lots: unknown[]) =>
    makeDoc({
      classification: 'SUPPLIER_TAX_INVOICE',
      extraction: {
        providerId: 't',
        extractedAt: new Date().toISOString(),
        warnings: [],
        header: { externalDocumentNumber: 'INV-ORACURE' },
        lines: [
          {
            sourceLineNumber: 1,
            description: 'Oracure Gel 15gm',
            supplierProductCode: '241786',
            quantity: 3,
            unitPrice: 5000,
            proposedLots: lots,
          },
        ],
      },
    });
  const oracurePo = {
    po: { id: 'po-1', status: 'PENDING', poNumber: 'PO-1' },
    items: [
      { id: 'poi-1', productId: 'prod-1', productName: 'Oracure Gel 15gm', quantity: 3, unitCost: 1, uomId: null },
    ],
  };
  const latestDoc = (doc: ReturnType<typeof makeDoc>) =>
    findById.mockResolvedValueOnce(doc as never).mockImplementation(async () => {
      const latestMeta = updateDocumentMetadata.mock.calls.at(-1)?.[1] as
        | { docIntelligence?: unknown }
        | undefined;
      return { ...doc, metadata: latestMeta ?? doc.metadata } as never;
    });

  it('stored doc with repeated lot rows (production repeat) heals and seeds ONE GR item of qty 3', async () => {
    const doc = oracureDoc([oracureLot(), oracureLot(), oracureLot(), oracureLot()]);
    getPOById.mockResolvedValue(oracurePo as never);
    latestDoc(doc);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await svc.prepareDraftGoodsReceipt('doc-1', actor as never);

    const items = (createGR.mock.calls[0]?.[1] as { items: Array<{ receivedQuantity: number }> }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ receivedQuantity: 3, expiryDate: '2027-07-02', batchNumber: '241786' });
    // Healed lots were persisted (stale duplicates do not survive in storage).
    const firstWrite = updateDocumentMetadata.mock.calls[0]?.[1] as {
      docIntelligence: { extraction: { lines: Array<{ proposedLots: unknown[] }> } };
    };
    expect(firstWrite.docIntelligence.extraction.lines[0].proposedLots).toHaveLength(1);
  });

  it('refuses draft GR (409 DOCINT_LOT_QTY_UNCONFIRMED) when several batches do not add up to the line', async () => {
    const doc = oracureDoc([
      oracureLot({ batchNumber: 'A', quantity: 3 }),
      oracureLot({ batchNumber: 'B', quantity: 3 }),
    ]);
    getPOById.mockResolvedValue(oracurePo as never);
    latestDoc(doc);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await expect(svc.prepareDraftGoodsReceipt('doc-1', actor as never)).rejects.toMatchObject({
      statusCode: 409,
      code: 'DOCINT_LOT_QTY_UNCONFIRMED',
    });
    expect(createGR).not.toHaveBeenCalled();
  });

  it('balanced batches seed one GR item per batch with their own quantities (sum = line)', async () => {
    const doc = oracureDoc([
      oracureLot({ batchNumber: 'A', quantity: 1 }),
      oracureLot({ batchNumber: 'B', quantity: 2, expiryDate: '2028-01-31', originalExpiryText: '2028-01-31' }),
    ]);
    getPOById.mockResolvedValue(oracurePo as never);
    latestDoc(doc);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    const items = (createGR.mock.calls[0]?.[1] as {
      items: Array<{ receivedQuantity: number; batchNumber: string }>;
    }).items;
    expect(items.map((i) => [i.batchNumber, i.receivedQuantity])).toEqual([
      ['A', 1],
      ['B', 2],
    ]);
  });

  it('an ambiguous expiry typed and saved by the operator reaches the draft GR; saving it again writes nothing', async () => {
    const ambiguous = oracureLot({
      batchNumber: '241786',
      expiryDate: null,
      originalExpiryText: '01/12/2029',
      reviewStatus: 'NEEDS_CONFIRMATION',
      flags: ['AMBIGUOUS_DATE'],
    });
    getPOById.mockResolvedValue(oracurePo as never);
    latestDoc(oracureDoc([ambiguous]));
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    // The review screen sends the old lot back with only the date fields changed.
    const typed = { ...ambiguous, expiryDate: '2029-12-01', originalExpiryText: '2029-12-01', expiryPrecision: 'DAY' };
    await svc.correct('doc-1', 'lines.0.proposedLots', [typed], actor as never, 'lot-review');
    const saved = (updateDocumentMetadata.mock.calls.at(-1)?.[1] as {
      docIntelligence: { extraction: { lines: Array<{ proposedLots: Array<{ flags: string[]; reviewStatus: string; expiryDate: string }> }> } };
    }).docIntelligence.extraction.lines[0].proposedLots;
    expect(saved).toEqual([expect.objectContaining({ expiryDate: '2029-12-01', reviewStatus: 'CONFIRMED', flags: [] })]);

    const writes = updateDocumentMetadata.mock.calls.length;
    await svc.correct('doc-1', 'lines.0.proposedLots', [typed], actor as never, 'lot-review');
    expect(updateDocumentMetadata.mock.calls.length).toBe(writes);

    await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect((createGR.mock.calls[0]?.[1] as { items: unknown[] }).items).toEqual([
      expect.objectContaining({ receivedQuantity: 3, batchNumber: '241786', expiryDate: '2029-12-01' }),
    ]);
  });

  it('a lot stored by the old save (typed ISO date still flagged ambiguous) seeds its expiry on the draft GR', async () => {
    getPOById.mockResolvedValue(oracurePo as never);
    latestDoc(
      oracureDoc([
        oracureLot({
          batchNumber: '241786',
          expiryDate: '2029-12-01',
          originalExpiryText: '2029-12-01',
          expiryPrecision: 'DAY',
          reviewStatus: 'NEEDS_CONFIRMATION',
          flags: ['AMBIGUOUS_DATE'],
        }),
      ]),
    );
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await svc.prepareDraftGoodsReceipt('doc-1', actor as never);
    expect((createGR.mock.calls[0]?.[1] as { items: unknown[] }).items).toEqual([
      expect.objectContaining({ receivedQuantity: 3, batchNumber: '241786', expiryDate: '2029-12-01' }),
    ]);
  });

  it('lot correction equal to stored lots writes nothing (no correction pile-up from auto-save)', async () => {
    const doc = oracureDoc([oracureLot()]);
    findById.mockResolvedValue(doc as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    await svc.correct('doc-1', 'lines.0.proposedLots', [oracureLot(), oracureLot()], actor as never, 'lot-review');
    const writes = updateDocumentMetadata.mock.calls.map(
      (c) => (c[1] as { docIntelligence: { corrections: unknown[] } }).docIntelligence.corrections.length,
    );
    expect(writes.every((n) => n === 0)).toBe(true);
  });
});
