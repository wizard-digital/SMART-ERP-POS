# PROOF — Internal Supply SSOT (no duplicate functionality)

- Passed: **true**
- Gates: 8/8
- Companion accuracy pack: `PROOF_INTERNAL_SUPPLY_CLIENT_SURFACE_REVERIFY.json`

One REQUEST write surface (store-transfers), one Store Issue client, one desk path, one status vocabulary. Accurate parity/scan lives in companion reverify.

- [x] REQUISITION_FLAG_ONLY: Client/server requisitions API is flag/status only; writes = store-transfers
- [x] STORE_ISSUE_CLIENT_SSOT: Store Issue UI + client use api.storeIssues only (no kitchenProduction aliases)
- [x] TRANSFER_CREATE_CLIENT_SURFACE: api + useCreateStoreTransfer expose UoM/REQUEST; enable hooks call live surfaces
- [x] OPEN_STATUS_KPI_SSOT: Command center + network KPIs + store dashboard use OPEN_STORE_TRANSFER_STATUS_SET (incl PARTIAL*)
- [x] LEGACY_REQUISITIONS_REDIRECT: Legacy /inventory/requisitions is Navigate-only into Internal Supply
- [x] ISSUE_PATH_HELPER: resolveStoreIssuePath prefers Internal Supply Issue when live
- [x] NOTIFY_FULFILL_DESK: Transfer notifications deep-link to Internal Supply Fulfill
- [x] STATUS_OPEN_SSOT: Status/OPEN helpers + warehouse RBAC use one SSOT
