# PROOF — No duplicate plan/entitlement functionality

Proven at: **2026-12-03T15:10:00.000Z**

## Verdict: PASS

One allow path, one report resolve path, one save/normalize path. Duplicates that could mismatch were removed.

## Duplicates / mismatches found and fixed

| Issue | Fix |
|-------|-----|
| Layout nav used `planFeatures.length > 0 && includes` (**fail-open** if empty) while `useFeatureAccess` was fail-closed | Both use `planFeaturesAllowModule` |
| Reports hub re-implemented tier + `resolveReportAccessByPath` | Uses `useReportPathAllows` only |
| FeatureGate local `PLAN_LIMITS` walk for upgrade hint | `minimumDefaultTierForFeature` in shared SSOT |
| `requireFeature` used raw `.includes` | Same `planFeaturesAllowModule` as client |
| Tenant drawer showed `PLAN_LIMITS` features for custom plans | Live `platformApi.plans` matrix |

## Single SSOT map

| Concern | One place |
|---------|-----------|
| Module allow/deny | `planFeaturesAllowModule` |
| Report allow/deny | `resolveReportAccess*` via hooks |
| Save matrix | `normalizeEntitlementsForSave` |
| Editor defaults | `entitlementsForEditor` |
| Live entitlements | `getPlanFeatures` ← `platform_plan_features` |

## Evidence

- `PLAN_SSOT_NO_DRIFT` **37/37** (includes no-fork gates for Layout/Reports/FeatureGate/middleware)
- E2E + integrity + requireFeature + client vitest **PASS**
