/**
 * Invoices printed by this ERP (documents/bodies/invoiceBody.ts).
 * Each printed cell is a separate text row: # | Description | Qty | Unit Price | Total.
 */
import type { DocIntelligenceExtractedLine } from '../../../../../shared/domain/documentIntelligenceSsot.js';

export const APP_INVOICE_LAYOUT = 'app-invoice';

const CURRENCIES: Record<string, string> = {
  UGX: 'UGX', USD: 'USD', $: 'USD', EUR: 'EUR', '€': 'EUR',
  GBP: 'GBP', '£': 'GBP', KES: 'KES', KSh: 'KES',
};
const MONEY = /^(-)?(UGX|USD|EUR|GBP|KES|KSh)\s+(-?\d[\d.,]*)$|^(-)?([$€£])\s*(-?\d[\d.,]*)$/;
const FOOTER = /^INVOICE\s+(.+?)\s+[•·]\s+Page\s+\d+\s+of\s+\d+$/i;
const COLUMNS = ['#', 'DESCRIPTION', 'QTY', 'UNIT PRICE', 'TOTAL'];

type MoneyValue = { value: number; currency: string };

function money(row: string | undefined): MoneyValue | null {
  if (!row) return null;
  const m = row.match(MONEY);
  if (!m) return null;
  const symbol = m[2] ?? m[5]!;
  let digits = m[3] ?? m[6]!;
  digits = symbol === 'EUR' || symbol === '€'
    ? digits.replace(/\./g, '').replace(',', '.')
    : digits.replace(/,/g, '');
  const value = Number(digits) * ((m[1] ?? m[4]) ? -1 : 1);
  return Number.isFinite(value) ? { value, currency: CURRENCIES[symbol]! } : null;
}

function headerLength(rows: string[], i: number): number {
  let joined = '';
  for (let k = 0; k < COLUMNS.length && i + k < rows.length; k++) {
    joined += (k ? ' ' : '') + rows[i + k]!.toUpperCase();
    if (joined.replace(/\s+/g, ' ') === COLUMNS.join(' ')) return k + 1;
  }
  return 0;
}

type DateValue = { iso: string | null; original: string | null; ambiguous: boolean };

