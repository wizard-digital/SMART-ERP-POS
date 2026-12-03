# PROOF — Internal Supply SSOT (no duplicate functionality)

- Passed: **true**
- Gates: 6/6

One REQUEST write surface (store-transfers), one Store Issue client, one desk path, one status vocabulary.

- [x] REQUISITION_FLAG_ONLY: Client/server requisitions API is flag/status only; writes = store-transfers
- [x] STORE_ISSUE_CLIENT_SSOT: Store Issue UI + client use api.storeIssues only (no kitchenProduction aliases)
- [x] LEGACY_REQUISITIONS_REDIRECT: Legacy /inventory/requisitions is Navigate-only into Internal Supply
- [x] ISSUE_PATH_HELPER: resolveStoreIssuePath prefers Internal Supply Issue when live
- [x] NOTIFY_FULFILL_DESK: Transfer notifications deep-link to Internal Supply Fulfill
- [x] STATUS_OPEN_SSOT: Status/OPEN helpers + warehouse RBAC use one SSOT
