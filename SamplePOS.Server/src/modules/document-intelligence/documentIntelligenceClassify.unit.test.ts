import { describe, expect, it } from '@jest/globals';
import { classifyDocument } from '../../../../shared/domain/documentIntelligenceClassifySsot.js';

describe('classifyDocument — multi-type identification', () => {
  it('Tally invoice with DN form field is a tax invoice', () => {
    const r = classifyDocument({
      text: `INVOICE
PHARMACURE COMPANY LIMITED
Invoice No.
PP/SAL/014/26
Delivery Note
PP/DEL/015/26
This is a Computer Generated Invoice
Total
354,000.00`,
      hasGrandTotal: true,
      hasLineAmounts: true,
      hasInvoiceNumber: true,
      hasDeliveryReference: true,
    });
    expect(r.classification).toBe('SUPPLIER_TAX_INVOICE');
  });

  it('standalone delivery note title is DELIVERY_NOTE', () => {
    const r = classifyDocument({
      text: `DELIVERY NOTE
Acme Supplies Ltd
Delivered to
Kampala Store
Qty lines without prices`,
      hasLineQuantities: true,
      hasLineAmounts: false,
    });
    expect(r.classification).toBe('DELIVERY_NOTE');
  });

  it('identifies quotation, credit note, packing list, GRN, PO, price list, catalogue', () => {
    expect(classifyDocument({ text: 'QUOTATION\nQuote No.\nQ-1\nValidity 30 days' }).classification).toBe(
      'SUPPLIER_QUOTATION',
    );
    expect(classifyDocument({ text: 'CREDIT NOTE\nCredit Note No.\nCN-9' }).classification).toBe(
      'SUPPLIER_CREDIT_NOTE',
    );
    expect(classifyDocument({ text: 'PACKING LIST\nPackages: 4' }).classification).toBe('PACKING_LIST');
    expect(classifyDocument({ text: 'GOODS RECEIVED NOTE\nGRN No.\nGRN-2' }).classification).toBe(
      'GOODS_RECEIPT_DOCUMENT',
    );
    expect(classifyDocument({ text: 'PURCHASE ORDER\nPO No.\nPO-88' }).classification).toBe('PURCHASE_ORDER');
    expect(classifyDocument({ text: 'PRICE LIST\nSKU Price' }).classification).toBe('SUPPLIER_PRICE_LIST');
    expect(classifyDocument({ text: 'PRODUCT CATALOGUE\nSpring collection' }).classification).toBe(
      'PRODUCT_CATALOGUE',
    );
    expect(classifyDocument({ text: 'PROFORMA INVOICE\nProforma No. PF-1' }).classification).toBe(
      'PROFORMA_INVOICE',
    );
    expect(classifyDocument({ text: 'COMMERCIAL INVOICE\nShip to Mombasa' }).classification).toBe(
      'COMMERCIAL_INVOICE',
    );
    expect(classifyDocument({ text: 'STOCK LIST\nStock on hand qty' }).classification).toBe('STOCK_LIST');
    expect(classifyDocument({ text: 'DEBIT NOTE\nDebit Note No.\nDN-1' }).classification).toBe(
      'SUPPLIER_DEBIT_NOTE',
    );
    expect(classifyDocument({ text: 'DELIVERY ADVICE\nAcme Ltd' }).classification).toBe('DELIVERY_NOTE');
  });

  it('does not treat a delivery note as an invoice just because lines have prices', () => {
    const r = classifyDocument({
      text: `DELIVERY NOTE
Acme Supplies Ltd
Delivered to store`,
      hasLineAmounts: true,
      hasGrandTotal: true,
    });
    expect(r.classification).toBe('DELIVERY_NOTE');
  });

  it('uses filename when body is weak', () => {
    const r = classifyDocument({
      text: 'Item A 10\nItem B 4',
      filename: 'supplier-quote-march.pdf',
    });
    expect(r.classification).toBe('SUPPLIER_QUOTATION');
  });

  it('unknown when there is no usable signal', () => {
    expect(classifyDocument({ text: 'hello world' }).classification).toBe('UNKNOWN');
  });

  it('identifies native ERP supplier invoice (SBILL banner)', () => {
    const r = classifyDocument({
      text: `HENBER PHARMACY SUPPLIER INVOICE
SBILL-2026-1908
PHARMACURE COMPANY LIMITED
Total UGX 1,429,000.00`,
      filename: 'supplier-invoice-SBILL-2026-1908.pdf',
      hasGrandTotal: true,
      hasLineAmounts: true,
    });
    expect(r.classification).toBe('SUPPLIER_TAX_INVOICE');
  });
});

