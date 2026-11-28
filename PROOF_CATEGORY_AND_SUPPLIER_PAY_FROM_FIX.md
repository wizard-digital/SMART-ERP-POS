# PROOF: Category Create gate + Airtel pay-from (measured SSOT)

**Verdict: PASS** (live DB gates + executed unit tests — not source greps)

## 1. Category "+ Create" must hide when MEDICINE* hits exist

| Gate | Result |
|------|--------|
| `listCategories("medicine")` on `pos_system` | **40 hits** (MEDICINE, MEDICINE (INJ)…) |
| `shouldOfferCreateProductCategory` | **false** |
| Zero-hit nonsense name | Create **true** |
| `CategoryCombobox` calls same SSOT | **yes** |

Artifact: `PROOF_CATEGORY_COMBOBOX_CREATE_GATE_LIVE.json`

SSOT: `shared/utils/productCategoryName.ts` → `shouldOfferCreateProductCategory`

## 2. Airtel must credit MoMo 1040, never Centenary 1031

| Gate | Result |
|------|--------|
| `defaultCreditAccountForMethod(AIRTEL_MONEY)` | **1040** |
| Live henber Centenary book | **1031 HENBER MAWANDA** |
| Client Airtel filter eligible GLs | **["1040"] only** |
| Server resolve AIRTEL + Centenary | **rejected** |
| Server resolve AIRTEL + MoMo | **credits 1040** |

Artifact: `PROOF_SUPPLIER_AIRTEL_PAY_FROM_LIVE.json` (DB: `rehearsal_henber`)

## Reproduce

```bash
cd SamplePOS.Server
npx tsx scripts/proof-category-combobox-create-gate-live.ts
npx tsx scripts/proof-supplier-airtel-pay-from-live.ts

cd ../samplepos.client
npx vitest run src/__tests__/productCategoryComboboxCreateGate.test.ts src/utils/supplierPaymentPayFrom.test.ts
```
