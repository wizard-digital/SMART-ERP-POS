/**
 * HANDLER PROOF: generatePartnerTransferMovements is invoked — not a grep.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/reports/inventory/partnerTransferMovements.harness.test.ts --no-coverage --forceExit
 */
import { afterAll, describe, it, expect } from '@jest/globals';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import {
  generatePartnerTransferMovements,
  parsePartnerTransferDirection,
  summarizePartnerTransferMovements,
} from './partnerTransferMovementsService.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

const evidence: Array<{ name: string; ok: true; detail: Record<string, unknown> }> = [];

function prove(name: string, detail: Record<string, unknown>): void {
  evidence.push({ name, ok: true, detail });
}

const OUT_ROW = {
  document_id: 'd1',
  document_number: 'CTD-2026-00001',
  posting_date: '2026-12-10',
  direction: 'OUTBOUND',
  status: 'DISPATCH_AUTHORIZED',
  partner_name: 'Henber',
  store_name: 'MAIN',
  product_id: 'p1',
  product_name: 'Sugar',
  sku: 'SG-1',
  quantity: 10,
  uom_name: 'KG',
  amount: 5000,
  posted_by_name: 'Ann',
  lot_number: 'L1',
};

const IN_ROW = {
  ...OUT_ROW,
  document_id: 'i1',
  document_number: 'CTD-2026-00099',
  posting_date: '2026-12-11',
  direction: 'INBOUND',
  status: 'RECEIVED_POSTED',
  amount: 2000,
  quantity: 4,
};

function poolWithRows(rows: unknown[]): Pool & { calls: Array<{ sql: string; params: unknown[] }> } {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const pool = {
    calls,
    query: async (...args: unknown[]) => {
      const sql = String(args[0] ?? '');
      const params = Array.isArray(args[1]) ? (args[1] as unknown[]) : [];
      calls.push({ sql, params });
      if (sql.includes('information_schema.tables')) {
        return { rows: [{ exists: 1 }] };
      }
      return { rows };
    },
  };
  return pool as unknown as Pool & { calls: Array<{ sql: string; params: unknown[] }> };
}

describe('partnerTransferMovements harness', () => {
  it('parses direction filters and summarizes both sides', () => {
    expect(parsePartnerTransferDirection('out')).toBe('OUTBOUND');
    expect(parsePartnerTransferDirection('inbound')).toBe('INBOUND');
    expect(parsePartnerTransferDirection('')).toBe('ALL');
    const totals = summarizePartnerTransferMovements([
      { direction: 'OUTBOUND', quantity: 10, amount: 5000 },
      { direction: 'INBOUND', quantity: 4, amount: 2000 },
    ]);
    expect(totals.outboundLines).toBe(1);
    expect(totals.inboundLines).toBe(1);
    expect(totals.netAmount).toBe(3000);
    prove('DIRECTION_AND_TOTALS', { totals });
  });

  it('maps UNION rows and applies date + direction params', async () => {
    const pool = poolWithRows([OUT_ROW, IN_ROW]);
    const report = await generatePartnerTransferMovements(pool, {
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      direction: 'ALL',
      search: 'Sugar',
    });
    expect(report.rows).toHaveLength(2);
    expect(report.rows[0].direction).toBe('OUTBOUND');
    expect(report.rows[1].direction).toBe('INBOUND');
    expect(report.totals.outboundAmount).toBe(5000);
    expect(report.totals.inboundAmount).toBe(2000);
    const movementCall = pool.calls.find((c) => c.sql.includes('WITH movements AS'));
    expect(movementCall?.params).toEqual(['2026-12-01', '2026-12-31', 'ALL', 'Sugar']);
    expect(movementCall?.sql).toContain('cross_tenant_dispatch_lines');
    expect(movementCall?.sql).toContain('cross_tenant_transfer_import_lines');
    expect(movementCall?.sql).toContain('accepted_qty');
    expect(movementCall?.sql).toContain('goods_receipts gr');
    prove('GENERATE_MAPS_ROWS', {
      rowCount: report.rows.length,
      params: movementCall?.params,
      usesAcceptedQty: true,
    });
  });

  it('swaps inverted dates and escapes LIKE wildcards', async () => {
    const pool = poolWithRows([]);
    const report = await generatePartnerTransferMovements(pool, {
      startDate: '2026-12-31',
      endDate: '2026-12-01',
      direction: 'OUTBOUND',
      search: 'a%_b',
    });
    expect(report.startDate).toBe('2026-12-01');
    expect(report.endDate).toBe('2026-12-31');
    const movementCall = pool.calls.find((c) => c.sql.includes('WITH movements AS'));
    expect(movementCall?.params?.[2]).toBe('OUTBOUND');
    expect(movementCall?.params?.[3]).toBe('a\\%\\_b');
    prove('DATE_SWAP_AND_ESCAPE', {
      startDate: report.startDate,
      endDate: report.endDate,
      searchParam: movementCall?.params?.[3],
    });
  });
});

afterAll(() => {
  const payload = {
    suite: 'PARTNER_TRANSFER_MOVEMENTS_HARNESS',
    passed: evidence.length >= 3,
    evidence,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_PARTNER_TRANSFER_MOVEMENTS_HARNESS.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
});
