# FULL SURFACE AUDIT — Plans / entitlements (no “production ready” claim)

Audited at: **2026-12-03T15:20:00.000Z**

## Policy

Do **not** call this production-ready until: commit → push → deploy → migration 657 on prod → Platform Admin smoke.  
This audit only answers: **are remaining drifts / mismatches / duplicates cleaned on the local surface?**

## Findings this pass (fixed)

| # | Issue | Severity | Fix |
|---|--------|----------|-----|
| 1 | Reports hub shortcuts/cards showed denied catalog reports | High | Filter shortcuts + `REPORT_OPTION_PLAN_PATH` cards via `planAllowsPath` |
| 2 | Category Reports nav ignored report entitlement | Medium | `reportPath` + `useReportPathAllows` in Layout |
| 3 | `planHasFeature` used raw `.includes` (fork of allow SSOT) | Medium | Uses `planFeaturesAllowModule` |
| 4 | (rejected) silent `basic_reports`→`reports` alias | — | Kept distinct; FREE correctly denied `reports` suite |

## Prior findings already fixed (still verified)

- Layout fail-open vs hook fail-closed → shared allow  
- Reports hub local resolve fork → `useReportPathAllows`  
- FeatureGate local PLAN_LIMITS hint → shared minimum tier  
- requireFeature custom slug reject → getPlanFeatures + shared allow  
- Billing checkLimits PLAN_LIMITS[slug] → resolvePlanLimits  
- Tenant drawer PLAN_LIMITS display for custom plans → live matrix  
- Hydrate re-seed / empty-report defaults / unknown plan assign  

## Remaining known limits (not silent bugs)

1. **In-hub legacy ReportType cards** without a catalog path still show if `reports` module is on (`resolveReportAccessByPath` returns true for uncatalogued). Catalogued deep-links are filtered. Expanding the catalog to every hub card is follow-up packaging work.  
2. **`basic_reports` vs `reports`** are distinct entitlements (no alias). FREE seeds `basic_reports` but hub/routes require `reports` — intentional until a reduced “basic” pack is productized.  
3. **Not deployed** — prod binary/schema still without this feature set.  
4. **No browser click E2E** in CI — service E2E + source locks only.

## Evidence after this audit

| Suite | Result |
|-------|--------|
| `planSsotNoDrift` | **40/40** |
| `planFeatureAccess.integrity` | **127/127** |
| `planReportEntitlement.integrity` | **198/198** |
| `planEntitlement.e2e` | **32/32** |
| Client vitest (modules + reports) | **2/2** |

## Ship gate (honest)

| Gate | Met? |
|------|------|
| Full-surface re-scan for drift/mismatch/duplicate | Done this pass |
| Single module allow SSOT | Yes |
| Single report resolve SSOT | Yes |
| Hub + nav + route aligned for catalogued reports | Yes |
| Evidence green after fixes | Yes |
| Deployed + smoked on prod | **No** |

**Status: local audit-clean ship candidate. Not production-ready / not production-live.**
