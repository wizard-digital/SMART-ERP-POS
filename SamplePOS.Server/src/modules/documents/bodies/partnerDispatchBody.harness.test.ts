/**
 * HANDLER PROOF: toPartnerDispatchBodyData maps a dispatch for PDF.
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/documents/bodies/partnerDispatchBody.harness.test.ts --no-coverage --forceExit
 */
import { describe, it, expect } from '@jest/globals';
import { toPartnerDispatchBodyData } from './partnerDispatchBody.js';
import type { DispatchDocument } from '../../../../../shared/cross-tenant-transfer/types.js';

const doc: DispatchDocument = {
  id: 'd1',
  dispatchNumber: 'CTD-1',
  partnerId: 'p',
  partnerName: 'Partner Co',
  partnerTenantId: 't',
  sourceStoreId: null,
  sourceStoreName: 'MAIN',
  status: 'DISPATCH_AUTHORIZED',
  notes: 'Rush',
  dispatchDate: '2026-12-10',
  dispatchedBy: 'u1',
  dispatchedByName: 'Ann',
  dispatchedAt: '2026-12-10T10:00:00.000Z',
  journalEntryId: null,
  totalCost: 100,
  manifestSha256: 'abc123def4567890abcdef',
  exportedAt: null,
  exportCount: 0,
  acknowledgedAt: null,
  acknowledgement: null,
  createdBy: null,
  createdAt: '2026-12-10T09:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
  version: 1,
  lineCount: 1,
  lines: [
    {
      id: 'l1',
      lineNumber: 1,
      productId: 'prod',
      sku: 'SKU-1',
      barcode: null,
      productName: 'Widget',
      description: null,
      categoryName: null,
      quantityBase: 5,
      baseUomName: 'PCS',
      uomId: null,
      uomName: 'PCS',
      conversionFactor: 1,
      enteredQty: 5,
      inventoryBatchId: null,
      lotNumber: 'LOT-9',
      expiryDate: '2027-01-01',
      manufacturingDate: null,
      unitCost: 20,
      lineCost: 100,
      notes: null,
    },
  ],
};

describe('partnerDispatchBody harness', () => {
  it('maps posted dispatch lines for the PDF item list', () => {
    const data = toPartnerDispatchBodyData(doc);
    expect(data.header.dispatchNumber).toBe('CTD-1');
    expect(data.header.partnerName).toBe('Partner Co');
    expect(data.items).toHaveLength(1);
    expect(data.items[0].quantity).toContain('5');
    expect(data.items[0].lotExpiry).toContain('LOT-9');
    expect(data.items[0].unitCost).not.toBe('—');
  });

  it('hides FEFO cost on drafts and placeholders lot until dispatch', () => {
    const draft = {
      ...doc,
      status: 'DRAFT' as const,
      totalCost: 0,
      lines: [{ ...doc.lines[0], lotNumber: null, expiryDate: null, unitCost: 0, lineCost: 0 }],
    };
    const data = toPartnerDispatchBodyData(draft);
    expect(data.header.totalCost).toBe('—');
    expect(data.items[0].unitCost).toBe('—');
    expect(data.items[0].lotExpiry).toBe('FEFO at dispatch');
  });
});
