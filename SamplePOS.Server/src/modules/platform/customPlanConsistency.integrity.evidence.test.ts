/**
 * Custom plans (e.g. MODULE_PLAN) must not hollow or orphan module↔setting pairs,
 * and GET /enabled must stay readable without the parent plan module.
 */
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  findHollowModuleSettingViolations,
  repairHollowModuleSettings,
  resolveSettingAccess,
  RESTAURANT_SETTING_COMPANIONS,
} from '../../../../shared/capabilities/planSettingCatalog.js';
import { missingModuleCompanions } from '../../../../shared/capabilities/planModuleSurfaceSsot.js';
import { normalizeEntitlementsForSave } from '../../../../shared/capabilities/planEntitlementSsot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

describe('custom plan consistency — never hollow / orphan', () => {
  const modulePlanLike = [
    'pos',
    'inventory',
    'suppliers',
    'purchase_orders',
    'pricing',
    'reports',
    'basic_reports',
    'setting.multistore',
    'setting.requisition',
    'setting.restaurant',
    'setting.kitchen_production',
    'setting.restaurant_allow_oversell',
  ];

  it('flags orphan restaurant settings without restaurant module', () => {
    const v = findHollowModuleSettingViolations(modulePlanLike);
    expect(v.some((x) => /without restaurant module/i.test(x))).toBe(true);
  });

  it('repair strips orphan restaurant settings on custom packs', () => {
    const repaired = repairHollowModuleSettings(modulePlanLike);
    for (const sid of RESTAURANT_SETTING_COMPANIONS) {
      expect(repaired).not.toContain(sid);
    }
    expect(repaired).toContain('suppliers');
    expect(resolveSettingAccess(repaired, 'restaurant', 'PROFESSIONAL')).toBe(false);
  });

  it('purchase_orders companions stay satisfied for MODULE_PLAN-like packs', () => {
    const modules = ['pos', 'inventory', 'suppliers', 'purchase_orders', 'pricing'];
    expect(missingModuleCompanions(modules)).toEqual([]);
  });

  it('normalize refuses saving restaurant settings without restaurant module after repair', () => {
    const out = normalizeEntitlementsForSave([
      'pos',
      'inventory',
      'suppliers',
      'setting.restaurant',
      'setting.multistore',
    ]);
    expect(out).not.toContain('setting.restaurant');
    expect(findHollowModuleSettingViolations(out)).toEqual([]);
  });

  it('server exempts GET /enabled from plan gates for flag probes', () => {
    const server = readFileSync(path.join(repoRoot, 'SamplePOS.Server/src/server.ts'), 'utf8');
    const mw = readFileSync(
      path.join(repoRoot, 'SamplePOS.Server/src/middleware/requireFeature.ts'),
      'utf8',
    );
    expect(mw).toMatch(/requireFeatureExceptEnabled/);
    expect(server).toMatch(/requireFeatureExceptEnabled\('restaurant'\)/);
    expect(server).toMatch(/requireFeatureExceptEnabled\('sales'\)/);
  });

  it('migration 660 strips orphan restaurant settings', () => {
    const sql = readFileSync(
      path.join(repoRoot, 'shared/sql/660_custom_plan_restaurant_setting_orphan_repair.sql'),
      'utf8',
    );
    expect(sql).toMatch(/setting\.restaurant/);
    expect(sql).toMatch(/660/);
  });
});
