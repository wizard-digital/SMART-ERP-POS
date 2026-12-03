import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { poLineBaseQuantity, INVENTORY_BASE_QTY_DP } from '../../../../shared/utils/po-line-uom.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoSql = readFileSync(
  path.join(here, 'productHistoryRepository.ts'),
  'utf8',
);

describe('product history qty / UoM SSOT', () => {
  it('inventory base precision is 4dp', () => {
    expect(INVENTORY_BASE_QTY_DP).toBe(4);
    expect(poLineBaseQuantity(1, 100)).toBe(100);
    expect(poLineBaseQuantity('1.5', 10)).toBe(15);
  });

  it('GR history uses base_qty (not entry received_quantity alone) and ROUND 4', () => {
    expect(repoSql).toMatch(/const BASE_QTY_DP = 4/);
    expect(repoSql).toMatch(/gri\.base_qty/);
    expect(repoSql).toMatch(/received_quantity \* COALESCE/);
    expect(repoSql).toMatch(/COALESCE\(gri\.base_uom_id, p\.base_uom_id\)/);
    expect(repoSql).toMatch(/\$\{BASE_QTY_DP\}/);
    expect(repoSql).not.toMatch(/ROUND\(gri\.received_quantity::numeric, 2\) AS quantity_change/);
  });

  it('sale history prefers base_qty then quantity×conversion_factor', () => {
    expect(repoSql).toMatch(/si\.base_qty/);
    expect(repoSql).toMatch(/si\.quantity \* COALESCE\(NULLIF\(si\.conversion_factor/);
    expect(repoSql).toMatch(/COALESCE\(si\.base_uom_id, p\.base_uom_id\)/);
  });

  it('stock movements cast enum safely and label with base UoM', () => {
    expect(repoSql).toMatch(/movement_type::text = ANY/);
    expect(repoSql).toMatch(/COALESCE\(sm\.base_uom_id, p\.base_uom_id\)/);
    expect(repoSql).toMatch(/GOODS_ISSUE/);
  });
});
