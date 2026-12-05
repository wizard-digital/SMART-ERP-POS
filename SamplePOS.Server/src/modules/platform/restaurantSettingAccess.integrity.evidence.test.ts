/**
 * HARD LOCK — restaurant plan module can never be hollow vs Settings entitlements.
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import {
  findHollowModuleSettingViolations,
  repairHollowModuleSettings,
  resolveSettingAccess,
  RESTAURANT_SETTING_COMPANIONS,
} from '../../../../shared/capabilities/planSettingCatalog.js';
import { normalizeEntitlementsForSave } from '../../../../shared/capabilities/planEntitlementSsot.js';
import { PLAN_LIMITS } from '../../../../shared/types/tenant.js';
import { planHasSetting, __setPlanFeatureCacheForTests } from './planFeatureService.js';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

describe('restaurant setting access — never hollow', () => {
  const hollowPro = {
    PROFESSIONAL: [
      'pos',
      'restaurant',
      'inventory',
      'setting.internal_issue',
      'setting.loss_quarantine',
      'setting.multistore',
      'setting.requisition',
    ],
  };

  afterEach(() => {
    __setPlanFeatureCacheForTests(null);
  });

  it('detects hollow warehouse-only allowlist', () => {
    const v = findHollowModuleSettingViolations(hollowPro.PROFESSIONAL);
    expect(v.length).toBeGreaterThan(0);
    expect(v.some((x) => x.includes('setting.restaurant'))).toBe(true);
  });

  it('repair injects restaurant companions and clears violations', () => {
    const repaired = repairHollowModuleSettings(hollowPro.PROFESSIONAL);
    for (const sid of RESTAURANT_SETTING_COMPANIONS) {
      expect(repaired).toContain(sid);
    }
    expect(findHollowModuleSettingViolations(repaired)).toEqual([]);
  });

  it('resolveSettingAccess + planHasSetting never hollow after repair semantics', () => {
    expect(resolveSettingAccess(hollowPro.PROFESSIONAL, 'restaurant', 'PROFESSIONAL')).toBe(
      true,
    );
    __setPlanFeatureCacheForTests(hollowPro);
    expect(planHasSetting('PROFESSIONAL', 'restaurant')).toBe(true);
    expect(planHasSetting('PROFESSIONAL', 'kitchen_production')).toBe(true);
  });

  it('setting._none cannot hollow an assigned restaurant module', () => {
    expect(
      resolveSettingAccess(['pos', 'restaurant', 'setting._none'], 'restaurant', 'PROFESSIONAL'),
    ).toBe(true);
    expect(
      findHollowModuleSettingViolations(['pos', 'restaurant', 'setting._none']).length,
    ).toBeGreaterThan(0);
    const repaired = repairHollowModuleSettings(['pos', 'restaurant', 'setting._none']);
    expect(repaired).not.toContain('setting._none');
    // Back to modules-only — tier defaults apply; do not invent a partial allowlist
    expect(repaired.every((e) => !e.startsWith('setting.'))).toBe(true);
  });

  it('normalize refuses setting._none while restaurant module is assigned', () => {
    expect(() =>
      normalizeEntitlementsForSave(['pos', 'restaurant', 'setting._none']),
    ).toThrow(/restaurant/i);
  });

  it('normalize repairs partial settings allowlist on save', () => {
    const out = normalizeEntitlementsForSave([
      'pos',
      'restaurant',
      'setting.multistore',
      'setting.requisition',
    ]);
    expect(out).toEqual(expect.arrayContaining([...RESTAURANT_SETTING_COMPANIONS]));
    expect(findHollowModuleSettingViolations(out)).toEqual([]);
  });

  it('every PLAN_LIMITS tier with restaurant module unlocks restaurant Settings', () => {
    for (const [tier, cfg] of Object.entries(PLAN_LIMITS)) {
      if (!cfg.features.includes('restaurant')) continue;
      expect(
        resolveSettingAccess(
          cfg.features,
          'restaurant',
          tier as 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE',
        ),
      ).toBe(true);
    }
  });

  it('migration 659 repairs hollow restaurant settings', () => {
    const sql = readFileSync(
      path.join(repoRoot, 'shared/sql/659_restaurant_setting_companions_repair.sql'),
      'utf8',
    );
    expect(sql).toMatch(/setting\.restaurant/);
    expect(sql).toMatch(/setting\._none/);
    expect(sql).toMatch(/659/);
  });
});
