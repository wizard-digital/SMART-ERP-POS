/**
 * Behavioral + concurrency-lock proof for Restaurant POS integrity fixes:
 * - Bug #1: getTableCheck never wipes table.current_order_id on transient DB errors
 * - Bug #4: getTableCheck does not clobber valid current_order_id on sibling read/prefetch
 *           and prefers non-empty sibling over abandoned 0-item (+ Ticket) header on default open
 * - Bug #8: voidCheckItems is table-locked (withRestaurantTableLocks), row-locked (FOR UPDATE OF oi),
 *           and cancels/releases inside the lock
 * - Bug #11: cancelCheck & mergeChecks are table-locked; cancelCheck verifies PENDING inside lock
 * - Bug #12: splitCheck locks source rows FOR UPDATE and validates slices inside table lock
 */
import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { NotFoundError } from '../../middleware/errorHandler.js';
import { restaurantService } from './restaurantService.js';
import { restaurantRepository } from './restaurantRepository.js';
import { ordersService } from '../orders/ordersService.js';
import { restaurantOrderLockKey, restaurantTableLockKey } from './restaurantTableLock.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('Restaurant integrity & concurrency fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const makeMockPool = () =>
    ({
      query: jest.fn(async (sql: string) => {
        if (/information_schema\.columns/i.test(sql)) {
          return { rows: [{ exists: true, column_name: 'restaurant_mode_enabled' }] };
        }
        if (/restaurant_mode_enabled/i.test(sql) || /system_settings/i.test(sql)) {
          return { rows: [{ enabled: true }] };
        }
        return { rows: [] };
      }),
    }) as unknown as Pool;

  it('Bug #1: getTableCheck rethrows transient DB errors without releasing table pointer', async () => {
    const pool = makeMockPool();
    const tableId = '11111111-1111-4111-8111-111111111111';
    const orderId = '22222222-2222-4222-8222-222222222222';

    jest.spyOn(restaurantRepository, 'getTableById').mockResolvedValue({
      id: tableId,
      code: 'T1',
      name: 'Table 1',
      zone: 'MAIN',
      seats: 4,
      status: 'OCCUPIED',
      currentOrderId: orderId,
      isActive: true,
      sortOrder: 1,
    } as never);
    jest.spyOn(restaurantRepository, 'listPendingOrdersForTable').mockResolvedValue([
      {
        id: orderId,
        orderNumber: 'ORD-100',
        totalAmount: '50000',
        createdAt: new Date().toISOString(),
        waiterId: null,
        waiterName: null,
        notes: null,
        itemCount: 2,
      },
    ]);
    jest
      .spyOn(ordersService, 'getOrder')
      .mockRejectedValue(new Error('ETIMEDOUT: connection terminated unexpectedly'));
    const releaseSpy = jest
      .spyOn(restaurantRepository, 'releaseTableByOrderId')
      .mockResolvedValue(true);

    await expect(restaurantService.getTableCheck(pool, tableId)).rejects.toThrow(
      /connection terminated unexpectedly/i,
    );
    expect(releaseSpy).not.toHaveBeenCalled();
  });

  it('Bug #1: getTableCheck DOES release table pointer when order is truly NotFoundError', async () => {
    const pool = makeMockPool();
    const tableId = '11111111-1111-4111-8111-111111111112';
    const orderId = '22222222-2222-4222-8222-222222222223';

    jest.spyOn(restaurantRepository, 'getTableById').mockResolvedValue({
      id: tableId,
      code: 'T2',
      name: 'Table 2',
      zone: 'MAIN',
      seats: 4,
      status: 'OCCUPIED',
      currentOrderId: orderId,
      isActive: true,
      sortOrder: 2,
    } as never);
    jest.spyOn(restaurantRepository, 'listPendingOrdersForTable').mockResolvedValue([
      {
        id: orderId,
        orderNumber: 'ORD-101',
        totalAmount: '50000',
        createdAt: new Date().toISOString(),
        waiterId: null,
        waiterName: null,
        notes: null,
        itemCount: 1,
      },
    ]);
    jest.spyOn(ordersService, 'getOrder').mockRejectedValue(new NotFoundError('Order'));
    const releaseSpy = jest
      .spyOn(restaurantRepository, 'releaseTableByOrderId')
      .mockResolvedValue(true);

    const res = await restaurantService.getTableCheck(pool, tableId);
    expect(releaseSpy).toHaveBeenCalledWith(pool, orderId);
    expect(res.order).toBeNull();
  });

  it('Bug #4: sibling read/prefetch does NOT overwrite valid table.current_order_id', async () => {
    const pool = makeMockPool();
    const tableId = '11111111-1111-4111-8111-111111111113';
    const orderA = '22222222-2222-4222-8222-222222222224';
    const orderB = '33333333-3333-4333-8333-333333333335';

    jest.spyOn(restaurantRepository, 'getTableById').mockResolvedValue({
      id: tableId,
      code: 'T3',
      name: 'Table 3',
      zone: 'MAIN',
      seats: 4,
      status: 'OCCUPIED',
      currentOrderId: orderA,
      isActive: true,
      sortOrder: 3,
    } as never);
    jest.spyOn(restaurantRepository, 'listPendingOrdersForTable').mockResolvedValue([
      {
        id: orderA,
        orderNumber: 'ORD-A',
        totalAmount: '80000',
        createdAt: new Date().toISOString(),
        waiterId: null,
        waiterName: null,
        notes: null,
        itemCount: 3,
      },
      {
        id: orderB,
        orderNumber: 'ORD-B',
        totalAmount: '0',
        createdAt: new Date().toISOString(),
        waiterId: null,
        waiterName: null,
        notes: null,
        itemCount: 0,
      },
    ]);
    const setPtrSpy = jest
      .spyOn(restaurantRepository, 'setTableCurrentOrder')
      .mockResolvedValue(undefined);
    jest.spyOn(ordersService, 'getOrder').mockResolvedValue({
      id: orderB,
      orderNumber: 'ORD-B',
      status: 'PENDING',
      items: [],
    } as never);
    jest.spyOn(restaurantRepository, 'getOrderRestaurantMeta').mockResolvedValue(null);
    jest.spyOn(restaurantRepository, 'listVoidTicketsForOrder').mockResolvedValue([]);

    const res = await restaurantService.getTableCheck(pool, tableId, orderB);
    expect(res.order?.id).toBe(orderB);
    expect(setPtrSpy).not.toHaveBeenCalled();
  });

  it('Bug #4/#2: default table open prefers populated sibling over abandoned 0-item (+ Ticket) header', async () => {
    const pool = makeMockPool();
    const tableId = '11111111-1111-4111-8111-111111111114';
    const populatedId = '22222222-2222-4222-8222-222222222226';
    const emptyHeaderId = '33333333-3333-4333-8333-333333333337';

    jest.spyOn(restaurantRepository, 'getTableById').mockResolvedValue({
      id: tableId,
      code: 'T4',
      name: 'Table 4',
      zone: 'MAIN',
      seats: 4,
      status: 'OCCUPIED',
      currentOrderId: emptyHeaderId,
      isActive: true,
      sortOrder: 4,
    } as never);
    jest.spyOn(restaurantRepository, 'listPendingOrdersForTable').mockResolvedValue([
      {
        id: populatedId,
        orderNumber: 'ORD-POP',
        totalAmount: '45000',
        createdAt: new Date().toISOString(),
        waiterId: null,
        waiterName: null,
        notes: null,
        itemCount: 2,
      },
      {
        id: emptyHeaderId,
        orderNumber: 'ORD-EMPTY',
        totalAmount: '0',
        createdAt: new Date().toISOString(),
        waiterId: null,
        waiterName: null,
        notes: null,
        itemCount: 0,
      },
    ]);
    const getOrderSpy = jest.spyOn(ordersService, 'getOrder').mockResolvedValue({
      id: populatedId,
      orderNumber: 'ORD-POP',
      status: 'PENDING',
      items: [{ id: 'line-1', productName: 'Burger', quantity: '2' }],
    } as never);
    jest.spyOn(restaurantRepository, 'getOrderRestaurantMeta').mockResolvedValue(null);
    jest.spyOn(restaurantRepository, 'listVoidTicketsForOrder').mockResolvedValue([]);

    const res = await restaurantService.getTableCheck(pool, tableId);
    expect(getOrderSpy).toHaveBeenCalledWith(pool, populatedId);
    expect(res.order?.id).toBe(populatedId);
  });

  it('Bug #8/#11/#12: voidCheckItems, cancelCheck, mergeChecks, splitCheck all enforce advisory + row locks', () => {
    const svc = read('SamplePOS.Server/src/modules/restaurant/restaurantService.ts');
    const repo = read('SamplePOS.Server/src/modules/restaurant/restaurantRepository.ts');

    expect(restaurantTableLockKey('t1')).toBe('restaurant_table_t1');
    expect(restaurantOrderLockKey('o1')).toBe('restaurant_order_o1');

    // listOrderItemsForVoid and listKitchenSentItems lock pos_order_items rows FOR UPDATE OF oi
    const voidListStart = repo.indexOf('async listOrderItemsForVoid');
    const voidListBody = repo.slice(voidListStart, voidListStart + 1400);
    expect(voidListBody).toMatch(/FOR UPDATE OF oi/);

    const sentListStart = repo.indexOf('async listKitchenSentItems');
    const sentListBody = repo.slice(sentListStart, sentListStart + 1200);
    expect(sentListBody).toMatch(/FOR UPDATE OF oi/);

    // voidCheckItems wraps UnitOfWork + cancelOrder + releaseTableForOrder in withRestaurantTableLocks
    const voidStart = svc.indexOf('async voidCheckItems');
    const voidEnd = svc.indexOf('async listKitchenBoard');
    const voidBody = svc.slice(voidStart, voidEnd);
    expect(voidBody).toMatch(/withRestaurantTableLocks\(pool, lockKeys/);
    const lockPos = voidBody.indexOf('withRestaurantTableLocks(pool, lockKeys');
    const cancelPos = voidBody.indexOf('ordersService.cancelOrder(pool, orderId');
    expect(lockPos).toBeGreaterThan(0);
    expect(cancelPos).toBeGreaterThan(lockPos);

    // cancelCheck wraps status check + stock restore + cancelOrder in withRestaurantTableLocks
    const cancelStart = svc.indexOf('async cancelCheck');
    const cancelEnd = svc.indexOf('async listRecipes');
    const cancelBody = svc.slice(cancelStart, cancelEnd);
    expect(cancelBody).toMatch(/withRestaurantTableLocks\(pool, lockKeys/);
    expect(cancelBody).toMatch(/currentOrder\.status !== 'PENDING'/);

    // mergeChecks runs inside withRestaurantTableLocks
    const mergeStart = svc.indexOf('async mergeChecks');
    const mergeEnd = svc.indexOf('async splitCheck');
    const mergeBody = svc.slice(mergeStart, mergeEnd);
    expect(mergeBody).toMatch(/withRestaurantTableLocks\(pool, \[restaurantTableLockKey\(mergeTableId\)\]/);

    // splitCheck locks pos_order_items FOR UPDATE inside withRestaurantTableLocks before reading slices
    const splitStart = svc.indexOf('async splitCheck');
    const splitBody = svc.slice(splitStart, splitStart + 5000);
    const splitLockPos = splitBody.indexOf('withRestaurantTableLocks(pool, lockKeys');
    const forUpdatePos = splitBody.indexOf('FROM pos_order_items WHERE order_id = $1 FOR UPDATE');
    expect(splitLockPos).toBeGreaterThan(0);
    expect(forUpdatePos).toBeGreaterThan(splitLockPos);
  });
});
