import { describe, it, expect, jest } from '@jest/globals';

jest.unstable_mockModule('./posEventReplayer.js', () => ({
  posEventReplayer: { replay: jest.fn() },
}));
jest.unstable_mockModule('../../middleware/auth.js', () => ({
  authenticate: jest.fn(),
}));
jest.unstable_mockModule('../../rbac/middleware.js', () => ({
  requirePermission: () => jest.fn(),
}));
jest.unstable_mockModule('../../middleware/errorHandler.js', () => ({
  asyncHandler: (handler: unknown) => handler,
}));
jest.unstable_mockModule('../../utils/logger.js', () => ({
  default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const { SyncEventPayloadSchema } = await import('./syncEventsRoutes.js');

const baseLine = {
  productId: '0ab7c565-ed01-41d4-a173-5536cb382a8a',
  productName: 'Trap tabs',
  sku: 'TRAP',
  uom: 'BOX',
  uomId: '78bf1928-1113-4208-a688-059ca75a9b7c',
  quantity: 1,
  unitPrice: 55000,
  costPrice: 40000,
  subtotal: 55000,
  taxAmount: 0,
};

const attribution = {
  salesDepartmentId: '1fd4bcb0-d5f6-4c32-95aa-3b6c44b9433e',
  salesDepartmentCode: '12',
  salesDepartmentName: 'kitchen',
  salesDepartmentAttributionSource: 'REGISTER',
  productCategoryId: 'ae05f766-194d-4f5a-8374-66a83bed8ade',
  productCategoryName: 'ART DRUGS',
};

function sale(line: Record<string, unknown>) {
  return {
    event: {
      eventType: 'SALE_COMPLETED',
      key: 'offline-1',
      orderId: 'order-1',
      offlineId: 'offline-1',
      lines: [line],
      payments: [{ paymentMethod: 'CASH', amount: 55000 }],
      subtotal: 55000,
      taxAmount: 0,
      totalAmount: 55000,
      stockDeductions: [{ productId: baseLine.productId, quantity: 20 }],
      ts: 1,
    },
  };
}

describe('offline sync sales department attribution', () => {
  it('preserves the department and category recorded at offline checkout', () => {
    const parsed = SyncEventPayloadSchema.parse(sale({ ...baseLine, ...attribution }));
    expect(parsed.event.eventType).toBe('SALE_COMPLETED');
    if (parsed.event.eventType !== 'SALE_COMPLETED') throw new Error('Unexpected event');
    expect(parsed.event.lines[0]).toEqual({
      ...baseLine,
      ...attribution,
      discountAmount: 0,
    });
    expect(parsed.event.stockDeductions).toEqual([
      { productId: baseLine.productId, quantity: 20 },
    ]);
    expect(SyncEventPayloadSchema.parse(parsed)).toEqual(parsed);
  });

  it('preserves attribution on offline orders', () => {
    const parsed = SyncEventPayloadSchema.parse({
      event: {
        eventType: 'ORDER_CREATED',
        key: 'order-1',
        orderId: 'order-1',
        offlineId: 'order-1',
        lines: [{ ...baseLine, ...attribution }],
        ts: 1,
      },
    });
    if (parsed.event.eventType !== 'ORDER_CREATED') throw new Error('Unexpected event');
    expect(parsed.event.lines[0]).toMatchObject(attribution);
  });

  it('accepts legacy and explicitly unresolved attribution without inventing a department', () => {
    const legacy = SyncEventPayloadSchema.parse(sale(baseLine));
    if (legacy.event.eventType !== 'SALE_COMPLETED') throw new Error('Unexpected event');
    expect(legacy.event.lines[0].salesDepartmentId).toBeUndefined();

    const unresolved = {
      salesDepartmentId: null,
      salesDepartmentCode: null,
      salesDepartmentName: null,
      salesDepartmentAttributionSource: 'UNRESOLVED_OFFLINE',
      productCategoryId: null,
      productCategoryName: null,
    };
    const parsed = SyncEventPayloadSchema.parse(sale({ ...baseLine, ...unresolved }));
    if (parsed.event.eventType !== 'SALE_COMPLETED') throw new Error('Unexpected event');
    expect(parsed.event.lines[0]).toMatchObject(unresolved);
  });

  it('rejects malformed department identifiers', () => {
    const result = SyncEventPayloadSchema.safeParse(
      sale({ ...baseLine, ...attribution, salesDepartmentId: 12 }),
    );
    expect(result.success).toBe(false);
  });
});
