/**
 * P0 regression — Pharmacure 15-page er.pdf Batch / Mfg / Expiry hybrid extraction.
 * Fixture: PROOF_GATES_ARTIFACTS/docint-er/er.pdf (supplier invoice, not public product packaging).
 */
process.env.DOCINT_PAGE_OCR = '1';

import { describe, expect, it } from '@jest/globals';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import {
  associateOcrLotsToProductLines,
  embeddedTextHasLotLabels,
  linesNeedLotEnrichment,
} from './hybridPdfLotEnrichment.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { applyProposedLotsToLines } from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import { emptyProposedLot } from '../../../../../shared/domain/documentIntelligenceLotSsot.js';

const here = dirname(fileURLToPath(import.meta.url));
const erPdf = resolve(here, '../../../../../PROOF_GATES_ARTIFACTS/docint-er/er.pdf');
const outJson = resolve(here, '../../../../../PROOF_GATES_ARTIFACTS/docint-er/extract-after.json');

function findLine(
  lines: Array<{ description?: string | null; proposedLots?: Array<Record<string, unknown>> }>,
  re: RegExp,
) {
  return lines.find((l) => re.test(String(l.description || '')));
}

function lotOf(line: { proposedLots?: Array<Record<string, unknown>> } | undefined) {
  return line?.proposedLots?.[0] as
    | {
        batchNumber?: string | null;
        expiryDate?: string | null;
        manufacturingDate?: string | null;
        originalExpiryText?: string | null;
        originalMfgText?: string | null;
      }
    | undefined;
}

