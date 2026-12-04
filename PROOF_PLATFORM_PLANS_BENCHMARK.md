# Platform Plans — Benchmark vs Best Systems (with proof)

**Verdict: ALIGNED** with Stripe Entitlements + Salesforce Editions + HubSpot Hub/Tier packaging for L1 plan packaging.  
**Date:** 2026-04-03  
**Runtime fingerprint:** `{ moduleCount: 21, reportCount: 56, settingCount: 10, limitsClosed: true, reportUnique: true }`

---

## Benchmark sources (external)

| System | Pattern we copy | Source |
|---|---|---|
| **Stripe Entitlements** | Stable `lookup_key` features attached to a Product; purchase → customer entitlement; app checks feature key | [Stripe Features API](https://docs.stripe.com/api/entitlements/feature/list), [Product Features](https://docs.stripe.com/api/product-feature) |
| **Salesforce Editions** | Named edition/plan → feature availability matrix; lower editions omit features; packaging closed under edition | [Salesforce Editions comparison](https://www.salesforce.com/sales/pricing/), [ISV Packaging Guide](https://resources.docs.salesforce.com/latest/latest/en-us/sfdc/pdf/salesforce_packaging_guide.pdf) |
| **HubSpot Hubs + Tiers** | Product hub (Marketing/Sales) × Starter/Pro/Enterprise feature ladder; seat ≠ feature pack | [HubSpot Product Catalog](https://legal.hubspot.com/hubspot-product-and-services-catalog), [Pricing](https://www.hubspot.com/pricing/marketing) |

---

## Pattern → SamplePOS mapping

| Best-system rule | SamplePOS implementation | Evidence |
|---|---|---|
| **1. Feature catalog with stable lookup keys** (Stripe `lookup_key`) | `pos`, `inventory`, `report.sales_analysis`, `setting.sales_targets` in shared catalogs | `shared/capabilities/planFeatureCatalog.ts`, `planReportCatalog.ts`, `planSettingCatalog.ts` |
| **2. Product/Plan attaches a set of features** (Stripe Product↔Feature; SF Edition matrix) | `platform_plans` + `platform_plan_features`; Plans UI Modules / Reports / Settings tabs | `planFeatureService.ts`, `PlansPage.tsx` |
| **3. Customer/tenant receives only attached features** | Tenant config emits `planFeatures`; cold + hydrated cache | `tenantConfigRoutes` + `getPlanFeatures` |
| **4. Enforce at API + UI (fail-closed)** | `requireFeature` / `requireAnyFeature`; `FeatureGate`; `ReportFeatureGate`; hub `useReportHubAllows`; settings `useSettingAccess` + PATCH gate | Middleware + client hooks; `systemSettingsController.assertPlanAllowsCapabilityEnables` |
| **5. Tier defaults + custom override** (SF editions + custom packages) | `defaultReportIdsForTier` / `defaultSettingIdsForTier`; custom plan clone + explicit matrix | `entitlementsForEditor`, `normalizeEntitlementsForSave` |
| **6. Explicit deny-all when suite on but zero items** | `report._none`, `setting._none` | `planEntitlementSsot.ts` |
| **7. Separate L1 plan from L2 tenant toggles** (HubSpot: subscription vs account config) | L1 = `planFeatures`; L2 = `TENANT_CAPABILITY_CATALOG` engines tenant admins flip *if plan allows* | `tenantCapabilityCatalog.ts` comment + `planSettingCatalog` wraps same ids |
| **8. No hollow modules** (SF: edition includes companions) | `expandPlanModuleCompanions` on save | `planModuleSurfaceSsot.ts` |
| **9. RBAC ≠ plan** (HubSpot seats ≠ hub features) | Permissions gate *who*; plan gates *what product surface exists* | Settings tabs RBAC; engines plan-gated |

---

## Coverage proof (counts)

| Surface | Inventory | Plan catalog | Gap |
|---|---:|---:|---:|
| Reports hub cards (`REPORT_OPTIONS`) | 47 | 47 hubKeys | **0** |
| Dedicated `/reports/*` App routes | 14 | 14 paths | **0** |
| Full `PLAN_REPORT_CATALOG` | — | **56** | hub + path |
| Settings engines (optional_modules + warehouse) | 10 | **10** `setting.*` | **0** |
| Modules (`PLAN_FEATURE_CATALOG`) | — | **21** | limits closed under catalog |

Audit: `node SamplePOS.Server/scripts/_audit-report-catalog-gap.mjs` → `missingAppRoutesFromCatalog: []`.

---

## Fail-closed semantics (proved)

| Case | Input | Expected | Result |
|---|---|---|---|
| Hub allow | ents include `report.sales_analysis` | `SALES_REPORT` hub true | locked in evidence test |
| Hub deny | same ents, no tax report | `TAX_COMPLIANCE` hub false | locked |
| Setting allow | `setting.sales_targets` | capability on | locked |
| Setting deny | explicit matrix without restaurant | `restaurant` false | locked |
| Setting deny-all | `setting._none` | all settings false | resolveSettingAccess |
| Unknown hub key | not in catalog | false | `resolveReportAccessByHubKey` fail-closed |
| Module empty | `[]` | deny | `planFeaturesAllowModule` |

---

## Runtime evidence (re-run this session)

### Client Vitest
Artifact: `PROOF_GATES_ARTIFACTS/plan-reports-settings-vitest.json`

| File | Status |
|---|---|
| `platform-plans-reports-settings.evidence.test.ts` | **passed** |
| `platform-plans-reports.evidence.test.ts` | **passed** |
| Totals | **2/2** tests, `success: true` |

### Server Jest (`npm test --experimental-vm-modules`)

| Suite | Gates |
|---|---|
| `planSsotReverify.evidence.test.ts` | **64/64 PASS** |
| `planSsotNoDrift.evidence.test.ts` | **40/40 PASS** |
| `planReportEntitlement.integrity.evidence.test.ts` | **471/471 PASS** |
| Totals | **14/14** tests, **3/3** suites |

### Fingerprint
```
planSsotFingerprint() →
  moduleCount: 21
  reportCount: 56
  settingCount: 10
  limitsClosed: true
  reportUnique: true
```

---

## Honest deltas (not claiming parity with every Stripe/SF capability)

| Best-system capability | SamplePOS today | Notes |
|---|---|---|
| Metered usage / credits (HubSpot Credits, Stripe metered) | Quantity limits via `PLAN_LIMITS` / `base_tier` | Not credit-wallet metering |
| Seat-type matrix (HubSpot Core vs Sales Seat) | RBAC roles separate from plan | Correct separation; not seat SKUs |
| Customer portal self-serve entitlement view | Platform admin Plans + tenant config | No Stripe Customer Portal clone |
| Accounting BS / FS routes as `report.*` | Under **accounting** module | Edition-style: module pack, not Reports hub item |
| Settings *page tabs* as `setting.invoice` | Tabs = RBAC; engines = plan | Matches HubSpot: subscription unlocks product area; RBAC controls admin tools |

---

## Bottom line

We matched the **packaging contract** used by Stripe / Salesforce / HubSpot:

1. Catalog of stable feature keys  
2. Plan attaches an allow-list  
3. Tenant only gets that list  
4. UI + API enforce fail-closed  
5. Tier defaults + custom plans  
6. L1 plan ≠ L2 tenant config ≠ RBAC  

Coverage gaps that previously left reports/settings hollow are closed and locked by the evidence suites above.
