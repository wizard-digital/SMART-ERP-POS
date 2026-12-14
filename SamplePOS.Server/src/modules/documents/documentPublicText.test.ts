import { describe, expect, it } from '@jest/globals';
import {
  isInternalDocumentId,
  publicDocumentNumber,
  publicGoodsReceiptNote,
} from './documentPublicText.js';

describe('documentPublicText', () => {
  it('hides UUIDs as public document numbers', () => {
    expect(isInternalDocumentId('4cd03949-0a88-4694-87d6-04d28a3859f6')).toBe(true);
    expect(publicDocumentNumber('4cd03949-0a88-4694-87d6-04d28a3859f6')).toBeNull();
    expect(publicDocumentNumber('PO-2026-0005')).toBe('PO-2026-0005');
  });

  it('extracts sourceDoc and drops DocInt staging metadata', () => {
    const notes =
      'DocInt staging 4cd03949-0a88-4694-87d6-04d28a3859f6; sourceDoc=SBILL-2026-1908; class=SUPPLIER_TAX_INVOICE';
    expect(publicGoodsReceiptNote(notes)).toEqual({
      sourceDocument: 'SBILL-2026-1908',
      note: null,
    });
  });

  it('keeps operator delivery notes', () => {
    expect(publicGoodsReceiptNote('DN-88 from loading bay')).toEqual({
      sourceDocument: null,
      note: 'DN-88 from loading bay',
    });
  });
});
