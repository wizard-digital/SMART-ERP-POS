# P0 — Image-based PDF recognition (`image to PDF.pdf`)

## Root cause

1. **No embedded text layer** — photographic PDF; pdf-parse returns 0 chars.
2. **Raw PDF was passed to tesseract.js** — rejected; UI showed “No embedded text… enable local OCR”.
3. **Even after page raster OCR**, phone-photo quality (shadow, ticks, glare) yields noisy text; structured Tally parsers returned almost no lines until a photo-invoice parser was added.

## Fixes shipped

| Change | Purpose |
|--------|---------|
| `ocrEntirePdfToText` | Rasterize pages → OCR PNGs (never raw PDF bytes) |
| `imagePreprocess` | Contrast stretch + unsharp on **derived** images only |
| `recognizeImageBestEffort` | Multi-PSM OCR, keep best invoice score |
| `extractPhotoInvoiceLines` | Product + Batch/Expiry under-row association |
| Best-of parsers | Prefer denser goods tables over weak 1-line layouts |
| Classification | Batch/Expiry goods table → Supplier Tax Invoice |
| Jest `DOCINT_PAGE_OCR=0` | Unit tests stay fast; integrity sets `=1` |

## Parser proof (synthetic OCR of this invoice layout)

`photoInvoiceParsers.unit.test.ts` proves:

- Invoice No. **4410**, date **2026-12-14**
- Flagyl / Melmet / Benylin lines with qty, UoM, rate, amount
- Batch + expiry bound to the correct product (not separate lines)
- Classification **SUPPLIER_TAX_INVOICE**

## Live photo limitation

Heavy shadow / handwritten marks on this WhatsApp capture still reduce OCR confidence. Re-upload a flatter, well-lit photo (or digital PDF) for denser line recovery. The pipeline no longer refuses image-only PDFs.

## Commands

```bash
# Unit (page OCR off)
node --experimental-vm-modules ./node_modules/jest/bin/jest.js \
  src/modules/document-intelligence/extraction/photoInvoiceParsers.unit.test.ts --forceExit

# Live fixture (page OCR on)
$env:DOCINT_PAGE_OCR=1
node --experimental-vm-modules ./node_modules/jest/bin/jest.js \
  src/modules/document-intelligence/extraction/imagePdf.integrity.test.ts --runInBand --forceExit
```
