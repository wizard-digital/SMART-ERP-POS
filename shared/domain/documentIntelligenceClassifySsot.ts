/**
 * Document Intelligence — identify document nature from text + light structure.
 * Title beats body keywords; form-field labels (e.g. "Delivery Note" on an invoice) are not the type.
 */
import type { DocIntelligenceClassification } from './documentIntelligenceSsot.js';

export type ClassifySignals = {
  text: string;
  filename?: string | null;
  hasLineAmounts?: boolean;
  hasLineQuantities?: boolean;
  hasGrandTotal?: boolean;
  hasInvoiceNumber?: boolean;
  hasDeliveryReference?: boolean;
  hasPurchaseOrderReference?: boolean;
};

export type ClassifyScore = {
  classification: DocIntelligenceClassification;
  score: number;
  reasons: string[];
};

export type ClassifyDocumentResult = {
  classification: DocIntelligenceClassification;
  confidence: number;
  scores: ClassifyScore[];
  reasons: string[];
};

const TITLE_ALIASES: Array<{
  type: DocIntelligenceClassification;
  pattern: RegExp;
  weight: number;
  reason: string;
}> = [
  {
    type: 'SUPPLIER_CREDIT_NOTE',
    pattern: /^(credit\s*note|credit\s*memo|tax\s*credit\s*note)$/i,
    weight: 12,
    reason: 'title: credit note',
  },
  {
    type: 'SUPPLIER_DEBIT_NOTE',
    pattern: /^(debit\s*note|debit\s*memo|tax\s*debit\s*note)$/i,
    weight: 12,
    reason: 'title: debit note',
  },
  {
    type: 'PROFORMA_INVOICE',
    pattern: /^(pro[\s-]*forma(\s*invoice)?)$/i,
    weight: 11,
    reason: 'title: proforma',
  },
  {
    type: 'COMMERCIAL_INVOICE',
    pattern: /^commercial\s*invoice$/i,
    weight: 11,
    reason: 'title: commercial invoice',
  },
  {
    type: 'SUPPLIER_TAX_INVOICE',
    pattern: /^(tax\s*invoice|vat\s*invoice|fiscal\s*invoice|e[\s-]*invoice|supplier\s*invoice)$/i,
    weight: 11,
    reason: 'title: tax invoice',
  },
  {
    type: 'SUPPLIER_TAX_INVOICE',
    pattern: /^(sales\s*invoice|cash\s*invoice|retail\s*invoice|invoice)$/i,
    weight: 9,
    reason: 'title: invoice',
  },
  {
    type: 'SUPPLIER_TAX_INVOICE',
    pattern: /supplier\s+invoice/i,
    weight: 11,
    reason: 'title: supplier invoice',
  },
  {
    type: 'DELIVERY_NOTE',
    pattern:
      /^(delivery\s*note|delivery\s*advice|delivery\s*order|goods\s*delivery\s*note|goods\s*despatched\s*note|goods\s*dispatched\s*note|despatch\s*note|dispatch\s*note|dispatch\s*document|despatch\s*document)$/i,
    weight: 10,
    reason: 'title: delivery note',
  },
  {
    type: 'PACKING_LIST',
    pattern: /^(packing\s*list|packing\s*slip|pack\s*list)$/i,
    weight: 10,
    reason: 'title: packing list',
  },
  {
    type: 'GOODS_RECEIPT_DOCUMENT',
    pattern: /^(goods\s*received\s*note|goods\s*receipt(\s*note)?|g\.?r\.?n\.?)$/i,
    weight: 10,
    reason: 'title: GRN',
  },
  {
    type: 'PURCHASE_ORDER',
    pattern: /^(purchase\s*order|p\.?\s*o\.?)$/i,
    weight: 9,
    reason: 'title: purchase order',
  },
  {
    type: 'CUSTOMER_PURCHASE_ORDER',
    pattern: /^(customer\s*purchase\s*order|customer\s*order)$/i,
    weight: 10,
    reason: 'title: customer PO',
  },
  {
    type: 'SUPPLIER_QUOTATION',
    pattern: /^(quotation|price\s*quotation|quote|estimate)$/i,
    weight: 10,
    reason: 'title: quotation',
  },
  {
    type: 'SUPPLIER_PRICE_LIST',
    pattern: /^(price\s*list|pricelist|price\s*sheet)$/i,
    weight: 10,
    reason: 'title: price list',
  },
  {
    type: 'PRODUCT_CATALOGUE',
    pattern: /^(product\s*catalogue|product\s*catalog|catalogue|catalog)$/i,
    weight: 10,
    reason: 'title: catalogue',
  },
  {
    type: 'STOCK_LIST',
    pattern: /^(stock\s*list|stock\s*on\s*hand|inventory\s*list)$/i,
    weight: 10,
    reason: 'title: stock list',
  },
  {
    type: 'PRODUCT_LABEL',
    pattern: /^(product\s*label|carton\s*label|package\s*label|batch\s*sticker|expiry\s*label)$/i,
    weight: 11,
    reason: 'title: product label',
  },
];

