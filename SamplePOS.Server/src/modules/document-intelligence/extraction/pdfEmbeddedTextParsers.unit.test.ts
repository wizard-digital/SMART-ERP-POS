import { describe, expect, it } from '@jest/globals';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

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
