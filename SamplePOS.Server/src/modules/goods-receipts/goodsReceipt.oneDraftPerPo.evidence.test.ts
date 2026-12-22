import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURRENT_SCHEMA_VERSION } from '../../constants/schemaVersion.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('one DRAFT goods receipt per purchase order', () => {
  it('schema 664 unique index and CURRENT_SCHEMA_VERSION', () => {
    const sql = readFileSync(join(root, 'shared/sql/664_one_draft_gr_per_po.sql'), 'utf8');
    expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(664);
    expect(sql).toMatch(/uq_goods_receipts_one_draft_per_po/);
    expect(sql).toMatch(/WHERE status = 'DRAFT' AND purchase_order_id IS NOT NULL/);
    expect(sql).toMatch(/INSERT INTO schema_version \(version\) VALUES \(664\)/);
  });

  it('createGR reuses existing DRAFT instead of inserting', () => {
    const service = readFileSync(
      join(root, 'SamplePOS.Server/src/modules/goods-receipts/goodsReceiptService.ts'),
      'utf8',
    );
    expect(service).toMatch(/findDraftGRByPurchaseOrderId/);
    expect(service).toMatch(/reusedExistingDraft/);
    expect(service).toMatch(/isPgUniqueViolation/);
  });
});
