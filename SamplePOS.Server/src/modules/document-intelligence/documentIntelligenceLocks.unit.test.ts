import { describe, expect, it } from '@jest/globals';
import { withDocumentLock } from './documentIntelligenceLocks.js';

describe('withDocumentLock', () => {
  it('serializes overlapping work on the same document id', async () => {
    const order: string[] = [];
    const slow = withDocumentLock('doc-a', async () => {
      order.push('a-start');
      await new Promise((r) => setTimeout(r, 40));
      order.push('a-end');
      return 1;
    });
    const fast = withDocumentLock('doc-a', async () => {
      order.push('b-start');
      order.push('b-end');
      return 2;
    });
    const [x, y] = await Promise.all([slow, fast]);
    expect([x, y]).toEqual([1, 2]);
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
  });

  it('does not serialize different document ids', async () => {
    let aStarted = false;
    const a = withDocumentLock('doc-1', async () => {
      aStarted = true;
      await new Promise((r) => setTimeout(r, 30));
      return 'a';
    });
    const b = withDocumentLock('doc-2', async () => {
      expect(aStarted).toBe(true);
      return 'b';
    });
    await expect(Promise.all([a, b])).resolves.toEqual(['a', 'b']);
  });
});
