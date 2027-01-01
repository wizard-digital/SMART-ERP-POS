import { describe, it, expect, jest } from '@jest/globals';
import type { Pool } from 'pg';

const tableHasColumn = jest.fn<(...args: unknown[]) => Promise<boolean>>();

jest.unstable_mockModule('../../db/schemaColumnCache.js', () => ({
  tableHasColumn,
}));

const { getMultiPriceSettings } = await import('./multiPriceSettings.js');

describe('multi-price settings', () => {
  it('defaults off when the flag column is missing', async () => {
    tableHasColumn.mockResolvedValue(false);
    const pool = { query: jest.fn() } as unknown as Pool;
    await expect(getMultiPriceSettings(pool)).resolves.toEqual({
      enabled: false,
      missingPolicy: 'FALLBACK_RETAIL',
    });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('defaults off when the settings query fails', async () => {
    tableHasColumn.mockResolvedValue(true);
    const pool = {
      query: jest.fn(async () => {
        throw new Error('db down');
      }),
    } as unknown as Pool;
    await expect(getMultiPriceSettings(pool)).resolves.toEqual({
      enabled: false,
      missingPolicy: 'FALLBACK_RETAIL',
    });
  });
});
