import { tabularProvider } from './extraction/tabularProvider.js';

describe('tabularProvider', () => {
  it('parses CSV rows into extracted lines with field aliases', async () => {
    const csv = Buffer.from(
      'SKU,Description,Qty,UOM,Unit Price\nABC-1,Widget,12,EACH,100.5\n',
      'utf8',
    );
    const result = await tabularProvider.extract({
      buffer: csv,
      detectedMimeType: 'text/csv',
      originalFilename: 'quote.csv',
      kind: 'csv',
    });
    expect(result.providerId).toBe('tabular-structured');
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0].sku).toBe('ABC-1');
    expect(result.lines[0].supplierProductCode).toBeUndefined();
    expect(result.lines[0].description).toBe('Widget');
    expect(result.lines[0].quantity).toBe(12);
    expect(result.lines[0].uom).toBe('EACH');
    expect(result.lines[0].unitPrice).toBe(100.5);
    expect(result.lines[0].provenance?.[0]?.providerId).toBe('tabular-structured');
    expect(result.lines[0].provenance?.some((p) => p.fieldPath === 'lines.0.quantity')).toBe(true);
    expect(result.lines[0].provenance?.find((p) => p.fieldPath === 'lines.0.quantity')?.validationStatus).toBe(
      'EXTRACTED',
    );
  });
});
