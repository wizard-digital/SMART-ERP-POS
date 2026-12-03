# PROOF — History profile (Phase F)

history_profile DEFAULT RETAIL; DISTRIBUTION hides Sale; one ledger; Movement History + Product History + API mask; GOODS_ISSUE in product history when disbursements on

Proven at: 2026-12-03T04:43:24.988Z

- PASS `SQL_DEFAULT_RETAIL`: 650 history_profile DEFAULT RETAIL
- PASS `SCHEMA_VERSION_650`: CURRENT_SCHEMA_VERSION >= 650 (history profile landed)
- PASS `POSTCONDITION`: migration postcondition registered
- PASS `DEFAULT_RETAIL`: default RETAIL with sales visible
- PASS `DISTRIBUTION_MASK`: DISTRIBUTION hides Sale; shows disbursement
- PASS `ONE_LEDGER_SSOT`: SSOT documents one ledger
- PASS `TYPES_REPO`: DTO + PATCH column
- PASS `SERVICE_VALIDATE`: server validates profile; clears families on preset
- PASS `SETTINGS_UI`: settings panel under inventory/warehouse
- PASS `MOVEMENTS_UI`: Movement History filters by profile
- PASS `PRODUCT_HISTORY_UI`: Product History filters by profile
- PASS `SERVER_HISTORY_MASK`: API product history respects profile; GOODS_ISSUE; enum↔text cast safe
- PASS `PRODUCT_HISTORY_TYPE_SSOT`: HTTP type filter uses ProductHistoryTypeEnum SSOT (not a stale short enum)
