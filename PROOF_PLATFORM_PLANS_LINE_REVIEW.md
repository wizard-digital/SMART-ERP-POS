# LINE REVIEW — Plans + report entitlements (production readiness)

Reviewed at: **2026-12-03T11:12:00.000Z**

## Verdict

| Question | Answer |
|----------|--------|
| Line-reviewed for bugs? | **Yes** |
| Bugs found in review? | **3 fixed** (see below) |
| Local evidence after fixes? | **219/219** Jest + vitest PASS |
| Safe to ship to production *after* commit/deploy? | **Yes — code quality gate PASS** |
| Live on production now? | **No** (still uncommitted / not deployed) |

## Bugs found and fixed in this pass

1. **Hydrate re-seeded report rows** on every boot when `report.*` was empty, undoing an admin who cleared reports (or relied on defaults).  
   → Removed auto-insert of default `report.*` during hydrate; only seed when the plan has **zero** entitlement rows.

2. **“Uncheck all reports” silently restored tier defaults** at resolve time (no `report.*` ⇒ defaults).  
   → Save now writes `report._none` deny-all sentinel when reports module is on and zero reports selected; resolve treats any `report.*` (including `_none`) as explicit.

3. **Assigning unknown/typo plan slugs** fell through to FREE limits without error.  
   → `assertPlanAssignable` on tenant create, tenant update (plan change), and billing `changePlan`.

Also: create plan hydrates before clone; slug must start with a letter; Plans UI expands tier defaults into the editor so Save doesn’t accidentally wipe defaults; Create Plan slug validation hardened.

## Line-review coverage

| Area | Result |
|------|--------|
| `planReportCatalog` / `resolveReportAccess` | PASS (explicit / defaults / `_none`) |
| `planFeatureCatalog` partition | PASS |
| `657` registry + drop plan CHECK | PASS |
| `planFeatureService` hydrate/create/replace | PASS (after fixes) |
| `requireFeature` custom slugs | PASS |
| Platform routes / Zod | PASS |
| PlansPage modules/reports + create | PASS (after editor expand) |
| Tenants assign/change plan | PASS (registry-backed) |
| App `ReportFeatureGate` ↔ catalog 1:1 | PASS |
| Tenant config `planFeatures` + `planBaseTier` | PASS |

## Evidence (post-fix)

- Jest pack: **219/219**
- `PLAN_REPORT_ENTITLEMENT_EVIDENCE` **198/198**
- `PLAN_REPORT_LIVE_DB` **25/25**
- `PLAN_FEATURE_ACCESS` **127/127**
- `PLAN_SSOT_REVERIFY` **57/57**
- vitest `platform-plans-reports.evidence` **PASS**

## Still required before calling production “live”

1. Commit + push + deploy  
2. Migration **657** on platform master  
3. Smoke: Platform → New plan → Modules/Reports → assign tenant → confirm denied report routes
