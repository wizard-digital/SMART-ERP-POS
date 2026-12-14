/**
 * Extract first / match second — commercial values survive missing catalogue match.
 */
import { describe, expect, it } from '@jest/globals';
import {
  documentLineAmountDiscrepancy,
  documentLineCommercialSnapshot,
  extractionPreservedAfterMatch,
  productCreatePrefillFromDocumentLine,
  resolveDocumentUnitCostForDraftGr,
  resolveDocumentUomAgainstErp,
  shouldSeedReceivedQuantityFromDocument,
} from '../../../../shared/domain/documentIntelligenceCommercialSsot.js';
import { matchDocIntelligenceLine } from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import type { DocIntelligenceExtractedLine } from '../../../../shared/domain/documentIntelligenceSsot.js';

const missingLine: DocIntelligenceExtractedLine = {
  sourceLineNumber: 1,
  description: 'Surgical Gloves, Box of 100',
  supplierProductCode: 'SG-100',
  barcode: null,
  packSize: 'Box of 100',
  quantity: 20,
  uom: 'BOX',
  unitPrice: 15000,
  discount: 0,
  taxAmount: null,
  lineTotal: 300000,
};

describe('DocInt commercial SSOT — extract independent of catalogue', () => {
  it('preserves document qty/UoM/cost/total when match is MISSING', () => {
    const match = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      description: missingLine.description,
      supplierProductCode: missingLine.supplierProductCode,
      uom: missingLine.uom,
      mappingProduct: null,
      barcodeMatches: [],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(match.status).toBe('MISSING');
    expect(match.localProductId).toBeNull();

    const snap = documentLineCommercialSnapshot(missingLine);
    expect(snap.quantity).toBe(20);
    expect(snap.documentUom).toBe('BOX');
    expect(snap.unitCost).toBe(15000);
    expect(snap.lineTotal).toBe(300000);
    expect(snap.hasCommercialData).toBe(true);

    const gate = extractionPreservedAfterMatch({
      extractionLines: [missingLine],
      matchLines: [match],
    });
    expect(gate.ok).toBe(true);
  });

  it('flags arithmetic discrepancy without overwriting document totals', () => {
    const d = documentLineAmountDiscrepancy({
      quantity: 20,
      unitCost: 15000,
      discount: 0,
      lineTotal: 299000,
    });
    expect(d).not.toBeNull();
    expect(d!.expectedLineTotal).toBe(300000);
    expect(d!.documentLineTotal).toBe(299000);
  });

  it('resolves document UoM against ERP master without inventing ids', () => {
    const erp = [
      { id: 'uom-box', name: 'Box', symbol: 'BOX' },
      { id: 'uom-ea', name: 'Each', symbol: 'EA' },
    ];
    const ok = resolveDocumentUomAgainstErp('BOX', erp);
    expect(ok.original).toBe('BOX');
    expect(ok.resolvedId).toBe('uom-box');
    expect(ok.unresolved).toBe(false);

    const unknown = resolveDocumentUomAgainstErp('SACHET', erp);
    expect(unknown.original).toBe('SACHET');
    expect(unknown.resolvedId).toBeNull();
    expect(unknown.unresolved).toBe(true);
  });

  it('prefills Add Product from document values (no catalogue required)', () => {
    const prefill = productCreatePrefillFromDocumentLine(missingLine);
    expect(prefill.suggestedName).toContain('Surgical Gloves');
    expect(prefill.suggestedSupplierProductCode).toBe('SG-100');
    expect(prefill.suggestedCostPrice).toBe('15000');
    expect(prefill.suggestedPurchaseUomSymbol).toBe('BOX');
    expect(prefill.suggestedTrackExpiry).toBeUndefined();
  });

  it('draft GR unit cost prefers document unit price over PO / never invents', () => {
    expect(
      resolveDocumentUnitCostForDraftGr({ documentUnitPrice: 19000, poUnitCost: 1 }),
    ).toEqual({ unitCost: 19000, source: 'DOCUMENT' });
    expect(
      resolveDocumentUnitCostForDraftGr({ documentUnitPrice: null, poUnitCost: 20000 }),
    ).toEqual({ unitCost: 20000, source: 'PO' });
    expect(
      resolveDocumentUnitCostForDraftGr({ documentUnitPrice: undefined, poUnitCost: null }),
    ).toEqual({ unitCost: 0, source: 'PO' });
    expect(shouldSeedReceivedQuantityFromDocument('SUPPLIER_TAX_INVOICE')).toBe(true);
    expect(shouldSeedReceivedQuantityFromDocument('SUPPLIER_QUOTATION')).toBe(false);
  });

  it('matched product still keeps document unit cost (not catalogue sell price)', () => {
    const match = matchDocIntelligenceLine({
      sourceLineNumber: 2,
      barcode: '123',
      uom: 'EA',
      mappingProduct: null,
      barcodeMatches: [
        {
          productId: 'p1',
          sku: 'SKU-1',
          barcode: '123',
          name: 'Gloves',
          baseUomName: 'EA',
          purchaseUomName: 'EA',
          isActive: true,
        },
      ],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(match.status).toBe('MATCHED_BARCODE');
    const priced: DocIntelligenceExtractedLine = {
      ...missingLine,
      sourceLineNumber: 2,
      barcode: '123',
      uom: 'EA',
      quantity: 1,
      unitPrice: 15000,
      lineTotal: 15000,
    };
    expect(documentLineCommercialSnapshot(priced).unitCost).toBe(15000);
  });
});
