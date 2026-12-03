# PROOF — Internal Supply production integrity

- Passed: **true**
- Gates: 8/8

Locks dual REQUEST path, status vocabulary, approve UX, PDF, list actors, Issue redirect.

- [x] STATUS_SSOT: Timeline + labels use storeTransferStatusSsot
- [x] OPEN_INCLUDES_PARTIAL: Pending KPIs include PARTIAL* open statuses
- [x] WORKBENCH_GATE: Workbench active when Multistore ∧ requisition
- [x] TRANSFERS_DIRECT_ONLY: Transfers page hides REQUEST rows/create when workbench owns requests
- [x] APPROVE_UX: Bulk qty helpers only; Generate transfer is footer primary; seed by line ids
- [x] PDF_HUMANIZE: PDF prints human status/mode and audit detail
- [x] LIST_ACTORS: listTransfers joins actor names and raises default limit
- [x] ISSUE_REDIRECT: Kitchen Store Issue redirects into Internal Supply Issue when live
