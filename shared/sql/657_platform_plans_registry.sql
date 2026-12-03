-- Migration 657: Platform plan registry + custom plans + report entitlements
--
-- Professional SaaS pattern (Stripe Products / Salesforce Editions):
--   platform_plans     = named plans (system + custom)
--   platform_plan_features = entitlements (modules + report.*)
-- Tenants.plan stores plan slug; base_tier drives quantity limits.

CREATE TABLE IF NOT EXISTS platform_plans (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  base_tier TEXT NOT NULL
    CHECK (base_tier IN ('FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE')),
  is_system BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

COMMENT ON TABLE platform_plans IS
  'Platform plan catalog. System tiers FREE/STARTER/PROFESSIONAL/ENTERPRISE plus custom named plans.';

INSERT INTO platform_plans (slug, name, description, base_tier, is_system, is_active, sort_order, updated_by)
VALUES
  ('FREE', 'Free', 'Entry POS with customers and basic reports', 'FREE', true, true, 10, 'system-seed'),
  ('STARTER', 'Starter', 'Inventory, invoices, expenses, HR', 'STARTER', true, true, 20, 'system-seed'),
  ('PROFESSIONAL', 'Professional', 'Accounting, POs, CRM, pricing, edge sync', 'PROFESSIONAL', true, true, 30, 'system-seed'),
  ('ENTERPRISE', 'Enterprise', 'Full suite including API and priority support', 'ENTERPRISE', true, true, 40, 'system-seed')
ON CONFLICT (slug) DO NOTHING;

-- Allow custom plan slugs on entitlement rows (drop 4-tier-only CHECK if present).
ALTER TABLE platform_plan_features DROP CONSTRAINT IF EXISTS platform_plan_features_plan_check;

DO $$
BEGIN
  -- tenants.plan was constrained to four enums; custom plans need open slugs.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tenants_plan_check'
  ) THEN
    ALTER TABLE tenants DROP CONSTRAINT tenants_plan_check;
  END IF;
EXCEPTION
  WHEN undefined_table THEN
    NULL; -- tenant DBs without tenants table
  WHEN undefined_object THEN
    NULL;
END $$;

INSERT INTO schema_version (version)
SELECT 657 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 657);
