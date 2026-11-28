# PROOF: Category Combobox Create Gate (LIVE measured)

- Database: `pos_system`
- Search: `medicine`
- `listCategories` total: **40** (sample: MEDICINE, MEDICINE (INJ) ANALGESIC,ANAET, MEDICINE (INJ) ANALGESICS, MEDICINE (INJ) ANALGESICS, ANA, MEDICINE (INJ) ANALGESICS,ANAE)
- `shouldOfferCreateProductCategory`: **false**
- Verdict: **PASS**

## Gates (repository + SSOT predicate executed — not grepped)
- PASS `G1_MEDICINE_SEARCH_HAS_HITS`: search="medicine" total=40 returned=40
- PASS `G2_CREATE_HIDDEN_WHEN_HITS`: shouldOfferCreateProductCategory=false (must be false; hits=40)
- PASS `G3_PARTIAL_HITS_STILL_HIDE_CREATE`: hasPartialFamily=true; offerCreate=false
- PASS `G4_ZERO_HITS_OFFERS_CREATE`: nonsense=ZZZ_PROOF_NO_CAT_1795843337404 total=0 offerCreate=true
- PASS `G5_LOADING_HIDES_CREATE`: isLoading=true → Create hidden even with empty hits
- PASS `G6_UI_CALLS_SAME_SSOT`: CategoryCombobox showCreateOption=shouldOfferCreateProductCategory(…)=true

SSOT: `shared/utils/productCategoryName.ts → shouldOfferCreateProductCategory`
UI: `CategoryCombobox` calls the same function.