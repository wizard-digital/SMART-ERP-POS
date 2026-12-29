import { describe, expect, it } from '@jest/globals';
import {
  permissionsForDocumentType,
  permissionsForEntityFlow,
} from '@shared/authorization/documentPolicy.js';

describe('documentPolicy', () => {
  it('maps invoice PDFs to invoice/customer read permissions', () => {
    expect(permissionsForDocumentType('INVOICE')).toEqual(
      expect.arrayContaining(['invoices.read', 'customers.read'])
    );
  });

  it('maps financial reports to accounting permissions', () => {
    expect(permissionsForDocumentType('PROFIT_LOSS')).toEqual(
      expect.arrayContaining(['reports.financial_view', 'accounting.read'])
    );
  });

  it('maps store issue PDFs to kitchen/inventory read', () => {
    expect(permissionsForDocumentType('STORE_ISSUE')).toEqual(
      expect.arrayContaining(['kitchen.production.read', 'inventory.read']),
    );
  });

  it('maps store transfer and partner dispatch PDFs to inventory transfer read', () => {
    expect(permissionsForDocumentType('STORE_TRANSFER')).toEqual(
      expect.arrayContaining(['inventory.read', 'inventory.transfer.dispatch']),
    );
    expect(permissionsForDocumentType('PARTNER_DISPATCH')).toEqual(
      expect.arrayContaining(['inventory.read', 'inventory.transfer.dispatch']),
    );
  });

  it('maps document flow entities to module read permissions', () => {
    expect(permissionsForEntityFlow('PURCHASE_ORDER')).toContain('purchasing.read');
    expect(permissionsForEntityFlow('SALE')).toContain('sales.read');
  });

  it('falls back to reports.financial_view for unknown types', () => {
    expect(permissionsForDocumentType('UNKNOWN_DOC')).toContain('reports.financial_view');
  });
});
