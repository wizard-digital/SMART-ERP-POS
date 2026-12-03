# PROOF — Business pack (Phase G)

business_pack DEFAULT RETAIL_POS; three packs (Retail/Restaurant/Distribution); provision applies L2/L3 flags + history; Multistore bootstrap when pack requires; plan feature gate; platform UI picker; Settings remain overridable

Proven at: 2026-12-03T04:59:59.477Z

- PASS `SQL_DEFAULT_RETAIL_POS`: 651 business_pack DEFAULT RETAIL_POS
- PASS `SCHEMA_VERSION_651`: CURRENT_SCHEMA_VERSION >= 651
- PASS `POSTCONDITION`: migration postcondition registered
- PASS `DRIFT_ANCHOR`: tenant migration drift asserts 651
- PASS `DEFAULT_RETAIL_POS`: default RETAIL_POS with engines off
- PASS `RESTAURANT_PACK`: RESTAURANT pack enables restaurant mode only
- PASS `DISTRIBUTION_PACK`: DISTRIBUTION: multistore + requisition + internal issue; no restaurant
- PASS `CATALOG_THREE`: three packs exported from capabilities index
- PASS `PLAN_GATE`: Distribution blocked on FREE; allowed when plan has inventory
- PASS `TYPES_REPO`: DTO + CreateTenant + PATCH column
- PASS `PROVISION_APPLY`: provision validates plan, applies pack settings, Multistore bootstrap
- PASS `NO_SECOND_ENGINE`: packs set flags only — no parallel stock/GL path
- PASS `PLATFORM_UI`: platform Create Tenant pack picker
