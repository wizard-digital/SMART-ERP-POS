# PROOF — Draft GR uses document cost; expiry only when on document

**Verdict: PASS** (11/11)

## Dental invoice `PP/SAL/014/26` (live extract)
- Line unit prices: 19000 / 19000 / 20000 / 35000 / 35000 — total **354,000**
- Batch codes now extracted: Pe2310m072, Nkoo98, Rfa2459
- **No expiry dates on this invoice** — GR Expiry remains Required for track-expiry products until label photo or manual entry (nothing invented)

## Adapter behaviour proven
- createGR items use **document unitCost** even when PO unitCost differs
- Supplier tax invoice seeds **received qty** from document
- When document has DAY expiry + trackExpiry → expiry seeded; when absent → null

## Existing GR-2026-0028
Re-prepare draft GR from Document Intelligence after this fix (prior draft was seeded from PO cost path / pre-batch extract).
