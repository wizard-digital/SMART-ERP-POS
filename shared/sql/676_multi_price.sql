-- Migration 676: Multi-price / commercial selling price lists
--
-- Retail remains product_valuation.selling_price (and product_uoms.price_override).
-- price_groups stay STANDARD / AT_COST. customer_groups stay discount/rules.
-- This migration adds independent Wholesale / Distributor / extra lists.
-- Default OFF for existing and new tenants.

BEGIN;

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS multi_price_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS multi_price_missing_policy VARCHAR(20) NOT NULL DEFAULT 'FALLBACK_RETAIL';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_system_settings_multi_price_missing_policy'
  ) THEN
    ALTER TABLE system_settings
      ADD CONSTRAINT chk_system_settings_multi_price_missing_policy
      CHECK (multi_price_missing_policy IN ('FALLBACK_RETAIL', 'STRICT'));
  END IF;
END $$;

COMMENT ON COLUMN system_settings.multi_price_enabled IS
  'When true, commercial price lists (Wholesale, Distributor, extra lists) are available. Default false.';
COMMENT ON COLUMN system_settings.multi_price_missing_policy IS
  'FALLBACK_RETAIL: missing alternative price uses Retail with a warning. STRICT: reject the missing price.';

CREATE TABLE IF NOT EXISTS selling_price_lists (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code        VARCHAR(40)  NOT NULL UNIQUE,
    name        VARCHAR(255) NOT NULL,
    description TEXT,
    is_retail   BOOLEAN      NOT NULL DEFAULT FALSE,
    is_system   BOOLEAN      NOT NULL DEFAULT FALSE,
    is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_selling_price_lists_one_retail
    ON selling_price_lists ((is_retail))
    WHERE is_retail = TRUE;

INSERT INTO selling_price_lists (code, name, description, is_retail, is_system)
VALUES
    ('RETAIL', 'Retail', 'Catalog retail price — product_valuation.selling_price', TRUE, TRUE),
    ('WHOLESALE', 'Wholesale', 'Independent wholesale selling prices', FALSE, TRUE),
    ('DISTRIBUTOR', 'Distributor', 'Independent distributor selling prices', FALSE, TRUE)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS selling_price_list_items (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    price_list_id  UUID NOT NULL REFERENCES selling_price_lists(id) ON DELETE CASCADE,
    product_id     UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    uom_id         UUID REFERENCES uoms(id) ON DELETE RESTRICT,
    unit_price     DECIMAL(15, 2) NOT NULL CHECK (unit_price >= 0),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_selling_price_list_items_base
    ON selling_price_list_items (price_list_id, product_id)
    WHERE uom_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_selling_price_list_items_uom
    ON selling_price_list_items (price_list_id, product_id, uom_id)
    WHERE uom_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_selling_price_list_items_product
    ON selling_price_list_items (product_id);

COMMENT ON TABLE selling_price_list_items IS
  'Independent prices for non-retail lists. uom_id NULL = reference/base UoM. Explicit UoM rows win over calculated conversion.';

ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS default_price_list_id UUID
        REFERENCES selling_price_lists(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_customers_default_price_list_id
    ON customers (default_price_list_id)
    WHERE default_price_list_id IS NOT NULL;

ALTER TABLE sales
    ADD COLUMN IF NOT EXISTS price_list_id UUID
        REFERENCES selling_price_lists(id) ON DELETE SET NULL;

COMMENT ON COLUMN sales.price_list_id IS
  'Sale-level commercial price list snapshot. Posted unit prices are never recalculated from this.';

INSERT INTO schema_version (version)
SELECT 676 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 676);

COMMIT;
