-- Migration 677: Price-list default rules and product exclusions
--
-- Keeps existing selling_price_list_items as explicit overrides.
-- Lists start with default_method NONE so current tenants keep mapping-only behaviour
-- until an authorized user configures a rule.
-- Missing-price policy may be set per list; NULL inherits the tenant setting.

BEGIN;

ALTER TABLE selling_price_lists
  ADD COLUMN IF NOT EXISTS default_method VARCHAR(30) NOT NULL DEFAULT 'NONE';

ALTER TABLE selling_price_lists
  ADD COLUMN IF NOT EXISTS adjustment_value DECIMAL(15, 4);

ALTER TABLE selling_price_lists
  ADD COLUMN IF NOT EXISTS rounding_policy VARCHAR(20) NOT NULL DEFAULT 'HALF_UP';

ALTER TABLE selling_price_lists
  ADD COLUMN IF NOT EXISTS missing_price_policy VARCHAR(20);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_selling_price_lists_default_method'
  ) THEN
    ALTER TABLE selling_price_lists
      ADD CONSTRAINT chk_selling_price_lists_default_method
      CHECK (default_method IN ('NONE', 'DISCOUNT_PERCENT'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_selling_price_lists_rounding_policy'
  ) THEN
    ALTER TABLE selling_price_lists
      ADD CONSTRAINT chk_selling_price_lists_rounding_policy
      CHECK (rounding_policy IN ('HALF_UP', 'UP', 'DOWN', 'HALF_EVEN'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_selling_price_lists_missing_price_policy'
  ) THEN
    ALTER TABLE selling_price_lists
      ADD CONSTRAINT chk_selling_price_lists_missing_price_policy
      CHECK (
        missing_price_policy IS NULL
        OR missing_price_policy IN ('FALLBACK_RETAIL', 'STRICT')
      );
  END IF;
END $$;

COMMENT ON COLUMN selling_price_lists.default_method IS
  'NONE: mapping-only. DISCOUNT_PERCENT: unmapped eligible products use Inventory retail less adjustment_value percent.';
COMMENT ON COLUMN selling_price_lists.adjustment_value IS
  'Percent off Inventory retail when default_method is DISCOUNT_PERCENT.';
COMMENT ON COLUMN selling_price_lists.rounding_policy IS
  'Rounding applied to automatic list-rule prices.';
COMMENT ON COLUMN selling_price_lists.missing_price_policy IS
  'NULL inherits system_settings.multi_price_missing_policy. FALLBACK_RETAIL or STRICT otherwise.';

CREATE TABLE IF NOT EXISTS selling_price_list_exclusions (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    price_list_id  UUID NOT NULL REFERENCES selling_price_lists(id) ON DELETE CASCADE,
    product_id     UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (price_list_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_selling_price_list_exclusions_product
    ON selling_price_list_exclusions (product_id);

COMMENT ON TABLE selling_price_list_exclusions IS
  'Products excluded from a list automatic rule. Explicit list prices may still be maintained.';

INSERT INTO schema_version (version)
SELECT 677 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 677);

COMMIT;
