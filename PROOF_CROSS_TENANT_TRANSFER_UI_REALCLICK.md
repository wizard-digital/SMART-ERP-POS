# PROOF — Cross-tenant partner transfer: real-click UI proof (run 26)

Companion data: `PROOF_CROSS_TENANT_TRANSFER_UI_REALCLICK.json` (32 steps, toasts, console errors, migration 661 result).
Server-side forensic two-tenant proof: `PROOF_CROSS_TENANT_TRANSFER_TWO_TENANT_REALPG.json`.

## Method

- Playwright (chromium, headless) drives the real client on `http://localhost:5173` against the user-owned `tsx watch` dev server on port 3001. Every control is exercised by clicking/typing, not by calling handlers directly.
- UI tenant: `default` (pos_system, admin@samplepos.com). Peer tenant: `acme-store` (pos_tenant_acme_store) is driven through the same server modules (`dispatchService`, `importService`) from a harness kept outside the repo (`%TEMP%\ct_peer`). No mocks; two real PostgreSQL databases.
- Verdict for run 26: **UI PROOF PASS** (32/32 steps). Runs 1–25 failed at various steps and drove fixes listed in the delivery report.

## Steps exercised (all by real clicks)

1. Login; Settings → Trading partners: signing identity (fingerprint, key version) rendered; peer partner registered via the form; mapping deactivated; product-creation policy TRUSTED_SENDER_AUTO_CREATE ↔ MANAGER_APPROVAL round-trip.
2. Inventory → Partner Transfers → New dispatch: product search, quantity entry, save draft (`XT-2026-00018`), Dispatch & sign (journal + manifest hash shown), Export `.sptx` (download captured).
3. Peer imports the exported file; acknowledgement file produced; UI imports the acknowledgement (`ACKNOWLEDGED` toast). A tampered acknowledgement is rejected ("Acknowledgement integrity hash does not match").
4. Peer dispatches to the UI tenant (spice line spans two FEFO lots → manifest lot/expiry null). Tampered transfer file is blocked in the import preview (Import button disabled, errors listed). Valid file imports → GRN draft `GR-2026-0015`; re-import of the same file opens the existing record (idempotent).
5. Product resolution: UoM guard (mapping rejected without confirmation, then confirmed → UOM_MISMATCH discrepancy); "Create local product" (pre-filled, receiver decides price); held expiry-tracked line released by recording observed lot + expiry (BR-INV-011 toast on the attempt without expiry).
6. Verification: dispatched quantities read-only; accepted > observed rejected; SHORTAGE, DAMAGE and UOM_MISMATCH discrepancies approved via the approval controls; status reaches RECEIVED PENDING POSTING.
7. GRN deep link: partner banner, all quantity inputs disabled, Add item hidden, header destination store selector absent and fixed-destination notice shown; Finalize (no "Create supplier bill" prompt; Cost Price Change Alerts acknowledged) → RECEIVED POSTED; reconciliation panel shows CROSS_TENANT_RECEIPT journal DR 1300 / CR 1350 and stock movements.
8. Acknowledgement download; peer records ACKNOWLEDGED.
9. Navigation: Inventory → More → Partner Transfers link is present and lands on `/inventory/partner-transfers`.

## Console errors observed

Nine entries, all expected: 400 on tampered acknowledgement import, 400 on UoM mapping without confirmation, 422 on verify without expiry for an expiry-tracked product, 400 on accepted > observed, plus a dev-only `restaurant.enabled` cache message at startup.

## Post-run fix

The dispatch list rendered `LINES 0` because list summaries do not load lines. Added `lineCount` (SQL subquery) to `DispatchDocument`; the list now shows the real count (observed row: `XT-2026-00018 … 2 … 8,500.00 … RECEIVED POSTED · 5/5`).

## Re-verification (same day, after all edits)

Everything was re-run from scratch: server `tsc --noEmit` exit 0; client `tsc` clean for all cross-tenant/touched files; jest two-tenant real-PG + crypto unit suites 12/12; migration 661 fresh/repeat on a scratch clone (122 ms / 10 ms, 9 tables, trigger absent, scratch DB dropped); UI real-click proof runs 27 and 28 both PASS 32/32 (`XT-2026-00020`/`GR-2026-0016`, `XT-2026-00021`/import `74ae4d6e…`).

DB audit of each UI-produced import (read-only): one import row per transfer UUID; all 4 lines RESOLVED with GRN items in Main Warehouse; discrepancies DAMAGE/SHORTAGE/UOM_MISMATCH all APPROVED; GR COMPLETED, total 147.00; exactly one CROSS_TENANT_RECEIPT journal (1300 DR 147 / 1350 CR 147); 4 GOODS_RECEIPT movements, qty 12; no supplier invoice created; `trg_cost_layer_gl_failsafe` absent.

One drift found and fixed: events written inside one transaction shared a `NOW()` timestamp, so the timeline could render `STATUS_CHANGED→RECEIVED_PENDING_POSTING` ahead of the `DISCREPANCY_APPROVED` that caused it (seen on run 27). `eventRepository.log` now stamps `created_at = clock_timestamp()`, section F of the two-tenant test asserts the order, and run 28 shows strictly increasing timestamps (`…03.154Z` approval → `…03.163Z` status change). Data and status were correct throughout; this affected display order only.

## Dispatch form: store scope and draft cost (operator-reported)

Reported: product search returned results with "On hand" before any source store was chosen, and a DRAFT showed `Total cost (FEFO) 0.00`. Cause: the form used the tenant-wide procurement search (on-hand summed across all stores) although dispatch consumes FEFO lots from the selected source store only; the draft header printed a cost that does not exist until dispatch.

