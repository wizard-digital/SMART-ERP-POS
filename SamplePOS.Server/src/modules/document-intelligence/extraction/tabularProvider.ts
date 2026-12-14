import { parse } from 'csv-parse/sync';
import { read, utils } from 'xlsx';
import { classifyDocument } from '../../../../../shared/domain/documentIntelligenceClassifySsot.js';
import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceExtractionResult,
} from '../../../../../shared/domain/documentIntelligenceSsot.js';
import { materializeProposedLotDates } from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import {
  buildProductRegionMeta,
  filterProductLines,
} from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';
import type { DocumentExtractionProvider, ExtractionInput } from './types.js';

const MAX_ROWS = 5000;

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s_\-]+/g, '');
}

const FIELD_ALIASES: Record<string, keyof DocIntelligenceExtractedLine | 'skip'> = {
  sku: 'sku',
  localsku: 'sku',
  code: 'supplierProductCode',
  productcode: 'supplierProductCode',
  supplierproductcode: 'supplierProductCode',
  itemcode: 'supplierProductCode',
  barcode: 'barcode',
  ean: 'barcode',
  description: 'description',
  product: 'description',
  item: 'description',
  name: 'description',
  brand: 'brand',
  packsize: 'packSize',
  pack: 'packSize',
  qty: 'quantity',
  quantity: 'quantity',
  uom: 'uom',
  unit: 'uom',
  unitofmeasure: 'uom',
  unitprice: 'unitPrice',
  price: 'unitPrice',
  discount: 'discount',
  tax: 'taxAmount',
  taxamount: 'taxAmount',
  linetotal: 'lineTotal',
  total: 'lineTotal',
  amount: 'lineTotal',
};

const LOT_HEADER = /^(batch|batchno|batchnumber|lot|lotno|lotnumber|lotcode|expiry|expirydate|exp|usebefore|bestbefore|mfg|mfgdate|manufacturingdate)$/;

function toNumber(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function rowsToLines(
  rows: Record<string, unknown>[],
  providerId: string,
  extractedAt: string,
): { lines: DocIntelligenceExtractedLine[]; warnings: string[] } {
  const warnings: string[] = [];
  if (rows.length > MAX_ROWS) {
    warnings.push(`Row limit exceeded; processing first ${MAX_ROWS} rows`);
  }
  const limited = rows.slice(0, MAX_ROWS);
  const lines: DocIntelligenceExtractedLine[] = limited.map((row, idx) => {
    const lineNo = idx + 1;
    const mapped: DocIntelligenceExtractedLine = {
      sourceLineNumber: lineNo,
      raw: row,
      provenance: [],
    };
    for (const [key, value] of Object.entries(row)) {
      const alias = FIELD_ALIASES[normalizeHeader(key)];
      if (!alias || alias === 'skip') continue;
      switch (alias) {
        case 'quantity':
        case 'unitPrice':
        case 'discount':
        case 'taxAmount':
        case 'lineTotal': {
          const n = toNumber(value);
          mapped[alias] = n;
          mapped.provenance!.push({
            providerId,
            providerVersion: '1.1.0',
            extractedAt,
            fieldPath: `lines.${idx}.${alias}`,
            fieldConfidence: n == null ? 0.2 : 0.9,
            validationStatus: n == null ? 'WARNED' : 'EXTRACTED',
          });
          break;
        }
        case 'sku':
        case 'supplierProductCode':
        case 'barcode':
        case 'description':
        case 'brand':
        case 'packSize':
        case 'uom': {
          const s = value == null ? null : String(value).trim();
          mapped[alias] = s;
          mapped.provenance!.push({
            providerId,
            providerVersion: '1.1.0',
            extractedAt,
            fieldPath: `lines.${idx}.${alias}`,
            fieldConfidence: s ? 0.9 : 0.2,
            validationStatus: s ? 'EXTRACTED' : 'MISSING',
          });
          break;
        }
        default:
          break;
      }
    }
    const lotBits: { batch?: string; exp?: string; mfg?: string } = {};
    for (const [key, value] of Object.entries(row)) {
      const h = normalizeHeader(key);
      if (!LOT_HEADER.test(h) || value == null || String(value).trim() === '') continue;
      if (/batch|lot/.test(h)) lotBits.batch = String(value).trim();
      else if (/mfg|manufactur/.test(h)) lotBits.mfg = String(value).trim();
      else lotBits.exp = String(value).trim();
    }
    if (lotBits.batch || lotBits.exp || lotBits.mfg) {
      mapped.proposedLots = [
        materializeProposedLotDates(
          {
            batchNumber: lotBits.batch ?? null,
            manufacturingDate: null,
            expiryDate: null,
            expiryPrecision: 'UNKNOWN',
            originalExpiryText: lotBits.exp ?? null,
            originalMfgText: lotBits.mfg ?? null,
            quantity: mapped.quantity ?? null,
            uom: mapped.uom ?? null,
            sourcePage: 1,
            fieldConfidence: 0.7,
            reviewStatus: 'EXTRACTED',
            flags: [],
          },
          true,
        ),
      ];
    }
    if (!mapped.provenance!.length) {
      mapped.provenance!.push({
        providerId,
        providerVersion: '1.1.0',
        extractedAt,
        fieldPath: `lines.${idx}`,
        fieldConfidence: 0.5,
        validationStatus: 'WARNED',
      });
    }
    return mapped;
  });
  return { lines, warnings };
}

function parseCsv(buffer: Buffer): Record<string, unknown>[] {
  const records = parse(buffer, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
    bom: true,
  }) as Record<string, unknown>[];
  return records;
}

