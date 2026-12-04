-- Migration 658: Expand plan module matrix to match sidebar product surfaces.
-- Additive only for system tiers (ON CONFLICT DO NOTHING).
-- Custom plan slugs are untouched; platform admins toggle new modules in Plans UI.
-- Constraint drop already handled in 657; kept IF EXISTS for safety on partial upgrades.

ALTER TABLE platform_plan_features DROP CONSTRAINT IF EXISTS platform_plan_features_plan_check;

INSERT INTO platform_plan_features (plan, feature)
VALUES
  ('STARTER', 'sales'),
  ('STARTER', 'suppliers'),
  ('STARTER', 'quotations'),
  ('PROFESSIONAL', 'restaurant'),
  ('PROFESSIONAL', 'sales'),
  ('PROFESSIONAL', 'suppliers'),
  ('PROFESSIONAL', 'quotations'),
  ('PROFESSIONAL', 'distribution'),
  ('ENTERPRISE', 'restaurant'),
  ('ENTERPRISE', 'sales'),
  ('ENTERPRISE', 'suppliers'),
  ('ENTERPRISE', 'quotations'),
  ('ENTERPRISE', 'distribution')
ON CONFLICT (plan, feature) DO NOTHING;

INSERT INTO schema_version (version)
SELECT 658 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 658);
