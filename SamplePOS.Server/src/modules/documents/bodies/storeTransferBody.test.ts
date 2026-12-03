import { describe, it, expect } from '@jest/globals';
import { toStoreTransferBodyData } from './storeTransferBody.js';
import type { StoreTransfer } from '../../../../../shared/types/storeTransfer.js';

function stubTransfer(over: Partial<StoreTransfer> = {}): StoreTransfer {
  return {
    id: 't1',
    transferNumber: 'ST-2026-0166',
    status: 'APPROVED',
    workflowMode: 'REQUEST',
    sourceStoreId: 's1',
    transitStoreId: 's2',
    destinationStoreId: 's3',
    createdAt: '2026-12-02T00:49:02.000Z',
    updatedAt: '2026-12-02T00:50:29.000Z',
    lines: [
      {
        id: 'l1',
        storeTransferId: 't1',
        lineNumber: 1,
        productId: 'p1',
        productLotId: 'lot1',
        quantity: 24,
        quantityApproved: 24,
        quantityDispatched: 0,
        quantityReceived: 0,
        quantityShortage: 0,
        uomId: 'u-box',
        uomName: 'BOX',
        conversionFactor: '24',
        productName: 'Abchlor eye drops',
        sku: 'PRD-1',
        createdAt: '2026-12-02T00:49:02.000Z',
        updatedAt: '2026-12-02T00:50:29.000Z',
      },
    ],
    auditEvents: [],
    ...over,
  } as StoreTransfer;
}

describe('storeTransferBody UoM', () => {
  it('maps entry UoM + converted qty for PDF (2 BOX from 48 base)', () => {
    const data = toStoreTransferBodyData(
      stubTransfer({
        lines: [
          {
            ...stubTransfer().lines![0],
            quantity: 48,
            quantityApproved: 48,
            uomName: 'BOX',
            conversionFactor: '24',
          },
        ],
      }),
      { source: 'Main', destination: 'Floor' },
    );
    expect(data.items[0].uom).toBe('BOX');
    expect(data.items[0].requested).toBe('2');
    expect(data.items[0].approved).toBe('2');
  });

  it('never prints vague Base — falls back to PCS when snapshot missing', () => {
    const data = toStoreTransferBodyData(
      stubTransfer({
        lines: [
          {
            ...stubTransfer().lines![0],
            quantity: 1,
            quantityApproved: 1,
            uomName: null,
            conversionFactor: '1',
          },
        ],
      }),
      { source: 'Main', destination: 'Floor' },
    );
    expect(data.items[0].uom).toBe('PCS');
    expect(data.items[0].requested).toBe('1');
  });

  it('maps Base UoM string to PCS for print', () => {
    const data = toStoreTransferBodyData(
      stubTransfer({
        lines: [
          {
            ...stubTransfer().lines![0],
            quantity: 1,
            quantityApproved: 1,
            uomName: 'Base',
            conversionFactor: '1',
          },
        ],
      }),
      { source: 'Main', destination: 'Floor' },
    );
    expect(data.items[0].uom).toBe('PCS');
  });
});
