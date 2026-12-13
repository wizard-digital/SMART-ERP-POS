# PROOF — Document Intelligence Image OCR (Live)

**Verdict:** PASS  
**Generated:** 2026-12-13T21:43:04.875Z  
**Elapsed:** 2994 ms  
**Evidence SHA-256:** `2eecb59ce5d4c20dae425300bc2773b6464274c4d98f2f0bcd3f7f9798ef1c14`

## Source image (actual upload)

| Field | Value |
|---|---|
| Path | `SamplePOS.Server/uploads/documents/2026/12/WhatsApp_Image_2026_12_13_at_9_12_35_PM_1797196828677_ff580c5e-7748-4858-9a59-a2320b53cafb.jpeg` |
| Bytes | 53778 |
| SHA-256 | `34f9f00405ef191895a1d2856179e5740178fcb0abd731e34b2a4beb857b307c` |
| Magic | `ffd8ff` (JPEG=true) |
| Detected | jpeg / image/jpeg |

## OCR (localOcr)

| Field | Value |
|---|---|
| Available | true |
| Engine | local-ocr |
| External send | false |
| Recognize ms | 1347 |
| Text chars | 325 |
| Mean confidence | 44 |
| Readable text (≥20 chars) | true |

### Text preview

```
a - Aap yd
«il Credit Note ol —_
D 1-Ju spk dT -
RE
6/0780702082
nd tnd Mol i
EUDICC CREAM (Fusidic Acid, Betamethasone) 15am 210 6,000.00) TO !
| Expiry: 1-Dec de pi
i es 45,000.00 PA 45,000.00
Levitiracetam 500MG 60S EA
2000028 1 PA|42.00000|PA
CT |
Expiry. W-Nov28
| | |
| | |
| |
i
[
r
| UGX 99,000.00
- _ EXAOE
Uganda Si
```

### Warnings

- OCR engine: tesseract.js (image/jpeg)

## Extraction (imageOcrProvider)

| Field | Value |
|---|---|
| Provider | image-ocr@1.1.0 |
| Extract ms | 1137 |
| Type hint | SUPPLIER_CREDIT_NOTE |
| Supplier | — |
| Doc # | — |
| Date | — |
| Currency | UGX |
| Total | — |
| Lines | 0 |

### Lines preview

```json
[]
```

## Lifecycle gates (QUEUED stuck-bug regression)

| Gate | Result |
|---|---|
| canReprocess(QUEUED) | true |
| QUEUED → PROCESSING | true |
| Workbench retry on QUEUED | true |
| Workbench cancel on QUEUED | true |

## Acceptance

- PASS — jpegAcceptedBySignature
- PASS — ocrEngineAvailable
- PASS — ocrReturnedText
- PASS — imageProviderUsed
- PASS — queuedCanEnterProcessing
- PASS — queuedCanRetry
- PASS — noCloudOcr

## Notes

- Runs against the **real uploaded WhatsApp JPEG** under `uploads/documents`.
- OCR is **on-host** (tesseract.js / CLI). No cloud OCR.
- Does **not** create PO, GR, AP, or journals.
