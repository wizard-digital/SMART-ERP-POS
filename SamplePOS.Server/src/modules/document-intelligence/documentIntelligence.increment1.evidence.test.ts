/**
 * Evidence: Document Intelligence Increment 1–4 guardrails.
 * Draft PO via createPO; draft GR via createGR (+ submitPO when needed).
 * Never finalizeGR / AP / journals / SPTX mappings.
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const here = dirname(fileURLToPath(import.meta.url));

function collectTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) out.push(...collectTs(p));
    else if (name.name.endsWith('.ts') && !name.name.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

describe('DocInt Increment 1–4 evidence', () => {
  const sources = collectTs(here).map((p) => ({
    path: p,
    text: readFileSync(p, 'utf8'),
  }));

  const joined = sources.map((s) => s.text).join('\n');
  const serviceText = readFileSync(join(here, 'documentIntelligenceService.ts'), 'utf8');
  const routesText = readFileSync(join(here, 'documentIntelligenceRoutes.ts'), 'utf8');

  it('does not call AccountingCore or create journals', () => {
    expect(joined).not.toMatch(/createJournalEntry/);
    expect(joined).not.toMatch(/AccountingCore/);
    // Read-only dependency checks may SELECT journals; nothing here may write them.
    expect(joined).not.toMatch(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?ledger_(transactions|entries)/i);
    expect(joined).not.toMatch(/ledger_entries/);
  });

  it('does not finalize GR, bill from GRN, or send PO', () => {
    expect(joined).not.toMatch(/\.finalizeGR\s*\(/);
    expect(joined).not.toMatch(/goodsReceiptService\.finalizeGR/);
    expect(joined).not.toMatch(/createInvoiceFromGRN/);
    expect(joined).not.toMatch(/\.sendPO\b/);
    expect(joined).not.toMatch(/sendPOToSupplier/);
  });

  it('draft PO + draft GR adapters use existing create services only', () => {
    expect(serviceText).toMatch(/purchaseOrderService\.createPO/);
    expect(serviceText).toMatch(/prepareDraftPurchaseOrder/);
    expect(serviceText).toMatch(/goodsReceiptService\.createGR/);
    expect(serviceText).toMatch(/prepareDraftGoodsReceipt/);
    expect(serviceText).toMatch(/purchaseOrderService\.submitPO/);
    expect(serviceText).toMatch(/linkedBusiness/);
    expect(routesText).toMatch(/prepare-draft-po/);
    expect(routesText).toMatch(/prepare-draft-gr/);
    expect(routesText).toMatch(/ready-for-adapter/);
    expect(routesText).toMatch(/purchasing\.create/);
  });

  it('SSOT documents Inc 4 submitPO + createGR and reserves COMMITTED', () => {
    const ssot = readFileSync(
      join(here, '../../../../shared/domain/documentIntelligenceSsot.ts'),
      'utf8',
    );
    expect(ssot).toMatch(/submitPO/);
    expect(ssot).toMatch(/createGR/);
    expect(ssot).toMatch(/READY_FOR_ADAPTER/);
    expect(ssot).toMatch(/COMMITTED is reserved/i);
    // Draft adapters must not assign COMMITTED status; only the finalized-GR heal does.
    expect(serviceText).not.toMatch(/status:\s*'COMMITTED'/);
    const commits = serviceText.match(/'COMMITTED',\s*\n\s*\{ by: null, note: `goods-received:/g) ?? [];
    expect(commits).toHaveLength(1);
    const healStart = serviceText.indexOf('private async ensureLinkCurrent(');
    expect(healStart).toBeGreaterThan(-1);
    const healEnd = serviceText.indexOf('\n  private ', healStart + 1);
    const heal = serviceText.slice(healStart, healEnd);
    expect(heal).toMatch(/if \(gr\?\.status === 'COMPLETED'\) \{/);
    expect(heal).toMatch(/'COMMITTED'/);
    expect(serviceText.slice(0, healStart) + serviceText.slice(healEnd)).not.toMatch(/'COMMITTED',\s*\n?\s*\{/);
  });

  it('does not write partner mapping tables or call matchImportLine', () => {
    expect(joined).not.toMatch(/INTO\s+cross_tenant_product_mappings/i);
    expect(joined).not.toMatch(/UPDATE\s+cross_tenant_product_mappings/i);
    expect(joined).not.toMatch(/matchImportLine\s*\(/);
  });

  it('does not treat supplier product codes as local SKUs', () => {
    const matching = readFileSync(join(here, 'documentIntelligenceMatchingService.ts'), 'utf8');
    expect(matching).toMatch(/sku:\s*line\.sku/);
    expect(matching).not.toMatch(/sku:\s*line\.supplierProductCode/);
  });

  it('uses dedicated supplier_product_mappings for Increment 2+', () => {
    expect(joined).toMatch(/supplier_product_mappings/);
    expect(joined).toMatch(/supplierProductMappingRepository/);
  });

  it('mounts under /api/document-intelligence and uses DocumentService', () => {
    const server = readFileSync(join(here, '../../server.ts'), 'utf8');
    expect(server).toMatch(/\/api\/document-intelligence/);
    expect(joined).toMatch(/DocumentService/);
    expect(joined).toMatch(/DOC_INTELLIGENCE/);
  });

  it('migration 662 only foundations documents table (no business txn DDL)', () => {
    const sql = readFileSync(
      join(here, '../../../../shared/sql/662_documents_attachment_foundation.sql'),
      'utf8',
    );
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS documents/);
    expect(sql).not.toMatch(/ledger_/i);
    expect(sql).not.toMatch(/purchase_order/i);
    expect(sql).not.toMatch(/goods_receipt/i);
    expect(sql).toMatch(/SELECT 662 WHERE NOT EXISTS/);
  });

  it('migration 663 creates supplier_product_mappings without ledger/PO/GR DDL', () => {
    const sql = readFileSync(
      join(here, '../../../../shared/sql/663_supplier_product_mappings.sql'),
      'utf8',
    );
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS supplier_product_mappings/);
    expect(sql).not.toMatch(/CREATE TABLE IF NOT EXISTS cross_tenant/i);
    expect(sql).not.toMatch(/ledger_/i);
    expect(sql).toMatch(/SELECT 663 WHERE NOT EXISTS/);
  });
});
