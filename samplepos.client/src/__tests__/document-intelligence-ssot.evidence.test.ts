/**
 * PROOF: Document Intelligence client ↔ shared SSOT / API surface (Inc 1–4).
 * Prevents status/classification drift and missing adapter routes in the API wrapper.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DOC_INTELLIGENCE_CLASSIFICATIONS,
  DOC_INTELLIGENCE_STATUSES,
} from '@shared/domain/documentIntelligenceSsot';

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repoRoot = path.resolve(clientRoot, '..');

function readClient(rel: string): string {
  return readFileSync(path.join(clientRoot, 'src', rel), 'utf8');
}

function readRepo(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('Document Intelligence client SSOT evidence', () => {
  const page = readClient('pages/inventory/DocumentIntelligencePage.tsx');
  const api = readClient('api/documentIntelligence.ts');
  const nav = readClient('components/inventory/inventoryNavConfig.ts');
  const routes = readRepo('SamplePOS.Server/src/modules/document-intelligence/documentIntelligenceRoutes.ts');

  it('page imports classifications from shared SSOT (no local enum copy)', () => {
    expect(page).toMatch(/DOC_INTELLIGENCE_CLASSIFICATIONS/);
    expect(page).toMatch(/@shared\/domain\/documentIntelligenceSsot/);
    expect(page).not.toMatch(/'SUPPLIER_QUOTATION',\s*\n\s*'PROFORMA_INVOICE'/);
  });

  it('shared status/classification arrays are stable lengths', () => {
    expect(DOC_INTELLIGENCE_STATUSES).toHaveLength(9);
    expect(DOC_INTELLIGENCE_CLASSIFICATIONS).toHaveLength(17);
  });

  it('API client exposes Inc 1–4 adapter endpoints matching server routes', () => {
    const pairs: Array<[apiNeedle: string, routeNeedle: string]> = [
      ['prepare-draft-po', 'prepare-draft-po'],
      ['prepare-draft-gr', 'prepare-draft-gr'],
      ['ready-for-adapter', 'ready-for-adapter'],
      ['match-supplier', 'match-supplier'],
      ['match-line', 'match-line'],
      ['/document-intelligence/providers', "'/providers'"],
    ];
    for (const [apiNeedle, routeNeedle] of pairs) {
      expect(api).toContain(apiNeedle);
      expect(routes).toContain(routeNeedle);
    }
  });

  it('nav registers document intelligence beside purchase orders', () => {
    expect(nav).toMatch(/document-intelligence/);
    expect(nav).toMatch(/Doc Intelligence|document.intelligence/i);
  });

  it('page wires draft PO/GR CTAs and RBAC gates', () => {
    expect(page).toMatch(/prepareDraftPo/);
    expect(page).toMatch(/prepareDraftGr/);
    expect(page).toMatch(/purchasing\.create/);
    expect(page).toMatch(/purchasing\.approve/);
  });

  it('reuses existing QuickCreate product and supplier modals (no parallel catalogue)', () => {
    expect(page).toMatch(/QuickCreateProductModal/);
    expect(page).toMatch(/QuickCreateSupplierModal/);
    expect(page).toMatch(/No precise catalogue match\. Search the catalogue or add a new product\./);
    expect(page).toMatch(/Supplier not found in your supplier records/);
  });

  it('shows document commercial values independent of catalogue match', () => {
    expect(page).toMatch(/documentIntelligenceCommercialSsot/);
    expect(page).toMatch(/documentLineCommercialSnapshot/);
    expect(page).toMatch(/data-docint-commercial-line/);
    expect(page).toMatch(/<th scope="col">Supplier description<\/th>/);
    expect(page).toMatch(/valueCell\('quantity', commercial.quantity\)/);
    expect(page).toMatch(/valueCell\('lineTotal', commercial.lineTotal\)/);
    expect(page).toMatch(/productCreatePrefillFromDocumentLine/);
    expect(page).toMatch(/suggestedPurchaseUomSymbol/);
  });
});