Fix (`PartnerDispatchPage.tsx`): on multistore tenants the search is `EnterpriseProductSearch mode="warehouse"` bound to the selected source store (the same store-scoped endpoint Stock Transfer uses — only products with free, unblocked, unexpired stock at that store), disabled until a store is chosen, with a scope note; the column is "Free at store"; a quantity above free stock is flagged; changing the store hides the now-stale figures and shows a notice. Single-store tenants keep the catalogue search. Draft detail shows "— set at dispatch" instead of `0.00`.

Real-click check (`dispatch_form_check`): search disabled before store → enabled after; row shows **175** = DB free quantity at Main Warehouse for `PRD-MR7D3NK8-3KJ4` (tenant-wide on-hand is 234, which is what the old form showed); "exceeds free stock" appears at 176 and clears at 1; store change → "—" + notice; saved draft shows "— set at dispatch"; throwaway draft `XT-2026-00023` cancelled. Full proof run 29 afterwards: PASS 32/32.

## Line-by-line drift review (operator request: "no drift e2e line by line")

Every client page/hook/dialog and every server route/service path of the feature was read against its server-side source of truth (displayed values, permission gates, status transitions). Nine drifts were found and fixed; each fix is covered by an executed test (two-tenant real-PG jest and/or real-click run 32):

| # | Where | Drift | Fix |
|---|-------|-------|-----|
| D1 | server + shared + client | Acknowledgement could be built/offered at any status | `canAcknowledgeImport` (POSTED/REJECTED/CANCELLED only); server `ERR_CT_ACK_NOT_FINAL`; button hidden until final (run 32: ack count 0 at import and at RECEIVED_PENDING_POSTING) |
| D2 | server routes | Mapping read/delete routes required a narrower permission than one of the two client surfaces calling them | `requireAnyPermission` widened to the union |
| D3 | client | "Accepted qty 0" / "0 of N dispatched units accepted" before any verification | "—" until a line is verified; GRN banner "no lines verified yet" / "12 of 14 … (4/4 lines verified)" |
| D4 | client | "Default receiving store" placeholder did not say which store | "Default receiving store (Main Warehouse)" via the same rule as `getDefaultReceivingStore` |
| D5 | client | CANCELLED drafts showed `0.00` FEFO cost | `hasFefoCost(status)` gates every cost cell |
| D6 | client | GRN drawer subtitle `PO: undefined · undefined` on partner receipts | "Partner transfer XT-… · from Acme Store" (fallbacks for ordinary receipts) |
| D7 | client | DAMAGE row said "sender 3 vs observed 3 (diff -1)" — diff is units not accepted | Type-aware wording: SHORTAGE/EXCESS "dispatched 4 · observed 3 (-1)"; DAMAGE "observed 3 · 1 not accepted"; UOM "unit of measure differs, quantity unaffected" |
| D8 | server (integrity) | **Create product from a line whose base unit the receiver lacks silently produced an EACH product** (product engine falls back to the default unit), so "3 tb" would be received as "3 Each" with no discrepancy and the remembered mapping became `UOM_INCOMPATIBLE` on the next import (caught because run 31 flagged the product run 30 had created) | Sender unit resolved by symbol **or** name against the local `uoms`; created product's base unit re-read; incompatible → `ERR_CT_UOM_MISMATCH` and the create rolls back, unless `confirmUomMismatch` → `UOM_MISMATCH` discrepancy (same contract as manual map). Covers manual create and trusted auto-create. Create dialog has the confirmation checkbox. Two-tenant test section J: refused + rolled back, confirmed path records the discrepancy, a unit the receiver has ("ea") creates cleanly |
| D9 | server + client | Partner GRN draft could be cancelled from the receipts screen, stranding the import on a CANCELLED receipt | `cancelGR` → `ERR_CT_GRN_OWNED_BY_IMPORT` while the import is live; import cancel marks the import first then cancels the draft; "Cancel Draft" hidden on partner GRNs (section J + run 32) |

Confirmed consistent (no change): client permission gates vs route `P` map; policy help text vs server policy logic; dispatch validation (partner outbound, source store, inactive/service products, duplicates) and the FEFO issue guard (observed live: "requested 2, available 1" when a fixture ran dry); client 2 MB package limit = server `SPTX_MAX_PACKAGE_BYTES`; segregation of duties on discrepancy approval (observed live); strictly ordered event timeline.

Verification on the final code: server `tsc` exit 0; client `tsc` whole project exit 0; jest two-tenant real-PG + unit suites 12/12 (sections A–J); `goodsReceiptService.test.ts` 7/7; UI real-click run 32 **PASS 36/36** (`XT-2026-00034` → acme `RECEIVED_POSTED` → ACKNOWLEDGED; acme `XT-2026-00022` → import `a1da5d08…` → `RECEIVED POSTED` → peer ack). Read-only DB audit of the run-31 import: one import per UUID, GR COMPLETED 147.00, one `CROSS_TENANT_RECEIPT` journal (1300 DR 147 / 1350 CR 147), 4 GOODS_RECEIPT movements qty 12, 0 supplier invoices, 3 discrepancies APPROVED, cost-layer trigger absent. Harness: dispatch lines are now sized from the on-screen "Free at store" value (the historical fixture SKU is no longer listed by the store-scoped search once its issuable stock is gone — correct behaviour), and the acme-side driver maps `UOM_INCOMPATIBLE` lines with confirmation and approves as a second user. Nothing pushed or deployed.

## Migration 661

Fresh apply on a scratch DB cloned from `pos_template`: 71 ms; repeat apply: 7 ms (idempotent); 9 `cross_tenant_*` tables; one schema-version row; RBAC grants to Super Administrator / Administrator / Manager; `trg_cost_layer_gl_failsafe` absent. Scratch DBs dropped.
