# PROOF — Custom plans + report entitlements (consistency / bug-free)

Proven at: **2026-12-03T11:02:00.000Z** (local)

Verdict: **PASS** — exercised allow/deny, custom plan middleware, live DB hydrate, catalog↔App gate closure. Not alleged from greps alone.

## Bug found and fixed during proof

`requireFeature` still did `PLAN_LIMITS[plan]` and **403’d every custom plan slug** (`JRS_RETAIL`, etc.) even when entitlements were correct.

- Fix: resolve via `getPlanFeatures(plan)` + `getPlanBaseTier(plan)` only (no enum lookup reject).
- Evidence: custom plan `requireFeature(pos)` allow / `accounting` 403; deep suite updated.

## Gate tallies (executed)

| Suite | Result |
|-------|--------|
| `planReportEntitlement.integrity.evidence` | **198/198** |
| `planReportEntitlement.live.evidence` (Postgres) | **25/25** |
| `planFeatureAccess.integrity.evidence` | **127/127** |
| `planFeatureService.test` | PASS |
| `requireFeature.test` + `requireFeature.deep` | PASS |
| `tenantMigrationDrift` (schema **657**) | PASS |
| vitest `platform-plans-reports.evidence` | PASS |
| **Combined Jest pack** | **214/214** |

## What was proven

1. **Every** `PLAN_REPORT_CATALOG` path is wrapped by `ReportFeatureGate` in `App.tsx`.
2. Explicit report matrix: allow listed only; STARTER default `report.orders` **denied** when not listed.
3. `planHasReport` ≡ `resolveReportAccess(getPlanFeatures, …)` for all report ids on custom plan.
4. Live DB: insert `PROOF_RETAIL` → hydrate cache → 2 allows / rest deny; limits from `base_tier=STARTER`.
5. No reports module → all reports false; modules-only PROFESSIONAL → default pack.
6. Wire: SQL 657, POST `/plans`, Plans Modules/Reports UI, tenant config `planBaseTier`+`planFeatures`, hub `planAllowsPath`.

## Operator SSOT

Platform → Plans (create + Modules/Reports) → assign on Tenants → tenant runtime uses same entitlement cache as `requireFeature` / report gates.
