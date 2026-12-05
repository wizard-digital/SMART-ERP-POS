-- Migration 659: Restaurant module must never be hollow vs setting.* allowlist.
-- Any plan with module "restaurant" and at least one setting.* row gets restaurant
-- setting companions. setting._none is removed when restaurant module is present.

INSERT INTO platform_plan_features (plan, feature)
SELECT p.plan, v.feature
FROM (
  SELECT DISTINCT plan
  FROM platform_plan_features
  WHERE feature = 'restaurant'
) p
CROSS JOIN (
  VALUES
    ('setting.restaurant'),
    ('setting.kitchen_production'),
    ('setting.restaurant_allow_oversell')
) AS v(feature)
WHERE EXISTS (
  SELECT 1
  FROM platform_plan_features s
  WHERE s.plan = p.plan
    AND s.feature LIKE 'setting.%'
    AND s.feature <> 'setting._none'
)
ON CONFLICT (plan, feature) DO NOTHING;

DELETE FROM platform_plan_features ppf
WHERE ppf.feature = 'setting._none'
  AND EXISTS (
    SELECT 1
    FROM platform_plan_features r
    WHERE r.plan = ppf.plan
      AND r.feature = 'restaurant'
  );

INSERT INTO schema_version (version)
SELECT 659 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 659);
