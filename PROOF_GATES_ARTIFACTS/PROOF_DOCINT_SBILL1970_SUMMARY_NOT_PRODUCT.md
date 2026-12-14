# P0 — SBILL-2026-1970: financial summary must not become products

## Root cause

1. **pdf-parse** concatenates summary labels with currency: `SubtotalUGX 129,000.00`, `Balance DueUGX 129,000.00`.
2. Photo / goods parsers treated those strings as product descriptions (money present; `Subtotal` ≠ `^total`).
3. Provider **score preferred pdf-parse** over stream salvage when line counts tied — salvage already had the correct 3 goods lines.
4. Bare column header `TOTAL` was briefly treated as a summary break (fixed: require currency/amount for ambiguous `Total`/`Balance`/`Paid`).

## Fix (semantic, not supplier-hardcoded)

| Area | Change |
| --- | --- |
| SSOT | `shared/domain/documentIntelligenceSummarySsot.ts` — region recognition + `filterProductLines` + `DOCINT_PRODUCT_REGION_REVISION` heal |
| Parsers | Native ERP / Tally / photo / generic — stop/skip summary; never emit as products |
| Providers | PDF / image / tabular / layout stamp `productRegion` via sanitize; no summary in lines |
| Service | `sanitizeExtractionProductLines` on extract; durable heal on `get`, rematch, select supplier, draft PO, draft GR |
| Matching | `filterProductLines` before catalogue match |
| Adapter | Draft PO skips financial-summary candidates even if matching still carries them |
| Provider | Prefer salvage on score ties; score by qty/money quality |
| Money labels | `extractLabeledMoney` / `extractGrandTotal` accept glued `SubtotalUGX` / `TotalUGX` |
| UI | Hide residual summary via `isFinancialSummaryProductCandidate` (SSOT) |

Financial summary stays on header: subtotal / total / amount paid / balance due.
Stale staging extracts are re-sanitised once when revision bumps — no drift.

## Before → After (live PDF)

**Before:** 6 lines including `SubtotalUGX`, `Balance DueUGX`, `Balance UGX` at 129,000; line sum 516,000 vs total 129,000.

**After** (`docint-sbill1970-after.json`):

| # | Product | Qty | UoM | Unit | Line |
| --- | --- | --- | --- | --- | --- |
| 1 | Panadol Cold and Flue tabs | 48 | EA | 625 | 30,000 |
| 2 | KY Jelly 50g | 3 | EA | 5,000 | 15,000 |
| 3 | Epicephin 2g | 4 | EA | 21,000 | 84,000 |

- Product lines: **3**
- Subtotal / Total / Balance due: **129,000**
- Amount paid: **0**
- No `SubtotalUGX` / `Balance DueUGX` products

## Tests

- `pdfEmbeddedTextProvider.sbill1970.unit.test.ts` (glued text + spaced + live PDF)
- `documentIntelligenceSummarySsot.unit.test.ts` (filter + durable heal + revision stamp + matching prune)
- Draft PO/GR adapter unit tests + Increment 1 evidence
- Parser / photo / lot-heal unit suites
- Server + client `tsc --noEmit` clean

## Production-ready gate

- SSOT single source for product-vs-summary; revision heal prevents stale staging drift
- Adapters cannot seed inventory from summary chrome
- No inventing values; financial totals stay on header

No commit / push / deploy until explicitly authorised.
