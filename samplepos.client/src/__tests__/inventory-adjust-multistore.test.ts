import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Static gate: manual adjust + physical count must send storeLocationId when multistore is on.
 * Complements server-side proof:inventory-modes-parity (API direct calls).
 */
describe('InventoryAdjustments multistore parity', () => {
  const source = readFileSync(
    resolve(__dirname, '../pages/inventory/InventoryAdjustmentsPage.tsx'),
    'utf8',
  );

  it('passes storeLocationId in manual adjust submit payload (page → resolver → drawer)', () => {
    const openIdx = source.indexOf('const handleOpenAdjustModal');
    expect(openIdx).toBeGreaterThan(-1);
    const openBlock = source.slice(openIdx, openIdx + 1200);
    expect(openBlock).toMatch(
      /resolveAdjustInventoryTarget\(\{[\s\S]*?storeLocationId:\s*isMultistoreEnabled\s*\?\s*adjustmentStoreId/,
    );

    const drawer = readFileSync(
      resolve(__dirname, '../components/inventory/AdjustInventoryDrawer.tsx'),
      'utf8',
    );
    const resolverIdx = drawer.indexOf('export async function resolveAdjustInventoryTarget');
    expect(resolverIdx).toBeGreaterThan(-1);
    expect(drawer.slice(resolverIdx)).toMatch(/return \{[\s\S]*?storeLocationId,/);
    expect(drawer).toMatch(
      /BatchAdjustmentSchema\.parse\(\{[\s\S]*?storeLocationId:\s*target\.storeLocationId/,
    );
  });

  it('passes storeLocationId in physical count batch adjustments', () => {
    const loopStart = source.indexOf('for (const adj of adjustments)');
    expect(loopStart).toBeGreaterThan(-1);
    const loopBlock = source.slice(loopStart, loopStart + 600);
    expect(loopBlock).toContain('storeLocationId: isMultistoreEnabled ? adjustmentStoreId');
  });
});
