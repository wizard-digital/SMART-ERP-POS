# PROOF — Document Intelligence expiry auto-pick (trackExpiry)

**Verdict: PASS**

When a catalogue product has **Track expiry** ticked (or Add Product is prefilled because the document already shows expiry), the system picks a usable DAY expiry from the document so the operator does not re-enter it on review or draft GR.

## Proven

| Check | Result |
|-------|--------|
| Tabular CSV Expiry → `expiryDate` DAY ISO via `materializeProposedLotDates` | PASS |
| `pickDocumentExpiryWhenProductTracksExpiry` only when `trackExpiry` + DAY | PASS |
| Add Product `suggestedTrackExpiry` when document has expiry | PASS |
| Jest suites (commercial + lotReviewUi + tabular) | 17/17 passed |

## Artifact

`PROOF_GATES_ARTIFACTS/docint-expiry-autopick-jest.json`
