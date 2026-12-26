import { describe, expect, it } from '@jest/globals';
import { normalizeDocDate, parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

/** Text as extracted from a Tally-style Pharmacure tax invoice (2 pages). */
const PHARMACURE_TEXT = `
INVOICE
PHARMACURE COMPANY LIMITED
E-mail : pharmacurepharmacycompanyltd@gmail.com
OFFICE OF THE PRESIDENT - ISO
mawanda rd
Invoice No.
PP/SAL/014/26
Delivery Note
PP/DEL/015/26
Supplier's Ref.
Buyer's Order No.
Dated
4-Dec-2026
Mode/Terms of Payment
Other Reference(s)
4-Dec-2026
Sl 	Description of Goods 	Amount	per	Rate	Quantity
1 Gutta Percha 15-40 	57,000.00	Pkt	19,000.00	3 Pkt
: Pe2310m072 	3 Pkt
:
2 Gutta Percha 45-80 	57,000.00	Pkt	19,000.00	3 Pkt
: Pe2310m072 	3 Pkt
:
3 Separators 	100,000.00	Pc	20,000.00	5 Pc
: Nkoo98 	5 Pc
:
4 Ruby Flow A2 	70,000.00	Pc	35,000.00	2 Pc
: Rfa2459 	2 Pc
:
continued ...
This is a Computer Generated Invoice

-- 1 of 2 --

INVOICE(Page 2)
PHARMACURE COMPANY LIMITED
E-mail : pharmacurepharmacycompanyltd@gmail.com
OFFICE OF THE PRESIDENT - ISO
mawanda rd
Invoice No.
PP/SAL/014/26
Delivery Note
PP/DEL/015/26
Supplier's Ref.
Buyer's Order No.
Dated
4-Dec-2026
Mode/Terms of Payment
Other Reference(s)
4-Dec-2026
Sl 	Description of Goods 	Amount	per	Rate	Quantity
5 Ruby Flow A3 	70,000.00	Pc	35,000.00	2 Pc
: Rfa2459 	2 Pc
:
Total 	354,000.00
Three Hundred Fifty Four ThousandUgx Only
We declare that this invoice shows the actual price of the
goods described and that all particulars are true and
correct.
This is a Computer Generated Invoice

-- 2 of 2 --
`;

describe('pdfEmbeddedTextParsers — Tally supplier invoice', () => {
  const fields = parseEmbeddedPdfFields(PHARMACURE_TEXT);

  it('classifies as tax invoice, not delivery note (form field is not the title)', () => {
    expect(fields.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
  });

  it('reads invoice number, date, supplier, currency, total', () => {
    expect(fields.externalDocumentNumber).toBe('PP/SAL/014/26');
    expect(fields.documentDate).toBe('2026-12-04');
    expect(fields.supplierName).toBe('PHARMACURE COMPANY LIMITED');
    expect(fields.customerName).toMatch(/OFFICE OF THE PRESIDENT/i);
    expect(fields.currency).toBe('UGX');
    expect(fields.total).toBe(354000);
    expect(fields.deliveryReference).toBe('PP/DEL/015/26');
  });

  it('parses all goods lines including page-2 continuation and batch codes', () => {
    expect(fields.lines.map((l) => l.sourceLineNumber)).toEqual([1, 2, 3, 4, 5]);
    expect(fields.lines[0]).toMatchObject({
      description: 'Gutta Percha 15-40',
      quantity: 3,
      uom: 'Pkt',
      unitPrice: 19000,
      lineTotal: 57000,
      supplierProductCode: 'Pe2310m072',
    });
    expect(fields.lines[2]).toMatchObject({
      description: 'Separators',
      quantity: 5,
      uom: 'Pc',
      unitPrice: 20000,
      lineTotal: 100000,
      supplierProductCode: 'Nkoo98',
    });
    expect(fields.lines[4].description).toBe('Ruby Flow A3');
  });
});

/** Exact pdf-parse output (columns split / glued) from pharmacure-tally-invoice.pdf */
const PHARMACURE_PDF_PARSE = `
INVOICE
PHARMACURE COMPANY LIMITED
E-mail : pharmacurepharmacycompanyltd@gmail.com
OFFICE OF THE PRESIDENT - ISO
mawanda rd
Invoice No.
PP/SAL/014/26
Delivery Note
PP/DEL/015/26
Supplier's Ref.
Buyer's Order No.
Dated
4-Dec-2026
Mode/Terms of Payment
Other Reference(s)
4-Dec-2026
Sl
Description of GoodsAmountperRateQuantity
1
Gutta Percha 15-4057,000.00
Pkt19,000.00
3 Pkt
:
Pe2310m072
3 Pkt
:
2
Gutta Percha 45-8057,000.00
Pkt19,000.00
3 Pkt
:
Pe2310m072
3 Pkt
:
3
Separators100,000.00
Pc20,000.00
5 Pc
:
Nkoo98
5 Pc
:
4
Ruby Flow A270,000.00
Pc35,000.00
2 Pc
:
Rfa2459
2 Pc
:
continued ...
This is a Computer Generated Invoice

INVOICE(Page  2)
PHARMACURE COMPANY LIMITED
E-mail : pharmacurepharmacycompanyltd@gmail.com
OFFICE OF THE PRESIDENT - ISO
mawanda rd
Invoice No.
PP/SAL/014/26
Delivery Note
PP/DEL/015/26
Supplier's Ref.
Buyer's Order No.
Dated
4-Dec-2026
Mode/Terms of Payment
Other Reference(s)
4-Dec-2026
Sl
Description of GoodsAmountperRateQuantity
5
Ruby Flow A370,000.00
Pc35,000.00
2 Pc
:
Rfa2459
2 Pc
:
Total
354,000.00
Three Hundred Fifty Four ThousandUgx Only
This is a Computer Generated Invoice
`;

describe('pdfEmbeddedTextParsers — pdf-parse Tally layout', () => {
  const fields = parseEmbeddedPdfFields(PHARMACURE_PDF_PARSE);

  it('still classifies invoice and fills header from stacked labels', () => {
    expect(fields.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(fields.externalDocumentNumber).toBe('PP/SAL/014/26');
    expect(fields.supplierName).toBe('PHARMACURE COMPANY LIMITED');
    expect(fields.documentDate).toBe('2026-12-04');
    expect(fields.currency).toBe('UGX');
    expect(fields.total).toBe(354000);
  });

  it('splits glued description/amount and uom/rate rows', () => {
    expect(fields.lines).toHaveLength(5);
    expect(fields.lines[0]).toMatchObject({
      description: 'Gutta Percha 15-40',
      quantity: 3,
      unitPrice: 19000,
      lineTotal: 57000,
      supplierProductCode: 'Pe2310m072',
    });
    expect(fields.lines[4].description).toBe('Ruby Flow A3');
  });
});

const NATIVE_ERP_SBILL = `
HENBER PHARMACY SUPPLIER INVOICE
SBILL-2026-1908
mawanda Road,Kampala • 0700836498
TIN: 1000000000 PHARMACURE COMPANY LIMITED
SUPPLIER
PHARMACURE COMPANY LIMITED
Contact: DR.Henry
Status PARTIALLY_PAID
Supplier Ref INV-GR-2026-1926
Invoice Date 12/8/2026
Due Date 1/7/2027
Total UGX 1,429,000.00
Paid UGX 1,250,000.00
Balance UGX 179,000.00
LINE ITEMS
# PRODUCT/SERVICE QTY UNIT COST TOTAL
1 Mounjaro(tirzepatide 5mg/0.6ml inj) 1 EA UGX 1,250,000.00 UGX 1,250,000.00
2 Tigecycline 50mg Injection IV 2 EA UGX 20,000.00 UGX 40,000.00
3 Lidocaine spray (xylocaine ) 2 EA UGX 40,000.00 UGX 80,000.00
4 Budesonide Nebules 20s 20 EA UGX 1,750.00 UGX 35,000.00
5 Hypertonic saline 3% ( Pulmoclear 3%) 6 EA UGX 4,000.00 UGX 24,000.00
Subtotal UGX 1,429,000.00
Total UGX 1,429,000.00
Amount Paid UGX 1,250,000.00
Balance Due UGX 179,000.00
NOTES
Bill for Goods Receipt GR-2026-1926
`;

describe('pdfEmbeddedTextParsers — native ERP supplier invoice PDF', () => {
  const fields = parseEmbeddedPdfFields(NATIVE_ERP_SBILL, 'supplier-invoice-SBILL-2026-1908.pdf');

  it('classifies as supplier tax invoice', () => {
    expect(fields.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
  });

  it('reads SBILL number, supplier, dates, currency, total', () => {
    expect(fields.externalDocumentNumber).toBe('SBILL-2026-1908');
    expect(fields.supplierName).toMatch(/PHARMACURE COMPANY LIMITED/i);
    expect(fields.originalDocumentDateText).toBe('12/8/2026');
    expect(fields.originalDueDateText).toBe('1/7/2027');
    expect(fields.documentDateAmbiguous).toBe(true);
    expect(fields.dueDateAmbiguous).toBe(true);
    expect(fields.documentDate).toBeNull();
    expect(fields.dueDate).toBeNull();
    expect(fields.supplierReference).toBe('INV-GR-2026-1926');
    expect(fields.goodsReceiptReference).toBe('GR-2026-1926');
    expect(fields.amountPaid).toBe(1250000);
    expect(fields.outstandingBalance).toBe(179000);
    expect(fields.currency).toBe('UGX');
    expect(fields.total).toBe(1429000);
  });

  it('reads priced line items including names with parentheses', () => {
    expect(fields.lines).toHaveLength(5);
    expect(fields.lines[0]).toMatchObject({
      description: expect.stringMatching(/Mounjaro/i),
      quantity: 1,
      uom: 'EA',
      unitPrice: 1250000,
      lineTotal: 1250000,
    });
    expect(fields.lines[1]).toMatchObject({
      description: expect.stringMatching(/Tigecycline/i),
      quantity: 2,
      lineTotal: 40000,
    });
  });
});

describe('pdfEmbeddedTextParsers — supplier name from noisy page OCR', () => {
  it('never takes an address line (P.O. Box, phone number) as the supplier, even with a company word merged in', () => {
    const header = ['Complex Shop 16,17,18,19', 'eV Sale Henber Ph ; . x', '- J Pa Box-768711 MCAmemis: a Derry Ltd', 'Tel-0778791556/0750702052'].join('\n');
    expect(parseEmbeddedPdfFields(header).supplierName).toBeNull();
  });

  it('still takes a company name line above the address', () => {
    const header = ['TAX INVOICE', 'Salud Pharmacy Limited', 'P.O. Box 30840 Kampala', 'Tel 0740540640'].join('\n');
    expect(parseEmbeddedPdfFields(header).supplierName).toBe('Salud Pharmacy Limited');
  });
});

describe('pdfEmbeddedTextParsers — header dates and two-column OCR', () => {
  it('a date is YYYY-MM-DD or null, never unreadable text passed on as a date', () => {
    expect(normalizeDocDate('21-12-2026')).toBe('2026-12-21');
    expect(normalizeDocDate('2026-12-08')).toBe('2026-12-08');
    expect(normalizeDocDate('8 Dec 26')).toBe('2026-12-08');
    expect(normalizeDocDate('11712027')).toBeNull();
    expect(normalizeDocDate('31/02/2026')).toBeNull();
    expect(normalizeDocDate('2026-13-01')).toBeNull();
    expect(normalizeDocDate('12 Foo 2026')).toBeNull();
    expect(normalizeDocDate('')).toBeNull();
    const garbled = parseEmbeddedPdfFields('ACME LTD\nINVOICE\nDue Date 11712027');
    expect(garbled.dueDate).toBeNull();
    expect(garbled.originalDueDateText).toBe('11712027');
  });

  it('supplier from a "SUPPLIER" label merged with the right column; reference labels do not count', () => {
    const merged = 'SUPPLIER INVOICE\nnoise : RMACURE COMPANY LIMITE\nSUPPLIER Status PARTIALLY PAID\nPHARMACURE COMPANY LIMITED Supplier Ref INV-GR-2026-1926';
    expect(parseEmbeddedPdfFields(merged).supplierName).toBe('PHARMACURE COMPANY LIMITED');
    expect(parseEmbeddedPdfFields('SUPPLIER\nACME TRADERS LTD').supplierName).toBe('ACME TRADERS LTD');
    // "Supplier Ref" is a reference label, not the supplier block.
    expect(parseEmbeddedPdfFields('ACME TRADERS LTD\nTAX INVOICE\nSupplier Ref INV-1\nBETA PHARMA LTD Batch 12').supplierName).toBe('ACME TRADERS LTD');
  });
});
