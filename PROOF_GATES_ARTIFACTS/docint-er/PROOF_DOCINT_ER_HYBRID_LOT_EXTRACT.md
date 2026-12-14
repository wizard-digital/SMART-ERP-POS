# P0 — Document Intelligence hybrid Batch / Mfg / Expiry (er.pdf)

## Root cause

Failing stage: **hybrid OCR never ran**, not the lot parser itself.

1. **Embedded PDF text** (pdf-parse) contains product names, qty, rates, and Tally `: CODE` batch tokens (e.g. `Ar25115`), but **does not contain** the printable `Batch :` / `Mfg Dt. :` / `Expiry :` labels or expiry calendar values (`30-Sep-2028` = 0 hits).
2. **`pdfEmbeddedTextProvider` only invoked OCR when embedded text was empty.** Partial selectable text skipped visual recognition, so Mfg/Expiry never appeared.
3. **Fragmented Tally parser** required a standalone SL number; after item 9, continued pages often lose SL in the text stream → only ~9 lines until fixed.
4. **`attachTallyCodeExpiryLots` stripped** `: CODE` when used as batch without expiry (treated as SKU echo).
5. **UI** cleared batch when it equalled `supplierProductCode`, even when the token was the document batch.

## Extraction method (after fix)

1. Embedded text → commercial lines (qty / UoM / unit cost / line total).
2. If Batch/Mfg/Expiry labels are missing or most lines lack usable expiry → **rasterize pages** (`pdfjs-dist` + `@napi-rs/canvas`) → **existing `localOcr`** (tesseract.js / CLI) on PNG page images.
3. Parse OCR `Batch` / `Mfg Dt.` / `Expiry` and **associate by description / batch / SL** (no sequential expiry assignment).
4. Merge onto embedded commercial lines without inventing dates or posting stock.

Provider version: `pdf-embedded-text` **1.5.0**.

## Before / after (er.pdf)

| Line | Before | After |
|------|--------|-------|
| Artefan 24s | code `Ar25115`, no lots; UI “No usable expiry…” | Batch `Ar25115`, Mfg `2026-11-25`, Exp `2028-09-30` |
| Ecorin 75mg 100s | code `04012019`, no lots | Batch `04012019`, Mfg `2026-11-25`, Exp `2028-03-31` |
| Bisoprolol 5mg 28s | code `Rk0480`, no lots | Batch `Rk0480`, Mfg `2026-11-25`, Exp `2031-04-30` |
| Rosuvastatin Crestor (p15) | often missing line | Batch `Sy173`, Mfg `2026-11-25`, Exp `2028-08-31` |
| Line count | ~9 | **83 / 83** with lot association |

Evidence: `extract-after.json`, `page-1-ocr.txt`, `page-15-ocr.txt`, `hybrid-jest.out.txt`.

## Tests

```text
node --experimental-vm-modules ./node_modules/jest/bin/jest.js \
  src/modules/document-intelligence/extraction/hybridPdfLotEnrichment.er.integrity.test.ts \
  --forceExit --runInBand
```

Also passed: expiry autopick, lot forensic, lot review UI, Tally provider.

## Remaining limitations

- Full 15-page OCR adds ~1–2 minutes per extract (on-host only).
- OCR may garble rare glyphs (`25Nov-2026` without hyphen) — date normalizer accepts those variants.
- Label photo remains an **optional** fallback when OCR confidence is low or a field is unreadable.
- No production deploy / commit in this change set unless authorised.
