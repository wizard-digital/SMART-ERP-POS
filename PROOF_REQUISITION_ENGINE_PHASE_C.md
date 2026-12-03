# PROOF — Requisition engine (Phase C)

requisition_engine_enabled DEFAULT FALSE; requires Multistore; catalog live; API /enabled+/status gated; fulfillment = store_transfers; no duplicate mover

Proven at: 2026-12-03T04:59:56.866Z

- PASS `SQL_DEFAULT_OFF`: 648 column default FALSE
- PASS `SCHEMA_VERSION_648`: CURRENT_SCHEMA_VERSION >= 648 (requisition engine landed)
- PASS `POSTCONDITION`: migration postcondition registered
- PASS `TYPES`: SystemSettings DTO + db row
- PASS `REPO_PATCH`: PATCH writes column
- PASS `SERVICE_REQUIRES_MULTISTORE`: server rejects requisition ON without multistore; multistore OFF clears requisition
- PASS `HELPER`: effective enabled = flag ∧ multistore
- PASS `ROUTES`: enabled + status flag API; writes documented as store-transfers SSOT
- PASS `SERVER_MOUNT`: mounted under inventory plan feature
- PASS `NO_DUPLICATE_MOVER`: SSOT: no parallel stock engine
- PASS `CATALOG_LIVE`: catalog live + requires multistore
- PASS `UI_TOGGLE`: settings panel toggle hook
- PASS `RESOLVE_DEP`: resolve: flag alone insufficient without multistore
- PASS `PATCH_CASCADE`: multistore OFF cascades requisition OFF
