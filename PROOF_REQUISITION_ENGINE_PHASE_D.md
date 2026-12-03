# PROOF — Requisition engine (Phase D)

Requisitions = REQUEST store_transfers; forceWorkflowMode REQUEST; approve does not move stock; nav/route gated by engine; qty view preserves requested

Proven at: 2026-12-03T04:59:56.756Z

- PASS `FULFILLMENT_SSOT`: fulfillment is store_transfers
- PASS `STATUS_MAP`: transfer statuses map to requisition views
- PASS `QTY_PRESERVE`: requested qty never overwritten by approved
- PASS `FORCE_REQUEST`: REQUEST create is forced on store-transfers hub (not a second API)
- PASS `FLAG_ONLY_ROUTES`: requisitions mount is flag/status only — no duplicate write surface
- PASS `APPROVE_NO_STOCK_MOVE`: approveTransfer must not reference stock movers (none)
- PASS `PAGE_GATE`: RequisitionsPage redirects when engine off
- PASS `HUB_FORCE_REQUEST`: UI create from requisition hub forces REQUEST
- PASS `NAV_FLAG`: Internal supply nav gated by requisition engine
- PASS `APP_ROUTE`: App workbench + Requests surface wired
