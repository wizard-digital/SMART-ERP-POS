# PROOF — Store transfer Movement History SSOT

- Result: **PASS**
- Generated: 2026-12-03T04:43:24.875Z

- [x] RECORD_HELPER: Helper writes STORE_TRANSFER audit rows without GL
- [x] WIRED_ON_ALL_LEGS: Immediate + staged dispatch/receive each record a movement leg
- [x] APPROVE_STILL_NO_STOCK: Approve remains movement-free; stock only on dispatch/receive
- [x] MIGRATION_654: 654 deletes shortage DAMAGE scars, backfills TRANSFER_OUT/IN; schema >= 654
- [x] LIST_JOINS_TRANSFER_NUMBER: stock_movements list joins store_transfers.transfer_number
- [x] UI_SHOWS_TRANSFER_NUMBER: StockMovementsPage labels Transfer In/Out and shows ST number
- [x] HISTORY_PROFILE_TRANSFERS_BUCKET: History profile transfers family includes TRANSFER_IN/OUT
