# P0 Forensic Fix — Image PDF OCR / Table / Classification

Fixture: `PROOF_GATES_ARTIFACTS/docint-whatsapp/image to PDF.pdf` (2 pages, photographed supplier invoice).

## Forensic root cause (why 1 product line)

| Stage | Before | Failure |
| --- | --- | --- |
| A–C PDF render + OCR | 2 pages OCR’d | Usable OCR text with money/Batch/Expiry tokens |
| E–F Table/line parse | Photo parser recovered many rows | Best-of pick sometimes collapsed; hybrid **re-OCR’d** pages |
| G–H Lot association | `meanOcrConfidence < 40` | Marked lots `UNREADABLE` and **cleared expiry** per line |
| I Classification | Structure present | Lost when only 1 garbage line remained |
| J UI | — | Repeated “Photograph looks low-confidence…” dozens of times |

Exact prior evidence (`extract-after.json`): `lineCount: 1`, `type: UNKNOWN`, warning “Visual lot OCR associated batch/expiry on **0 of 1** product line(s)”.

## Fixes (reuse existing OCR / PDF / DocInt infrastructure)

1. **No redundant re-scan** — when full-page OCR already ran, hybrid reuses that text (`reusePageOcrText`).
2. **Field-level confidence** — low page OCR confidence flags `NEEDS_CONFIRMATION`; does **not** wipe batch/expiry or discard sibling product lines.
3. **Table survival** — secondary OCR with fewer rows cannot collapse a fuller product table.
4. **Preprocess variants** — ink-mark suppress + contrast vs raw; pick by invoice score (source image preserved).
5. **Warning aggregation** — one status summary; internal OCR chatter dropped.
6. **Classification** — supplier invoice from batch/expiry goods table + priced lines (no hard-coded supplier layout).
7. **Invoice #** — reject non-digit OCR garbage (e.g. `raed`).

## After evidence (`extract-live.json`)

| Metric | Before | After |
| --- | --- | --- |
| Pages | 2 | 2 |
| Product lines | **1** | **37** |
| Document type | UNKNOWN | **SUPPLIER_TAX_INVOICE** (95%) |
| Lines with batch/expiry | 0 | 5 (others flagged for confirm — not invented) |
| Warning spam | ~35× low-confidence | **1** summary + 6 detail lines |
| Re-scan | Double OCR | “from existing page OCR (**no re-scan**)” |

Example summary warning:

`Some fields need review. 2 pages processed; 37 product lines extracted; 5 with batch/expiry; 2 batch/expiry values need confirmation.`

## Tests run

```text
npm run typecheck  (pass)
imagePdf.integrity.test.ts  (pass, live OCR)
docIntWarningAggregate.unit.test.ts  (pass)
photoInvoiceParsers.unit.test.ts  (pass)
documentIntelligence.lotExtract.forensic.test.ts  (pass)
```

## Honest residual

On-host tesseract on this shadowed WhatsApp photo still mangles many product **names**; commercial amounts and table structure are recovered. Uncertain names/lots stay in review with evidence — values are not invented. Digital/clean OCR fixtures continue to extract Flagyl / Melmet / Benylin correctly via the photo invoice parser contract test.

## Not done (per authorisation)

No commit, push, or deploy.
