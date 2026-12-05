# Custom plan consistency (JRS / MODULE_PLAN)

## Investigation (JRS suppliers “Failed to load”)

Live evidence on `jrs.wizarddigital-inv.com`:

| Check | Result |
| --- | --- |
| Tenant plan | `MODULE_PLAN` (base PROFESSIONAL) |
| `planFeatures` includes `suppliers` | **true** (39 entitlements) |
| Admin RBAC | Super Administrator + `suppliers.read` |
| Suppliers SQL / AP open-balance | OK (0 rows) |
| Schema | 658; `is_posted_to_gl` present |

So the suppliers **module entitlement itself was not missing**. What *was* inconsistent on this custom plan:

1. **Orphan restaurant settings** — `setting.restaurant` / kitchen / oversell **without** module `restaurant` (Settings could unlock FOH with no API).
2. **Layout flag probes** — `GET /api/restaurant/enabled` (and peers) sat behind `requireFeature('restaurant')`, so every page load on MODULE_PLAN spammed `ERR_PLAN_FEATURE_BLOCKED` (matches prod logs at the screenshot timestamp).

Generic “Failed to load suppliers” also hid plan/RBAC denials when they do occur.

## Hard locks added

- `repairHollowModuleSettings` — strips orphan restaurant settings; keeps module↔setting pairs tight
- `requireFeatureExceptEnabled` — `GET /enabled` readable without parent module (restaurant, sales-targets, treasury, bad-debt, vat)
- Client `restaurant.getEnabled` — `silentForbidden` so custom plans don’t toast Access Denied on every route
- `getPlanFeatures` — normalize slug case; hydrate write-back repairs orphans
- Suppliers error UI — surface plan/permission text instead of a blank failure
- Migrations **659** / **660** + integrity evidence (**14/14** pass)

## Prod data

Strip orphan restaurant settings from `MODULE_PLAN` and restart plan cache after deploy of code locks.