function parseXlsx(buffer: Buffer): Record<string, unknown>[] {
  const workbook = read(buffer, { type: 'buffer', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  return utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
}

export const tabularProvider: DocumentExtractionProvider = {
  id: 'tabular-structured',
  version: '1.0.0',
  supports(input: ExtractionInput): boolean {
    return input.kind === 'csv' || input.kind === 'xlsx';
  },
  async extract(input: ExtractionInput): Promise<DocIntelligenceExtractionResult> {
    const extractedAt = new Date().toISOString();
    const warnings: string[] = [];
    let rows: Record<string, unknown>[] = [];

    try {
      rows = input.kind === 'xlsx' ? parseXlsx(input.buffer) : parseCsv(input.buffer);
    } catch (err) {
      warnings.push(`Tabular parse failed: ${err instanceof Error ? err.message : String(err)}`);
      return {
        providerId: 'tabular-structured',
        providerVersion: '1.0.0',
        extractedAt,
        warnings,
        header: { documentTypeHint: 'UNKNOWN', rawTextPreview: null },
        lines: [],
      };
    }

    const { lines: rawLines, warnings: rowWarnings } = rowsToLines(
      rows,
      'tabular-structured',
      extractedAt,
    );
    warnings.push(...rowWarnings);
    const lines = filterProductLines(rawLines);

    const headerKeys = rows[0] ? Object.keys(rows[0]).join(' ') : '';
    const classified = classifyDocument({
      text: `${input.originalFilename}\n${headerKeys}`,
      filename: input.originalFilename,
      hasLineAmounts: lines.some((l) => l.unitPrice != null || l.lineTotal != null),
      hasLineQuantities: lines.some((l) => l.quantity != null),
      hasGrandTotal: false,
    });

    return {
      providerId: 'tabular-structured',
      providerVersion: '1.0.0',
      extractedAt,
      warnings,
      header: {
        documentTypeHint: classified.classification === 'UNKNOWN' ? 'OTHER' : classified.classification,
        rawTextPreview: rows.length ? JSON.stringify(rows[0]).slice(0, 1000) : null,
        provenance: [
          {
            providerId: 'tabular-structured',
            providerVersion: '1.0.0',
            extractedAt,
            fieldConfidence: 0.9,
          },
        ],
      },
      productRegion: buildProductRegionMeta(rawLines.length - lines.length),
      lines,
    };
  },
};
