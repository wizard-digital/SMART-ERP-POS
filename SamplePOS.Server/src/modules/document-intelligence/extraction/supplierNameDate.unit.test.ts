import { describe, expect, it } from '@jest/globals';
import { extractSupplierName, parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

describe('supplier names beside letterhead dates', () => {
  it.each([
    'SALUD PHARMACY LIMITED  1-Jul-26',
    'SALUD PHARMACY LIMITED 17-Dec-2026',
    'SALUD PHARMACY LIMITED 17/12/2026',
    'SALUD PHARMACY LIMITED Date: 2026-12-17',
  ])('removes the date from %s', (line) => {
    expect(extractSupplierName(`INVOICE\n${line}\nWilson Road`)).toBe('SALUD PHARMACY LIMITED');
  });

  it('keeps the invoice date separate from the letterhead date', () => {
    const fields = parseEmbeddedPdfFields(
      'INVOICE\nSALUD PHARMACY LIMITED  1-Jul-26\nBuyer (Bill to)\nSale Henber Pharma Company Ltd\nInvoice No.\n4512\nDated\n17-Dec-26',
    );
    expect(fields.supplierName).toBe('SALUD PHARMACY LIMITED');
    expect(fields.documentDate).toBe('2026-12-17');
  });

  it.each([
    'SALUD PHARMACY LIMITED',
    '24 Pharma Limited',
    'Acme Company 2000 Limited',
    'Acme Limited Branch 2',
  ])('preserves %s', (name) => {
    expect(extractSupplierName(`INVOICE\n${name}`)).toBe(name);
  });
});