describe('hybrid PDF lot enrichment — er.pdf Pharmacure', () => {
  it('associates OCR lot blocks to product lines by description/batch (no sequential drift)', () => {
    const embedded = [
      {
        sourceLineNumber: 1,
        description: 'Artefan 24s',
        quantity: 20,
        uom: 'Pkt',
        unitPrice: 2000,
        lineTotal: 40000,
        supplierProductCode: 'Ar25115',
      },
      {
        sourceLineNumber: 2,
        description: 'Ecorin 75mg 100s',
        quantity: 10,
        uom: 'Pkt',
        unitPrice: 11000,
        lineTotal: 110000,
        supplierProductCode: '04012019',
      },
    ];
    const ocr = [
      {
        sourceLineNumber: 1,
        description: 'Artefan 24s',
        proposedLots: [
          emptyProposedLot({
            batchNumber: 'Ar25115',
            originalExpiryText: '30-Sep-2028',
            originalMfgText: '25-Nov-2026',
            expiryDate: '2028-09-30',
            manufacturingDate: '2026-11-25',
            expiryPrecision: 'DAY',
            reviewStatus: 'EXTRACTED',
          }),
        ],
      },
      {
        sourceLineNumber: 2,
        description: 'Ecorin 75mg 100s',
        proposedLots: [
          emptyProposedLot({
            batchNumber: '04012019',
            originalExpiryText: '31-Mar-2028',
            originalMfgText: '25-Nov-2026',
            expiryDate: '2028-03-31',
            manufacturingDate: '2026-11-25',
            expiryPrecision: 'DAY',
            reviewStatus: 'EXTRACTED',
          }),
        ],
      },
    ];
    const merged = associateOcrLotsToProductLines(embedded, ocr);
    expect(lotOf(merged[0])?.batchNumber).toBe('Ar25115');
    expect(lotOf(merged[0])?.expiryDate).toBe('2028-09-30');
    expect(lotOf(merged[0])?.manufacturingDate).toBe('2026-11-25');
    expect(lotOf(merged[1])?.batchNumber).toBe('04012019');
    expect(lotOf(merged[1])?.expiryDate).toBe('2028-03-31');
    // No cross-association
    expect(lotOf(merged[0])?.expiryDate).not.toBe(lotOf(merged[1])?.expiryDate);
  });

  // Missing fixture is reported as skipped, never as a pass.
  (existsSync(erPdf) ? it : it.skip)(
    'extracts Artefan / Ecorin / Bisoprolol / Rosuvastatin batch+mfg+expiry from er.pdf via hybrid OCR',
    async () => {
      const buffer = readFileSync(erPdf);
      const result = await pdfEmbeddedTextProvider.extract({
        buffer,
        detectedMimeType: 'application/pdf',
        originalFilename: 'er.pdf',
        kind: 'pdf',
      });

      expect(result.pageCount).toBe(15);
      expect(result.lines.length).toBeGreaterThanOrEqual(20);

      const artefan = findLine(result.lines, /artefan\s*24s/i);
      const ecorin = findLine(result.lines, /ecorin\s*75mg/i);
      const biso = findLine(result.lines, /bisoprolol\s*5mg/i);
      const rosu = findLine(result.lines, /rosuvastatin\s*20mg\s*crestor/i);

      expect(artefan).toBeTruthy();
      expect(ecorin).toBeTruthy();
      expect(biso).toBeTruthy();
      expect(rosu).toBeTruthy();

      expect(lotOf(artefan)?.batchNumber).toMatch(/Ar25115/i);
      expect(lotOf(artefan)?.expiryDate).toBe('2028-09-30');
      expect(lotOf(artefan)?.manufacturingDate).toBe('2026-11-25');

      expect(lotOf(ecorin)?.batchNumber).toMatch(/04012019/);
      expect(lotOf(ecorin)?.expiryDate).toBe('2028-03-31');
      expect(lotOf(ecorin)?.manufacturingDate).toBe('2026-11-25');

      expect(lotOf(biso)?.batchNumber).toMatch(/Rk0480/i);
      expect(lotOf(biso)?.expiryDate).toBe('2031-04-30');
      expect(lotOf(biso)?.manufacturingDate).toBe('2026-11-25');

      expect(lotOf(rosu)?.batchNumber).toMatch(/Sy173/i);
      expect(lotOf(rosu)?.expiryDate).toBe('2028-08-31');
      expect(lotOf(rosu)?.manufacturingDate).toBe('2026-11-25');

      // Commercial fields preserved (Artefan qty/cost)
      expect(artefan?.quantity).toBe(20);
      expect(artefan?.unitPrice).toBe(2000);
      expect(artefan?.lineTotal).toBe(40000);
      expect(artefan?.uom).toMatch(/pkt/i);

      // Mfg not confused with expiry
      expect(lotOf(artefan)?.manufacturingDate).not.toBe(lotOf(artefan)?.expiryDate);

      // No duplicate batches on Artefan
      expect((artefan?.proposedLots ?? []).filter((p) => p.batchNumber).length).toBeLessThanOrEqual(1);

      // Whole invoice: 83 printed lines (3 recovered from page OCR where the text layer missed them),
      // each with exactly its own batch and a real expiry. Stener and Flucamox print no Mfg line.
      expect(result.lines).toHaveLength(83);
      // Line identity: one unique positive number per line (matching / draft PO / GR key on it).
      const lineNumbers = result.lines.map((l) => l.sourceLineNumber);
      expect(lineNumbers.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
      expect(new Set(lineNumbers).size).toBe(83);
      const noMfgPrinted = /stener 300mg|flucamox caps/i;
      const batchOwner = new Map<string, string>();
      for (const line of result.lines) {
        const label = String(line.description);
        const lots = line.proposedLots ?? [];
        expect({ label, lots: lots.length }).toEqual({ label, lots: 1 });
        const lot = lots[0];
        if (line.supplierProductCode) {
          expect({ label, batch: lot.batchNumber?.toLowerCase() }).toEqual({
            label,
            batch: line.supplierProductCode.toLowerCase(),
          });
        }
        expect({ label, expiry: /^\d{4}-\d{2}-\d{2}$/.test(lot.expiryDate ?? '') }).toEqual({ label, expiry: true });
        expect({ label, mfg: Boolean(lot.manufacturingDate) }).toEqual({ label, mfg: !noMfgPrinted.test(label) });
        if (lot.manufacturingDate) expect({ label, order: lot.expiryDate! > lot.manufacturingDate }).toEqual({ label, order: true });
        expect({ label, lotQty: lot.quantity }).toEqual({ label, lotQty: line.quantity });
        expect({ label, money: Math.abs(line.quantity! * line.unitPrice! - line.lineTotal!) < 0.01 }).toEqual({
          label,
          money: true,
        });
        const key = String(lot.batchNumber).toLowerCase();
        expect({ batch: key, alsoOn: batchOwner.get(key) }).toEqual({ batch: key, alsoOn: undefined });
        batchOwner.set(key, label);
      }
      const recovered = (re: RegExp) => {
        const line = findLine(result.lines, re);
        const lot = lotOf(line);
        return [line?.sourceLineNumber, line?.quantity, line?.unitPrice, line?.lineTotal, lot?.batchNumber, lot?.manufacturingDate, lot?.expiryDate];
      };
      // Recovered rows take the next free numbers after the text layer's 1..80.
      expect(recovered(/myo .*chiro/i)).toEqual([81, 1, 140000, 140000, '26051234', '2026-11-25', '2029-05-31']);
      expect(recovered(/artesunate 60mg/i)).toEqual([82, 25, 3000, 75000, '0cd066', '2026-11-25', '2028-03-31']);
      expect(recovered(/artesunate 30mg/i)).toEqual([83, 30, 3000, 90000, 'Ip25197', '2026-11-25', '2028-07-31']);
      expect(lotOf(findLine(result.lines, /ablept 300mg/i))?.batchNumber).toBe('Gcdh0061');
      expect(lotOf(findLine(result.lines, /manix caps/i))?.batchNumber).toBe('Wtl5013');
      expect(lotOf(findLine(result.lines, /p-alaxin/i))?.expiryDate).toBe('2029-03-31');
      expect(lotOf(findLine(result.lines, /maxcal tabs/i))?.manufacturingDate).toBe('2026-11-25');

      writeFileSync(
        outJson,
        JSON.stringify(
          {
            pageCount: result.pageCount,
            lineCount: result.lines.length,
            warnings: result.warnings,
            samples: {
              artefan: { description: artefan?.description, lots: artefan?.proposedLots },
              ecorin: { description: ecorin?.description, lots: ecorin?.proposedLots },
              bisoprolol: { description: biso?.description, lots: biso?.proposedLots },
              rosuvastatin: { description: rosu?.description, lots: rosu?.proposedLots },
            },
          },
          null,
          2,
        ),
      );
    },
    1_800_000,
  );

  it('applyProposedLotsToLines parses OCR-style Batch/Mfg/Expiry under product', () => {
    const ocr = `
1 Artefan 24s 20 Pkt 2,000.00 Pkt 40,000.00
Batch : Ar25115 20 Pkt
Mfg Dt. : 25-Nov-2026 Expiry ~~: 30-Sep-2028
2 Ecorin 75mg 100s 10 Pkt 11,000.00 Pkt 110,000.00
Batch : 04012019 10 Pkt
Mfg Dt. : 25-Nov-2026 Expiry : 31-Mar-2028
83 Rosuvastatin 20mg Crestor 28s 1 Bx 55,000.00 Bx 55,000.00
Batch : Sy173 1 Bx
Mfg Dt. : 25-Nov-2026 Expiry — : 31-Aug-2028
`;
    const lines = [
      { sourceLineNumber: 1, description: 'Artefan 24s', quantity: 20, uom: 'Pkt' },
      { sourceLineNumber: 2, description: 'Ecorin 75mg 100s', quantity: 10, uom: 'Pkt' },
      { sourceLineNumber: 83, description: 'Rosuvastatin 20mg Crestor 28s', quantity: 1, uom: 'Bx' },
    ];
    const { lines: loted } = applyProposedLotsToLines(ocr, lines, { preferDmy: true });
    expect(lotOf(loted[0])?.batchNumber).toMatch(/Ar25115/i);
    expect(lotOf(loted[0])?.expiryDate).toBe('2028-09-30');
    expect(lotOf(loted[0])?.manufacturingDate).toBe('2026-11-25');
    expect(lotOf(loted[1])?.batchNumber).toBe('04012019');
    expect(lotOf(loted[1])?.expiryDate).toBe('2028-03-31');
    expect(lotOf(loted[2])?.batchNumber).toMatch(/Sy173/i);
    expect(lotOf(loted[2])?.expiryDate).toBe('2028-08-31');
  });

  it('fragmented embedded parser recovers continued unnumbered lines', () => {
    const text = `
Description of GoodsAmountperRateQuantity
1
Artefan 24s40,000.00
Pkt2,000.00
20 Pkt
:
Ar25115
20 Pkt
::
Nifelat R 20mg 100s79,500.00
Pkt26,500.00
3 Pkt
:
122552
3 Pkt
::
`;
    const fields = parseEmbeddedPdfFields(text, 'er.pdf');
    expect(fields.lines.length).toBeGreaterThanOrEqual(2);
    expect(fields.lines.some((l) => /artefan/i.test(l.description || ''))).toBe(true);
    expect(fields.lines.some((l) => /nifelat/i.test(l.description || ''))).toBe(true);
    expect(embeddedTextHasLotLabels(text)).toBe(false);
    expect(linesNeedLotEnrichment(fields.lines)).toBe(true);
  });
});
