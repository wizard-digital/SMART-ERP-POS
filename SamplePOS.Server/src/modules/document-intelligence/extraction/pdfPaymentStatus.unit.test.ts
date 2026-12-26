import { describe, expect, it } from '@jest/globals';
import { extractPaymentStatus } from './pdfEmbeddedTextParsers.js';

/** Embedded text of supplier-invoice-SBILL-2026-1970.pdf (status Pending, nothing paid). */
const SBILL_1970 = [
  'HENBER PHARMACY',
  'SUPPLIER INVOICE',
  'SBILL-2026-1970',
  'Aim Pharmaceuticals LTD',
  'Status',
  'Pending',
  'Supplier Ref',
  'INV-GR-2026-1987',
  'Total',
  'UGX 129,000.00',
  'Paid',
  'UGX 0.00',
  'Balance',
  'UGX 129,000.00',
  'Subtotal',
  'UGX 129,000.00',
  'Amount Paid',
  'UGX 0.00',
  'Balance Due',
  'UGX 129,000.00',
].join('\n');

describe('extractPaymentStatus', () => {
  it('does not read the "Paid UGX 0.00" amount label as status PAID', () => {
    expect(extractPaymentStatus(SBILL_1970)).toBeNull();
  });

  it('still reads a labelled status and a standalone PAID stamp', () => {
    expect(extractPaymentStatus('Status: Unpaid\nPaid: 0')).toBe('UNPAID');
    expect(extractPaymentStatus('INVOICE\nPAID\nThank you')).toBe('PAID');
    expect(extractPaymentStatus('Amount Paid: 5,000\nPAID')).toBe('PAID');
  });
});