/** invoiceBody.ts prints dates with en-US: month/day/year. */
function appDate(raw: string | undefined): DateValue {
  if (!raw || raw === '—') return { iso: null, original: null, ambiguous: false };
  const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    const iso = `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
    const d = new Date(`${iso}T00:00:00Z`);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso) {
      return { iso, original: raw, ambiguous: false };
    }
  }
  return { iso: null, original: raw, ambiguous: true };
}

export interface AppInvoice {
  supplierName: string | null;
  customerName: string | null;
  externalDocumentNumber: string;
  documentDate: DateValue;
  dueDate: DateValue;
  currency: string | null;
  subtotal: number | null;
  total: number | null;
  taxTotal: number | null;
  amountPaid: number | null;
  outstandingBalance: number | null;
  paymentStatus: string | null;
  lines: DocIntelligenceExtractedLine[];
  warnings: string[];
}

export function isAppInvoiceLines(lines: ReadonlyArray<Pick<DocIntelligenceExtractedLine, 'raw'>> | null | undefined): boolean {
  return Boolean(lines?.length && lines.every((l) => l.raw?.layout === APP_INVOICE_LAYOUT));
}

export function parseAppInvoice(text: string): AppInvoice | null {
  const rows = text.split(/\r?\n|\f/).map((r) => r.trim()).filter(Boolean);
  const items = rows.findIndex((r) => r.toUpperCase() === 'ITEMS');
  if (items < 0) return null;
  const firstHeader = headerLength(rows, items + 1);
  if (!firstHeader) return null;

  const head = rows.slice(0, items);
  const bill = head.findIndex((r) => r.toUpperCase() === 'BILL TO');
  if (bill < 0) return null;
  const title = head.findIndex((r, i) => i < bill && r.toUpperCase() === 'INVOICE');
  if (title < 0) return null;
  const number = head[title + 1];
  if (!number || title + 1 >= bill) return null;

  const footer = rows.map((r) => r.match(FOOTER)).find((m) => m && m[1] === number);
  const issueIndex = head.findIndex((r, i) => i > bill && /^Issue Date$/i.test(r));
  if (!footer || issueIndex < 0) return null;

  const headValue = (label: string): string | undefined => {
    const i = head.findIndex((r, k) => k > bill && r.toLowerCase() === label.toLowerCase());
    return i >= 0 ? head[i + 1] : undefined;
  };

  let supplierParts = head.slice(0, title).filter((r) => !/^(?:DRAFT|VOID)$/.test(r));
  // Receipt-size documents print the company contact lines between the name and the title.
  const receipt = head[0] !== undefined && supplierParts.length > 1 &&
    supplierParts.slice(1).some((r) => /@/.test(r));
  if (receipt) supplierParts = supplierParts.slice(0, 1);

  const customerRaw = head[bill + 1];
  const customerName =
    customerRaw && !/^(?:—|Issue Date|Quotation Number|Due Date|Status|Amount Due|Reference)$/i.test(customerRaw)
      ? customerRaw
      : null;

  const lines: DocIntelligenceExtractedLine[] = [];
  const warnings: string[] = [];
  let cell: string[] = [];
  let currency: string | null = null;
  let i = items + 1 + firstHeader;

  for (; i < rows.length; i++) {
    const row = rows[i]!;
    const f = row.match(FOOTER);
    if (f && f[1] === number) {
      // Anything between the last completed row and the page footer is the page's footer text.
      cell = [];
      continue;
    }
    const repeated = headerLength(rows, i);
    if (repeated) {
      // A watermark is drawn when a continuation page is added, before its repeated header.
      if (cell.length === 1 && /^(?:DRAFT|VOID)$/.test(cell[0]!)) cell = [];
      i += repeated - 1;
      continue;
    }
    if (cell.length === 0 && /^(?:Subtotal|Total)$/i.test(row) && money(rows[i + 1])) break;
    if (cell.length === 0 && /^(?:DRAFT|VOID)$/.test(row) && /^(?:Subtotal|Total)$/i.test(rows[i + 1] ?? '')) continue;

    cell.push(row);
    const n = cell.length;
    if (n < 5) continue;
    const price = money(cell[n - 2]);
    const amount = money(cell[n - 1]);
    if (!price || !amount) continue;
    const qty = cell[n - 3]!.match(/^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?:\s+(.+))?$/i);
    if (!qty) continue;

    const code = cell[0]!;
    const description = cell.slice(1, n - 3).join(' ').replace(/\s+/g, ' ').trim();
    const lineNumber = lines.length + 1;
    const truncated = /(?:…|\.\.\.)$/.test(code);
    // Without a product code the first column prints the row number.
    const printedRowNumber = /^\d+$/.test(code) && Number(code) === lineNumber;
    const sku = !truncated && !printedRowNumber && code !== '—' ? code : null;
    currency ??= price.currency;
    lines.push({
      sourceLineNumber: lineNumber,
      description,
      ...(sku ? { sku } : {}),
      quantity: Number(qty[1]),
      uom: qty[2]?.trim() || null,
      unitPrice: price.value,
      lineTotal: amount.value,
      raw: {
        layout: APP_INVOICE_LAYOUT,
        source: cell.join(' | '),
        printedCode: code,
        printedCodeTruncated: truncated,
      },
    });
    cell = [];
  }

  if (cell.length) {
    warnings.push(`Some invoice item text could not be read: ${cell.join(' | ')}. Check the items against the document.`);
  }

  const summary = new Map<string, MoneyValue>();
  for (; i < rows.length; i++) {
    const row = rows[i]!;
    if (/^(?:AMOUNT IN WORDS|PAYMENTS RECEIVED|PAYMENT INSTRUCTIONS|NOTES|AUTHORISATION|TERMS & CONDITIONS)$/i.test(row)) break;
    const value = money(rows[i + 1]);
    if (value && /^(?:Subtotal|Discount|Tax|Total|Amount Paid|Amount Due)$/i.test(row)) {
      const key = row.toLowerCase();
      if (!summary.has(key)) summary.set(key, value);
      i++;
    }
  }

  const status = headValue('Status')?.toUpperCase().replace(/[\s-]+/g, '_') ?? null;
  const paymentStatus =
    status === 'CREDIT_SALE' || status === 'UNPAID' ? 'UNPAID'
      : status === 'PAID' ? 'PAID'
        : status === 'PARTIALLY_PAID' || status === 'PARTIAL' ? 'PARTIALLY_PAID'
          : status === 'OVERDUE' ? 'OVERDUE'
            : null;

  return {
    supplierName: supplierParts.join(' ').trim() || null,
    customerName,
    externalDocumentNumber: number,
    documentDate: appDate(headValue('Issue Date')),
    dueDate: appDate(headValue('Due Date')),
    currency: currency ?? summary.get('total')?.currency ?? null,
    subtotal: summary.get('subtotal')?.value ?? null,
    total: summary.get('total')?.value ?? null,
    taxTotal: summary.get('tax')?.value ?? null,
    amountPaid: summary.get('amount paid')?.value ?? null,
    outstandingBalance: summary.get('amount due')?.value ?? headValueMoney(headValue('Amount Due')),
    paymentStatus,
    lines,
    warnings,
  };
}

function headValueMoney(raw: string | undefined): number | null {
  return money(raw)?.value ?? null;
}
