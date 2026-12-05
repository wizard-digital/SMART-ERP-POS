# Restaurant access — never hollow (hard lock)

## Verdict: PASS

## Invariant

If plan has module `restaurant`, Settings access for restaurant (and its child engines) **cannot** be denied by a partial `setting.*` allowlist or by `setting._none`.

## Enforcement layers

1. **Resolve** — `repairHollowModuleSettings` + module unlock in `resolveSettingAccess`
2. **Save** — `normalizeEntitlementsForSave` injects companions; throws if `setting._none` + restaurant
3. **Hydrate/read** — `getPlanFeatures` + boot hydrate repair/write-back missing companions
4. **Migration 659** — DB repair for existing hollow rows
5. **Evidence** — `restaurantSettingAccess.integrity.evidence.test.ts`

## Proof

Jest: restaurant setting access + plan feature access — **13/13 pass**
