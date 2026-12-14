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

  it('materializes CSV expiry column into DAY expiryDate so track-expiry products can auto-pick', async () => {
    const csv = Buffer.from(
      'Description,Qty,Batch,Expiry\nAmoxicillin 500mg,10,AMX-44,31/08/2027\n',
      'utf8',
    );
    const result = await tabularProvider.extract({
      buffer: csv,
      detectedMimeType: 'text/csv',
      originalFilename: 'lots.csv',
      kind: 'csv',
    });
    const lot = result.lines[0]?.proposedLots?.[0];
    expect(lot?.batchNumber).toBe('AMX-44');
    expect(lot?.originalExpiryText).toBe('31/08/2027');
    expect(lot?.expiryDate).toBe('2027-08-31');
    expect(lot?.expiryPrecision).toBe('DAY');
  });
});
