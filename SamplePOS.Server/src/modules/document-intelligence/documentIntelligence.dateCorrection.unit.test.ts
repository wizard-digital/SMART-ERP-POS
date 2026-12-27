/**
 * Operator corrections of batch, expiry and document dates.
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

const { docIntFieldReviews } = await import('../../../../shared/domain/documentIntelligenceFieldReview.js');
const { docIntRestoreLotCorrections } = await import('../../../../shared/domain/documentIntelligenceLotCorrection.js');
const { interpretLotDate } = await import('../../../../shared/domain/documentIntelligenceLotSsot.js');

describe('DocInt date and batch corrections', () => {
  const actor = {
    userId: '11111111-1111-1111-1111-111111111111',
    audit: { userId: '11111111-1111-1111-1111-111111111111' },
  } as never;

  const lot = (over: Record<string, unknown> = {}) => ({
    batchNumber: 'B1',
    manufacturingDate: null,
    expiryDate: '2029-12-01',
    expiryPrecision: 'DAY',
    originalExpiryText: '01/12/2029',
    originalMfgText: null,
    quantity: 3,
    uom: 'PCS',
    sourcePage: 1,
    fieldConfidence: 0.8,
    reviewStatus: 'EXTRACTED',
    flags: ['DATE_ORDER_INFERRED'],
    ...over,
  });

  function setup(lots: unknown[] = [lot()], extra: Record<string, unknown> = {}) {
    const doc = makeDoc({
      status: 'NEEDS_REVIEW',
      linkedBusiness: null,
      classification: 'SUPPLIER_TAX_INVOICE',
      extraction: {
        providerId: 't',
        extractedAt: '2026-12-13T00:00:00Z',
        warnings: [],
        lotEnrichment: { revision: 1, status: 'SKIPPED_NOT_PDF', at: '2026-12-13T00:00:00Z', ocrPageCount: 0 },
        header: {
          externalDocumentNumber: 'INV-1',
          documentDate: null,
          originalDocumentDateText: '03/04/2026',
          documentDateAmbiguous: true,
          dueDate: '2026-05-01',
          originalDueDateText: '01/05/2026',
        },
        lines: [
          {
            sourceLineNumber: 1,
            description: 'Medicine',
            supplierProductCode: '31012029',
            quantity: 3,
            unitPrice: 10,
            lineTotal: 30,
            proposedLots: lots,
            raw: {
              photoTable: {
                status: 'confirmed',
                reasons: [],
                batch: { basis: 'conflict', originalText: 'B1' },
                expiry: { basis: 'ambiguous', originalText: '01/12/2029' },
              },
            },
          },
        ],
      },
      ...extra,
    });
    let stored: any = structuredClone(doc);
    findById.mockReset();
    updateDocumentMetadata.mockReset();
    findById.mockImplementation(async () => structuredClone(stored));
    updateDocumentMetadata.mockImplementation((async (_id: unknown, metadata: unknown) => {
      stored = { ...stored, metadata: structuredClone(metadata) };
    }) as never);
    const svc = new DocumentIntelligenceService({} as never);
    (svc as unknown as { repo: unknown }).repo = { findById, ...noOtherUploads };
    const state = () => stored.metadata.docIntelligence;
    const line = () => state().extraction.lines[0];
    const field = (key: string) => docIntFieldReviews(line()).find((f) => f.key === key)!;
    const correct = async (key: string, value: string) => {
      const [fieldName, idx] = key.split(':');
      return svc.correct(
        'doc-1',
        'lineNo.1.lotFieldCorrection',
        { field: fieldName, lotIndex: idx ? Number(idx) : 0, value, expected: field(key).snapshot },
        actor,
        'field-correction',
      );
    };
    return { svc, state, line, field, correct, writes: () => updateDocumentMetadata.mock.calls.length };
  }

  it('saves a corrected expiry, resolves only that field and preserves the original reading', async () => {
    const t = setup();
    expect(t.field('expiry')).toMatchObject({ basis: 'ambiguous', unresolved: true });
    await t.correct('expiry', '2029-01-12');
    expect(t.line().proposedLots[0]).toMatchObject({
      batchNumber: 'B1',
      expiryDate: '2029-01-12',
      originalExpiryText: '01/12/2029',
      quantity: 3,
    });
    expect(t.field('expiry')).toMatchObject({ value: '2029-01-12', basis: 'entered', unresolved: false, verified: true, message: null });
    expect(t.field('batch')).toMatchObject({ basis: 'conflict', unresolved: true });
    expect(t.line().raw.photoTable.expiry).toEqual({ basis: 'ambiguous', originalText: '01/12/2029' });

    const writes = t.writes();
    await t.correct('expiry', '2029-01-12');
    await t.svc.get('doc-1');
    await t.svc.get('doc-1');
    expect(t.writes()).toBe(writes);
    expect(t.line().proposedLots).toHaveLength(1);
  });

  it('accepts the displayed date as an explicit resolution of the same ambiguous value', async () => {
    const t = setup();
    await t.correct('expiry', '2029-12-01');
    expect(t.field('expiry')).toMatchObject({ value: '2029-12-01', basis: 'entered', unresolved: false });
  });

  it('changing only the batch keeps an expiry inferred from the document date order', async () => {
    const t = setup();
    await t.svc.correct('doc-1', 'lineNo.1.proposedLots', [{ ...t.line().proposedLots[0], batchNumber: 'B2' }], actor, 'lot-review');
    expect(t.line().proposedLots[0]).toMatchObject({
      batchNumber: 'B2',
      expiryDate: '2029-12-01',
      originalExpiryText: '01/12/2029',
    });
    expect(t.field('batch')).toMatchObject({ basis: 'entered', unresolved: false });
    expect(t.field('expiry')).toMatchObject({ basis: 'ambiguous', unresolved: true });
  });

  it('corrects an unreadable lot and makes its values usable', async () => {
    const t = setup([lot({ batchNumber: null, expiryDate: null, originalExpiryText: null, expiryPrecision: 'UNKNOWN', reviewStatus: 'UNREADABLE', flags: ['UNREADABLE'] })]);
    await t.correct('expiry', '2030-03-31');
    expect(t.line().proposedLots[0].expiryDate).toBe('2030-03-31');
    expect(t.line().proposedLots[0].reviewStatus).not.toBe('UNREADABLE');
    expect(t.field('expiry')).toMatchObject({ canVerify: true, unresolved: false });
  });

  it.each(['2029-02-31', '2029-13-01', '31-Feb-2029', '01/02/2029', 'not a date'])(
    'rejects invalid or ambiguous expiry %s without writing',
    async (value) => {
      const t = setup();
      await expect(t.correct('expiry', value)).rejects.toMatchObject({ statusCode: 400 });
      expect(t.writes()).toBe(0);
      expect(t.line().proposedLots[0].expiryDate).toBe('2029-12-01');
    },
  );

  it('rejects a correction made against a stale value', async () => {
    const t = setup();
    const stale = t.field('expiry').snapshot;
    await t.correct('expiry', '2030-01-01');
    await expect(
      t.svc.correct('doc-1', 'lineNo.1.lotFieldCorrection', { field: 'expiry', lotIndex: 0, value: '2031-01-01', expected: stale }, actor),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(t.line().proposedLots[0].expiryDate).toBe('2030-01-01');
  });

  it('keeps a cleared expiry cleared after reopening, even when the supplier code contains a date', async () => {
    const t = setup();
    await t.svc.correct(
      'doc-1',
      'lineNo.1.proposedLots',
      [{ ...t.line().proposedLots[0], expiryDate: '', lotEdits: { expiry: '' } }],
      actor,
      'lot-review',
    );
    await t.svc.get('doc-1');
    expect(t.line().proposedLots[0]).toMatchObject({ expiryDate: null, originalExpiryText: '01/12/2029' });
    expect(t.field('expiry').value).toBeNull();
    expect(t.line().proposedLots[0].lotEdits).toBeUndefined();
  });

  it('corrects one of several batches without changing quantities or the other batch', async () => {
    const t = setup([
      lot({ batchNumber: 'A', quantity: 1 }),
      lot({ batchNumber: 'B', quantity: 2, expiryDate: '2030-06-30', originalExpiryText: '30-Jun-2030', flags: [] }),
    ]);
    await t.correct('expiry:1', '2030-07-31');
    expect(t.line().proposedLots.map((l: any) => [l.batchNumber, l.expiryDate, l.quantity])).toEqual([
      ['A', '2029-12-01', 1],
      ['B', '2030-07-31', 2],
    ]);
    expect(t.field('expiry:1')).toMatchObject({ basis: 'entered', unresolved: false });
    expect(t.field('expiry')).toMatchObject({ basis: 'ambiguous', unresolved: true });

    await expect(t.correct('expiry:1', '2029-12-01').then(() => t.correct('batch:1', 'A'))).rejects.toMatchObject({ statusCode: 400 });
    expect(t.line().proposedLots).toHaveLength(2);
    expect(t.line().proposedLots.reduce((n: number, l: any) => n + l.quantity, 0)).toBe(3);
  });

  it('saves a manufacturing date and keeps warnings for expired batches', async () => {
    const t = setup();
    await t.svc.correct(
      'doc-1',
      'lineNo.1.proposedLots',
      [{ ...t.line().proposedLots[0], manufacturingDate: '2026-01-01' }],
      actor,
      'lot-review',
    );
    expect(t.line().proposedLots[0].manufacturingDate).toBe('2026-01-01');
    await t.correct('expiry', '2025-12-31');
    expect(t.field('expiry')).toMatchObject({ unresolved: true, verified: false });
    expect(t.line().proposedLots[0].flags).toEqual(expect.arrayContaining(['EXPIRED', 'MFG_AFTER_EXPIRY']));
    await t.correct('expiry', '2030-01-01');
    expect(t.line().proposedLots[0].flags).not.toContain('EXPIRED');
    expect(t.field('expiry').unresolved).toBe(false);
  });

  it('restores previously saved corrections from history once', async () => {
    const before = lot();
    const after = lot({ expiryDate: '2029-01-12', originalExpiryText: '2029-01-12', reviewStatus: 'CONFIRMED', flags: [] });
    const t = setup([after], {
      corrections: [{
        path: 'lineNo.1.proposedLots',
        previousValue: [before],
        newValue: [after],
        correctedBy: 'u1',
        correctedAt: '2026-12-13T00:00:00Z',
        reason: 'lot-review',
      }],
    });
    await t.svc.get('doc-1');
    expect(t.line().proposedLots[0]).toMatchObject({
      expiryDate: '2029-01-12',
      originalExpiryText: '01/12/2029',
      operatorValues: { expiry: '2029-01-12' },
    });
    expect(t.field('expiry')).toMatchObject({ basis: 'entered', unresolved: false });
    expect(docIntRestoreLotCorrections(t.state())).toBe(t.state());
    const writes = t.writes();
    await t.svc.get('doc-1');
    expect(t.writes()).toBe(writes);
  });

  it('saves and validates document and due dates while retaining printed dates', async () => {
    const t = setup();
    await t.svc.correct('doc-1', 'header.documentDate', '2026-04-03', actor);
    await t.svc.correct('doc-1', 'header.dueDate', '2026-05-01', actor);
    expect(t.state().extraction.header).toMatchObject({
      documentDate: '2026-04-03',
      originalDocumentDateText: '03/04/2026',
      documentDateAmbiguous: false,
      documentDateCorrected: true,
      dueDate: '2026-05-01',
      dueDateCorrected: true,
    });
    await expect(t.svc.correct('doc-1', 'header.documentDate', '2026-02-30', actor)).rejects.toMatchObject({ statusCode: 400 });
    await expect(t.svc.correct('doc-1', 'header.dueDate', '02/03/2026', actor)).rejects.toMatchObject({ statusCode: 400 });
    const writes = t.writes();
    await t.svc.correct('doc-1', 'header.documentDate', '2026-04-03', actor);
    expect(t.writes()).toBe(writes);
    await t.svc.correct('doc-1', 'header.documentDate', '', actor);
    expect(t.state().extraction.header.documentDate).toBeNull();
  });

  it.each(['inline', 'editor'])('entering a batch after clearing the only expiry keeps the expiry cleared (%s)', async (mode) => {
    const t = setup([lot({ batchNumber: null })]);
    await t.correct('expiry', '');
    expect(t.line().proposedLots).toEqual([]);
    expect(t.field('expiry').value).toBeNull();

    if (mode === 'inline') await t.correct('batch', 'NEW');
    else await t.svc.correct('doc-1', 'lineNo.1.proposedLots', [{ batchNumber: 'NEW', lotEdits: { batch: 'NEW' } }], actor, 'lot-review');

    await t.svc.get('doc-1');
    expect(t.line().proposedLots).toHaveLength(1);
    expect(t.line().proposedLots[0]).toMatchObject({ batchNumber: 'NEW', expiryDate: null, quantity: 3 });
    expect(t.field('expiry')).toMatchObject({ value: null, leftBlank: true, originalValue: '01/12/2029' });
    expect(t.field('batch')).toMatchObject({ value: 'NEW', verified: true });

    await t.correct('expiry', '2029-01-12');
    expect(t.field('expiry')).toMatchObject({ value: '2029-01-12', verified: true, unresolved: false });
  });

  it('distinguishes a corrected calculated value from a dependent calculated value', async () => {
    const t = setup();
    const initial = t.state();
    initial.extraction.lines[0].raw.photoTable.quantity = { basis: 'derived' };
    initial.extraction.lines[0].raw.photoTable.lineTotal = { basis: 'derived' };
    await t.svc.correct('doc-1', 'lineNo.1.quantity', 4, actor);
    expect(t.field('quantity')).toMatchObject({ basis: 'entered', value: 4, verified: false });
    expect(t.field('lineTotal')).toMatchObject({ basis: 'computed', verified: false });

    delete initial.extraction.lines[0].directReviewFields;
    await t.svc.get('doc-1');
    expect(t.field('quantity')).toMatchObject({ basis: 'entered', value: 4 });
    expect(t.field('lineTotal')).toMatchObject({ basis: 'computed' });
  });

  it('reads calendar dates consistently', () => {
    expect(interpretLotDate('2028-02-29')?.iso).toBe('2028-02-29');
    expect(interpretLotDate('2029-02-29')?.invalid).toBe(true);
    expect(interpretLotDate('05/05/2029')).toMatchObject({ iso: '2029-05-05', ambiguous: false });
    expect(interpretLotDate('04/05/2029')?.ambiguous).toBe(true);
  });
});
