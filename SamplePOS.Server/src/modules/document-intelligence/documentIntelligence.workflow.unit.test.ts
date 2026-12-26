import { describe, expect, it } from '@jest/globals';
import { createInitialDocIntelligenceState } from '../../../../shared/domain/documentIntelligenceSsot.js';
import {
  assertDocIntelligenceAction,
  docIntLinePresentation,
  docIntelligenceWorkbench,
} from '../../../../shared/domain/documentIntelligenceWorkflowSsot.js';

function reviewed() {
  const state = createInitialDocIntelligenceState({
    contentHash: 'h',
    detectedMimeType: 'application/pdf',
    originalFilename: 'dental invoice.pdf',
  });
  state.status = 'NEEDS_REVIEW';
  state.classification = 'SUPPLIER_TAX_INVOICE';
  state.extraction = {
    providerId: 'pdf',
    extractedAt: new Date().toISOString(),
    warnings: ['Inflated 1 PDF content stream(s)', 'Quantity missing on line 2'],
    header: {},
    lines: [{ sourceLineNumber: 1, description: 'Mounjaro', quantity: 1, uom: 'EA' }],
  };
  state.matching = {
    matchedAt: new Date().toISOString(),
    supplier: {
      status: 'MATCHED_MANUAL',
      supplierId: 'sup-1',
      matchedOn: 'MANUAL',
      reason: null,
      candidates: [],
    },
    lines: [
      {
        sourceLineNumber: 1,
        status: 'MATCHED_MANUAL',
        localProductId: 'prod-1',
        reason: 'Human selected product',
        candidates: [],
      },
    ],
  };
  return state;
}

describe('document intelligence workbench', () => {
  it('keeps a matched line editable until a draft PO exists', () => {
    const state = reviewed();
    const work = docIntelligenceWorkbench(state);
    expect(work.phase).toBe('review');
    expect(work.primary).toBe('draftPo');
    expect(work.actions.draftGr.allowed).toBe(false);
    expect(work.actions.editProduct.allowed).toBe(true);
    expect(docIntLinePresentation(state, state.matching!.lines[0]).statusLabel).toBe(
      'Matched — not yet on a PO',
    );
  });

  it('locks product edits after draft PO and offers only goods receipt', () => {
    const state = reviewed();
    state.status = 'READY_FOR_ADAPTER';
    state.linkedBusiness = { purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-2026-0005' };
    const work = docIntelligenceWorkbench(state);
    expect(work.phase).toBe('po_draft');
    expect(work.primary).toBe('draftGr');
    expect(work.actions.draftPo.allowed).toBe(false);
    expect(work.actions.editProduct.allowed).toBe(false);
    expect(work.actions.editLots.allowed).toBe(true);
    expect(docIntLinePresentation(state, state.matching!.lines[0]).productLocked).toBe(true);
  });

  it('locks batch edits after draft GR and has no competing primary action', () => {
    const state = reviewed();
    state.status = 'READY_FOR_ADAPTER';
    state.linkedBusiness = {
      purchaseOrderId: 'po-1',
      goodsReceiptId: 'gr-1',
      goodsReceiptNumber: 'GR-2026-0026',
    };
    const work = docIntelligenceWorkbench(state);
    expect(work.phase).toBe('gr_draft');
    expect(work.primary).toBeNull();
    expect(work.actions.draftGr.allowed).toBe(false);
    expect(work.actions.attachLabel.allowed).toBe(false);
    expect(work.actions.cancel.allowed).toBe(false);
    expect(() => assertDocIntelligenceAction(state, 'draftPo')).toThrow(/already linked/i);
    expect(() => assertDocIntelligenceAction(state, 'editProduct')).toThrow(/fixed/i);
    expect(() => assertDocIntelligenceAction(state, 'cancel')).toThrow(/goods receipt/i);
  });

  it('second draft PO assertion is rejected when already linked', () => {
    const state = reviewed();
    state.linkedBusiness = { purchaseOrderId: 'po-1' };
    expect(docIntelligenceWorkbench(state).actions.draftPo.allowed).toBe(false);
  });

  it('hides cancel once a purchase order is linked', () => {
    const state = reviewed();
    state.status = 'READY_FOR_ADAPTER';
    state.linkedBusiness = { purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-2026-0005' };
    expect(docIntelligenceWorkbench(state).actions.cancel.allowed).toBe(false);
    expect(() => assertDocIntelligenceAction(state, 'cancel')).toThrow(/purchase order/i);
  });

  it('allows cancel only while review has no linked PO or GR', () => {
    const state = reviewed();
    expect(docIntelligenceWorkbench(state).actions.cancel.allowed).toBe(true);
  });

  it('a reuse-blocked copy shows its lines locked, as the server refuses the edits', () => {
    const state = reviewed();
    state.reuseBlock = {
      otherDocumentId: 'doc-used',
      otherFilename: 'supplier-invoice-SBILL-2026-1908.pdf',
      match: 'SAME_FILE',
      otherReceived: true,
      purchaseOrderNumber: null,
      goodsReceiptNumber: 'GR-2026-0026',
    };
    state.matching!.lines.push({
      sourceLineNumber: 2,
      status: 'MISSING',
      localProductId: null,
      reason: null,
      candidates: [],
    });
    for (const line of state.matching!.lines) {
      const view = docIntLinePresentation(state, line);
      expect(view).toMatchObject({ productLocked: true, lotsLocked: true });
      expect(() => assertDocIntelligenceAction(state, 'editProduct')).toThrow(/already used/i);
      expect(() => assertDocIntelligenceAction(state, 'editLots')).toThrow(/already used/i);
    }
    expect(docIntelligenceWorkbench(state).actions.cancel.allowed).toBe(true);
  });
});
