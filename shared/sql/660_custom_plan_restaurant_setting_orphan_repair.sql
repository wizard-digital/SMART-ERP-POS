-- Migration 660: Custom plans must not carry restaurant setting.* without module restaurant.
-- Reverse of hollow-module: orphans unlock Settings toggles with no FOH API (MODULE_PLAN bug).

DELETE FROM platform_plan_features ppf
WHERE ppf.feature IN (
    'setting.restaurant',
    'setting.kitchen_production',
    'setting.restaurant_allow_oversell'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM platform_plan_features m
    WHERE m.plan = ppf.plan
      AND m.feature = 'restaurant'
  );

INSERT INTO schema_version (version)
SELECT 660 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 660);
