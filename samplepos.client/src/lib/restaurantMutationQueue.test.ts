/**
 * Behavioral proof for Restaurant FOH rapid-action serialization and offline-snapshot integrity.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyedMutationQueue } from './restaurantMutationQueue';
import {
  refreshRestaurantCheckSeedFromServer,
  removeRestaurantLinesOffline,
  resolveDesiredLinesBeforePay,
  seedRestaurantCheckFromServer,
} from './restaurantOfflineOps';
import { deriveRestaurantCheckForTable } from './offlineEventSelectors';
import {
  getAllEvents,
  getAllSyncState,
  invalidateJournalMemoryCache,
  markSynced,
} from './offlineEventJournal';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const ls = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal('localStorage', ls);
  return ls;
}

describe('Restaurant FOH keyed mutation queue (rapid -1 / +1 serialization)', () => {
  it('executes rapid taps on the same table strictly FIFO and reads live lines each step', async () => {
    const queue = createKeyedMutationQueue();
    const trace: string[] = [];

    // Simulate a consolidated group of 3 separate qty=1 lines (A, B, C)
    let liveLines = [
      { id: 'line-A', qty: 1 },
      { id: 'line-B', qty: 1 },
      { id: 'line-C', qty: 1 },
    ];
    const voidedIds: string[] = [];

    const rapidMinusTap = (tapIndex: number, delayMs: number) =>
      queue.enqueue('table-1', async () => {
        trace.push(`start-${tapIndex}`);
        const target = liveLines[0];
        if (!target) {
          trace.push(`noop-${tapIndex}`);
          return;
        }
        await new Promise((r) => setTimeout(r, delayMs));
        voidedIds.push(target.id);
        liveLines = liveLines.slice(1);
        trace.push(`done-${tapIndex}-${target.id}`);
      });

    // Fire 4 rapid taps simultaneously (more than available 3 units) with varying network latency
    await Promise.all([
      rapidMinusTap(1, 25),
      rapidMinusTap(2, 5),
      rapidMinusTap(3, 15),
      rapidMinusTap(4, 1),
    ]);

    // Strictly sequential, never picked a deleted itemId, 4th tap cleanly no-oped
    expect(voidedIds).toEqual(['line-A', 'line-B', 'line-C']);
    expect(liveLines).toHaveLength(0);
    expect(trace).toEqual([
      'start-1',
      'done-1-line-A',
      'start-2',
      'done-2-line-B',
      'start-3',
      'done-3-line-C',
      'start-4',
      'noop-4',
    ]);
    expect(queue.isBusy('table-1')).toBe(false);
    expect(queue.pendingCount('table-1')).toBe(0);
  });

  it('continues processing queued steps after a rejection and isolates different tables', async () => {
    const queue = createKeyedMutationQueue();
    const order: string[] = [];

    const p1 = queue
      .enqueue('table-A', async () => {
        order.push('A1');
        throw new Error('transient-error');
      })
      .catch((e) => (e as Error).message);

    const p2 = queue.enqueue('table-A', async () => {
      order.push('A2');
      return 'ok-A2';
    });

    const pB = queue.enqueue('table-B', async () => {
      order.push('B1');
      return 'ok-B1';
    });

    const [r1, r2, rB] = await Promise.all([p1, p2, pB]);
    expect(r1).toBe('transient-error');
    expect(r2).toBe('ok-A2');
    expect(rB).toBe('ok-B1');
    expect(order.indexOf('A1')).toBeLessThan(order.indexOf('A2'));
    expect(queue.isBusy('table-A')).toBe(false);
    expect(queue.isBusy('table-B')).toBe(false);
  });
});

describe('Bug #6: synced offline void snapshot never drops newly added online items', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    invalidateJournalMemoryCache();
    localStorage.setItem('pos_local_stock', JSON.stringify({ p1: 100, p2: 100, p3: 100 }));
  });

  it('preserves new online server items after an earlier offline void has synced', () => {
    const orderId = 'cccccccc-dddd-4eee-8fff-111111111111';
    const lineKeep = '11111111-2222-4333-8444-555555555551';
    const lineVoid = '11111111-2222-4333-8444-555555555552';
    const lineAddedLaterOnline = '11111111-2222-4333-8444-555555555553';

    seedRestaurantCheckFromServer({
      orderId,
      orderNumber: 'ORD-SYNCED-ADD',
      tableId: 't-synced-add',
      tableCode: 'T9',
      channel: 'DINE_IN',
      items: [
        { id: lineKeep, productId: 'p1', productName: 'Keep', quantity: 1, unitPrice: 10 },
        { id: lineVoid, productId: 'p2', productName: 'Voided', quantity: 1, unitPrice: 10 },
      ],
    });

    // Offline void removes lineVoid
    const derived = deriveRestaurantCheckForTable(
      't-synced-add',
      getAllEvents(),
      getAllSyncState(),
      orderId,
    )!;
    removeRestaurantLinesOffline(derived, [lineVoid], undefined, { reason: 'Changed mind' });

    // Mark all offline events synced (as sync worker does once online)
    for (const ev of getAllEvents()) {
      markSynced(ev.key);
    }

    // Later online, waiter adds a new item (total qty 3 > old voidSnap qty 1)
    refreshRestaurantCheckSeedFromServer({
      orderId,
      orderNumber: 'ORD-SYNCED-ADD',
      tableId: 't-synced-add',
      tableCode: 'T9',
      channel: 'DINE_IN',
      items: [
        { id: lineKeep, productId: 'p1', productName: 'Keep', quantity: 1, unitPrice: 10 },
        {
          id: lineAddedLaterOnline,
          productId: 'p3',
          productName: 'New Online Steak',
          quantity: 2,
          unitPrice: 25,
        },
      ],
    });

    const refreshed = deriveRestaurantCheckForTable(
      't-synced-add',
      getAllEvents(),
      getAllSyncState(),
      orderId,
    );
    expect(refreshed?.lines.map((l) => l.lineId)).toEqual([lineKeep, lineAddedLaterOnline]);
    expect(refreshed?.lines.find((l) => l.lineId === lineAddedLaterOnline)?.quantity).toBe(2);

    // And resolveDesiredLinesBeforePay must NOT downgrade live online items to old synced snapshot
    const desired = resolveDesiredLinesBeforePay(orderId, [
      { id: lineKeep, productId: 'p1', quantity: 1 },
      { id: lineAddedLaterOnline, productId: 'p3', quantity: 2 },
    ]);
    expect(desired.map((d) => d.lineId)).toEqual([lineKeep, lineAddedLaterOnline]);
  });
});
