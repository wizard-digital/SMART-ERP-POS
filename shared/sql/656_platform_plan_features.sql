-- Migration 656: Platform-editable plan → module matrix (master SSOT)
--
-- Platform admins assign which L1 planFeatures each tier unlocks.
-- Defaults seed from historical PLAN_LIMITS; later edits live only in this table.
-- Safe on tenant DBs (IF NOT EXISTS) — only master/platform reads it.

CREATE TABLE IF NOT EXISTS platform_plan_features (
  plan TEXT NOT NULL
    CHECK (plan IN ('FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE')),
  feature TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT,
  PRIMARY KEY (plan, feature)
);

COMMENT ON TABLE platform_plan_features IS
  'Platform SSOT: which modules (planFeatures) are enabled on each billing plan tier.';

-- Seed defaults only when a plan has zero rows (first install / empty matrix).
INSERT INTO platform_plan_features (plan, feature)
SELECT v.plan, v.feature
FROM (
  VALUES
    ('FREE', 'pos'),
    ('FREE', 'customers'),
    ('FREE', 'basic_reports'),
    ('STARTER', 'pos'),
    ('STARTER', 'sales'),
    ('STARTER', 'inventory'),
    ('STARTER', 'customers'),
    ('STARTER', 'suppliers'),
    ('STARTER', 'basic_reports'),
    ('STARTER', 'reports'),
    ('STARTER', 'quotations'),
    ('STARTER', 'invoices'),
    ('STARTER', 'expenses'),
    ('STARTER', 'hr'),
    ('PROFESSIONAL', 'pos'),
    ('PROFESSIONAL', 'restaurant'),
    ('PROFESSIONAL', 'sales'),
    ('PROFESSIONAL', 'inventory'),
    ('PROFESSIONAL', 'customers'),
    ('PROFESSIONAL', 'suppliers'),
    ('PROFESSIONAL', 'basic_reports'),
    ('PROFESSIONAL', 'reports'),
    ('PROFESSIONAL', 'quotations'),
    ('PROFESSIONAL', 'invoices'),
    ('PROFESSIONAL', 'distribution'),
    ('PROFESSIONAL', 'expenses'),
    ('PROFESSIONAL', 'hr'),
    ('PROFESSIONAL', 'accounting'),
    ('PROFESSIONAL', 'purchase_orders'),
    ('PROFESSIONAL', 'pricing'),
    ('PROFESSIONAL', 'crm'),
    ('PROFESSIONAL', 'edge_sync'),
    ('ENTERPRISE', 'pos'),
    ('ENTERPRISE', 'restaurant'),
    ('ENTERPRISE', 'sales'),
    ('ENTERPRISE', 'inventory'),
    ('ENTERPRISE', 'customers'),
    ('ENTERPRISE', 'suppliers'),
    ('ENTERPRISE', 'basic_reports'),
    ('ENTERPRISE', 'reports'),
    ('ENTERPRISE', 'quotations'),
    ('ENTERPRISE', 'invoices'),
    ('ENTERPRISE', 'distribution'),
    ('ENTERPRISE', 'expenses'),
    ('ENTERPRISE', 'hr'),
    ('ENTERPRISE', 'accounting'),
    ('ENTERPRISE', 'purchase_orders'),
    ('ENTERPRISE', 'pricing'),
    ('ENTERPRISE', 'crm'),
    ('ENTERPRISE', 'edge_sync'),
    ('ENTERPRISE', 'api_access'),
    ('ENTERPRISE', 'custom_domain'),
    ('ENTERPRISE', 'priority_support')
) AS v(plan, feature)
WHERE NOT EXISTS (
  SELECT 1 FROM platform_plan_features p WHERE p.plan = v.plan
)
ON CONFLICT (plan, feature) DO NOTHING;

INSERT INTO schema_version (version)
SELECT 656 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 656);
