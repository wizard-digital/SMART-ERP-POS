# PROOF — Internal issue engine (Phase E)

internal_issue_engine_enabled DEFAULT FALSE; Store Issue access = restaurant OR flag; /api/store-issues under inventory; same 5150 store_issue service; restaurant tenants unchanged

Proven at: 2026-12-03T04:59:57.009Z

- PASS `SQL_DEFAULT_OFF`: 649 column default FALSE
- PASS `SCHEMA_VERSION_649`: CURRENT_SCHEMA_VERSION >= 649 (internal issue landed)
- PASS `POSTCONDITION`: migration postcondition registered
- PASS `CATALOG_LIVE`: catalog live, no restaurant dependency
- PASS `TYPES_REPO`: DTO + PATCH column
- PASS `RESTAURANT_OFF_KEEPS_INTERNAL`: restaurant OFF does not force internal_issue OFF
- PASS `RESOLVE_INDEPENDENT`: internal_issue effective without restaurant
- PASS `ACCESS_OR`: restaurant OR internal_issue
- PASS `SERVICE_GATE`: service assert uses OR helper
- PASS `INVENTORY_MOUNT`: inventory mount + kitchen legacy alias; client uses store-issues
- PASS `NO_DUPLICATE_MOVER`: SSOT: same store_issue documents; settings toggle live
