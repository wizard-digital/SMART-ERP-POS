# PROOF — Plan feature access SSOT

Tenants can only access modules assigned to their plan. Live matrix = `platform_plan_features` via `planFeatureService`; defaults = `PLAN_LIMITS`. Middleware + tenant config + client FeatureGate/nav use the same resolver path (fail-closed).

Proven at: 2026-12-03T10:24:00.000Z

- PASS `planFeatureAccess.integrity.evidence` — **126/126** gates (FREE deny matrix, custom PROFESSIONAL without crm/pricing, catalog/migration closed set, server+client wire)
- PASS `planFeatureService.test` — cold cache == PLAN_LIMITS; catalog covers defaults
- PASS `platform-plan-modules.evidence` (vitest) — Platform Plans UI + API + fail-closed hook
- PASS `sales-expense-ops.evidence` (vitest) — `/expenses` requires plan feature `expenses`
- PASS `requireFeature.deep` (after crm/pricing route alignment)

## SSOT path

1. Platform Admin → **Plans** edits `platform_plan_features`
2. `hydratePlanFeatureCache` / `getPlanFeatures(plan)`
3. `requireFeature` (API) + `GET /api/tenant/config` → `planFeatures`
4. Client `useFeatureAccess` / Layout nav / `FeatureGate` (deny if missing)