export function normalizeTitleLine(line: string): string {
  return line
    .replace(/\(page\s*\d+\)/i, '')
    .replace(/^page\s*\d+\s*(of\s*\d+)?/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isDocumentTitleLine(line: string): boolean {
  const n = normalizeTitleLine(line);
  if (!n || n.length > 48) return false;
  return TITLE_ALIASES.some((a) => a.pattern.test(n));
}

function looksLikeRef(value: string): boolean {
  return /^[A-Z0-9][A-Z0-9./\-]{2,40}$/i.test(value.trim());
}

function nonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function add(
  bag: Map<DocIntelligenceClassification, { score: number; reasons: string[] }>,
  type: DocIntelligenceClassification,
  pts: number,
  reason: string,
): void {
  const cur = bag.get(type) ?? { score: 0, reasons: [] };
  cur.score += pts;
  if (!cur.reasons.includes(reason)) cur.reasons.push(reason);
  bag.set(type, cur);
}

function filenameHints(
  filename: string | null | undefined,
): Array<{ type: DocIntelligenceClassification; pts: number; reason: string }> {
  if (!filename) return [];
  const f = filename.toLowerCase();
  const out: Array<{ type: DocIntelligenceClassification; pts: number; reason: string }> = [];
  const push = (type: DocIntelligenceClassification, key: string) => {
    if (f.includes(key)) out.push({ type, pts: 4, reason: `filename: ${key}` });
  };
  push('SUPPLIER_CREDIT_NOTE', 'credit');
  push('SUPPLIER_DEBIT_NOTE', 'debit');
  push('PROFORMA_INVOICE', 'proforma');
  push('DELIVERY_NOTE', 'delivery');
  push('PACKING_LIST', 'packing');
  push('GOODS_RECEIPT_DOCUMENT', 'grn');
  push('PURCHASE_ORDER', 'purchase-order');
  push('PURCHASE_ORDER', 'purchase_order');
  if (/\bpo[-_\s]/.test(f) || /[-_]po\./.test(f)) {
    out.push({ type: 'PURCHASE_ORDER', pts: 3, reason: 'filename: po' });
  }
  push('SUPPLIER_QUOTATION', 'quot');
  push('SUPPLIER_PRICE_LIST', 'pricelist');
  push('SUPPLIER_PRICE_LIST', 'price-list');
  push('PRODUCT_CATALOGUE', 'catalog');
  push('STOCK_LIST', 'stock');
  if (/\binvoice\b/.test(f) || f.includes('inv-') || f.includes('inv_') || f.includes('sbill')) {
    out.push({ type: 'SUPPLIER_TAX_INVOICE', pts: 3, reason: 'filename: invoice' });
  }
  if (/label|sticker|carton/.test(f)) {
    out.push({ type: 'PRODUCT_LABEL', pts: 4, reason: 'filename: label' });
  }
  return out;
}

/**
 * Score every SSOT type. Winner must beat UNKNOWN threshold.
 * Stacked Tally field labels followed by a reference are not titles.
 */
export function classifyDocument(input: ClassifySignals): ClassifyDocumentResult {
  const text = input.text || '';
  // "It is not a supplier invoice" and "Supplier Bill: SBILL-…" (a referenced document) are not this document's type.
  const t = text
    .toLowerCase()
    .replace(/\bnot\s+an?\s+(?:supplier\s+|tax\s+|vat\s+)?(?:invoice|bill)\b[^.\n]*/g, ' ')
    .replace(/\bsupplier\s+bill\s*[:.]?\s*sbill-\d{4}-\d+/g, ' ');
  const lines = nonEmptyLines(text);
  const bag = new Map<DocIntelligenceClassification, { score: number; reasons: string[] }>();

  const head = lines.slice(0, 24);
  for (let idx = 0; idx < head.length; idx++) {
    const n = normalizeTitleLine(head[idx]);
    const next = head[idx + 1] ?? '';
    const tallyField =
      looksLikeRef(next) &&
      /^(invoice no\.?|delivery note|packing list|purchase order|credit note)$/i.test(n);
    if (tallyField) continue;
    for (const alias of TITLE_ALIASES) {
      if (!alias.pattern.test(n)) continue;
      add(bag, alias.type, alias.weight, alias.reason);
    }
  }

  for (const h of filenameHints(input.filename)) {
    add(bag, h.type, h.pts, h.reason);
  }

  const body = (type: DocIntelligenceClassification, re: RegExp, pts: number, reason: string) => {
    if (re.test(t)) add(bag, type, pts, reason);
  };

  body('SUPPLIER_CREDIT_NOTE', /\bcredit\s*note\b|\bcredit\s*memo\b/, 4, 'body: credit note');
  body('SUPPLIER_DEBIT_NOTE', /\bdebit\s*note\b|\bdebit\s*memo\b/, 4, 'body: debit note');
  body('PROFORMA_INVOICE', /\bpro[\s-]*forma\b/, 4, 'body: proforma');
  body('COMMERCIAL_INVOICE', /\bcommercial\s*invoice\b/, 3, 'body: commercial invoice');
  body('SUPPLIER_TAX_INVOICE', /\btax\s*invoice\b|\bvat\s*invoice\b|\bsupplier\s+invoice\b/, 4, 'body: tax invoice');
  body('SUPPLIER_TAX_INVOICE', /\bsbill-\d{4}-\d+\b/, 5, 'body: SBILL number');
  body(
    'SUPPLIER_TAX_INVOICE',
    /computer\s+generated\s+invoice|\bthis\s+is\s+an?\s+invoice\b/,
    5,
    'body: generated invoice',
  );
  body('SUPPLIER_TAX_INVOICE', /\binvoice\s*(no|number|#)\b/, 3, 'body: invoice number label');
  // Till bills print "Bill No" and a tender line instead of the word "invoice"; without priced lines neither decides.
  body('SUPPLIER_TAX_INVOICE', /\bbill\s*(no|number|#)\b/, 2, 'body: bill number label');
  body('SUPPLIER_TAX_INVOICE', /\b(?:cash|amount)\s+tendered\b|\bchange\s+due\b/, 1, 'body: till payment line');
  // Photographed invoices often OCR "INVOICE" + Batch/Expiry under goods without clean titles.
  const batchLabelHits = (t.match(/\bbatch\s*[:.]/gi) || []).length;
  const expiryLabelHits = (t.match(/\bexpir(?:y|ation)?\s*[:.]/gi) || []).length;
  if (/\binvoice\b|\bnvoice\b/i.test(t) && batchLabelHits >= 1 && expiryLabelHits >= 1) {
    add(bag, 'SUPPLIER_TAX_INVOICE', 7, 'body: invoice with batch/expiry table');
  } else if (batchLabelHits >= 3 && expiryLabelHits >= 2 && /[\d,]+\.\d{2}/.test(t)) {
    // Strong goods table with Batch/Expiry even when title OCR missed "INVOICE".
    add(bag, 'SUPPLIER_TAX_INVOICE', 8, 'body: batch/expiry goods table');
  } else if (/\binvoice\b|\bnvoice\b/i.test(t) && /[\d,]+\.\d{2}/.test(t) && /\b(?:total|amount|rate|qty|quantity)\b/i.test(t)) {
    add(bag, 'SUPPLIER_TAX_INVOICE', 4, 'body: invoice with priced lines');
  }
  body(
    'DELIVERY_NOTE',
    /\bdelivered\s+to\b|\bgoods\s+delivered\b|\breceived\s+in\s+good\b|\bdelivery\s+advice\b|\bdispatch\s+document\b|\bgoods\s+despatched\b/,
    3,
    'body: delivery language',
  );
  body('PACKING_LIST', /\bpacking\s*list\b|\bpackages?\s*:/, 3, 'body: packing');
  body('GOODS_RECEIPT_DOCUMENT', /\bgoods\s+received\b|\bgrn\s*(no|number|#)\b/, 3, 'body: GRN');
  body('PURCHASE_ORDER', /\bpurchase\s*order\b|\border\s*(no|number|#)\b/, 2, 'body: purchase order');
  body(
    'SUPPLIER_QUOTATION',
    /\bquotation\b|\bquote\s*(no|number|#)\b|\bvalidity\b.{0,40}\bdays\b/,
    3,
    'body: quotation',
  );
  body('SUPPLIER_PRICE_LIST', /\bprice\s*list\b/, 3, 'body: price list');
  body('PRODUCT_CATALOGUE', /\bcatalog(ue)?\b/, 2, 'body: catalogue');
  body('STOCK_LIST', /\bstock\s*on\s*hand\b|\bon[\s-]?hand\s*qty\b/, 3, 'body: stock list');
  body('PRODUCT_LABEL', /\bbatch\s*(no|number|#)\b.*\bexp|\blot\s*(no|number)\b/i, 3, 'body: label markings');
  body(
    'CUSTOMER_PURCHASE_ORDER',
    /\bplease\s+supply\b|\bwe\s+hereby\s+order\b/,
    3,
    'body: customer order language',
  );

  if (input.hasInvoiceNumber) add(bag, 'SUPPLIER_TAX_INVOICE', 2, 'extracted invoice #');
  if (input.hasDeliveryReference) add(bag, 'DELIVERY_NOTE', 1, 'extracted delivery ref');
  if (input.hasPurchaseOrderReference) add(bag, 'PURCHASE_ORDER', 1, 'extracted PO ref');
  if (input.hasGrandTotal) {
    add(bag, 'SUPPLIER_TAX_INVOICE', 2, 'grand total present');
    add(bag, 'COMMERCIAL_INVOICE', 1, 'grand total present');
    add(bag, 'PROFORMA_INVOICE', 1, 'grand total present');
    add(bag, 'SUPPLIER_CREDIT_NOTE', 1, 'grand total present');
  }
  if (input.hasLineAmounts) {
    add(bag, 'SUPPLIER_TAX_INVOICE', 2, 'priced line items');
    add(bag, 'SUPPLIER_QUOTATION', 1, 'priced line items');
  }
  if (input.hasLineQuantities && !input.hasLineAmounts) {
    add(bag, 'DELIVERY_NOTE', 3, 'qty lines without prices');
    add(bag, 'PACKING_LIST', 3, 'qty lines without prices');
    add(bag, 'GOODS_RECEIPT_DOCUMENT', 2, 'qty lines without prices');
  }

  const inv = bag.get('SUPPLIER_TAX_INVOICE')?.score ?? 0;
  const dn = bag.get('DELIVERY_NOTE')?.score ?? 0;
  if (inv >= 8 && dn > 0 && dn <= inv) {
    add(bag, 'SUPPLIER_TAX_INVOICE', 3, 'invoice title outranks DN form field');
  }

  const ranked: ClassifyScore[] = [...bag.entries()]
    .map(([classification, v]) => ({ classification, score: v.score, reasons: v.reasons }))
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  if (!best || best.score < 4) {
    return {
      classification: 'UNKNOWN',
      confidence: 0.15,
      scores: ranked,
      reasons: ['No strong document-type signal — confirm the type'],
    };
  }

  const second = ranked[1]?.score ?? 0;
  const margin = best.score - second;
  const titleWon = best.reasons.some((r) => r.startsWith('title:'));
  if (!titleWon && margin < 2) {
    const alt = ranked[1]?.classification;
    return {
      classification: 'UNKNOWN',
      confidence: 0.28,
      scores: ranked.slice(0, 6),
      reasons: [
        `Uncertain type${alt ? ` (${best.classification} vs ${alt})` : ''} — confirm in review`,
        ...best.reasons,
      ],
    };
  }

  const confidence = Math.min(0.95, 0.45 + best.score / 30 + Math.min(margin, 8) / 20);

  return {
    classification: best.classification,
    confidence: Number(confidence.toFixed(2)),
    scores: ranked.slice(0, 6),
    reasons: best.reasons,
  };
}
