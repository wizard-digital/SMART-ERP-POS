-- Migration 663: Supplier-scoped product mappings for Document Intelligence (Increment 2).
-- Distinct from partner-transfer mapping tables (those key by sender tenant + product UUID).
-- Does not post inventory/AP. Historical integrity via deactivate + new row (no silent overwrite).

CREATE TABLE IF NOT EXISTS supplier_product_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    supplier_id UUID NOT NULL REFERENCES suppliers("Id"),
    supplier_product_code TEXT NOT NULL,
    local_product_id UUID NOT NULL REFERENCES products(id),
    approved_description TEXT,
    pack_size TEXT,
    purchase_uom_id UUID REFERENCES uoms(id),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    approved_by UUID REFERENCES users(id),
    approved_at TIMESTAMPTZ,
    deactivated_by UUID REFERENCES users(id),
    deactivated_at TIMESTAMPTZ,
    source TEXT NOT NULL DEFAULT 'MANUAL_REVIEW'
      CHECK (source IN ('MANUAL_REVIEW', 'AUTO_SUGGEST_ACCEPTED', 'IMPORT')),
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_supplier_product_code_nonempty CHECK (length(trim(supplier_product_code)) > 0)
);

-- One active mapping per supplier + code (case-insensitive)
CREATE UNIQUE INDEX IF NOT EXISTS uq_supplier_product_mappings_active_code
  ON supplier_product_mappings (supplier_id, lower(trim(supplier_product_code)))
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_supplier_product_mappings_supplier
  ON supplier_product_mappings (supplier_id) WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_supplier_product_mappings_product
  ON supplier_product_mappings (local_product_id) WHERE is_active = TRUE;

COMMENT ON TABLE supplier_product_mappings IS
  'Tenant-scoped approved supplier product code → local product. DocInt matching SSOT; distinct from partner transfer mappings.';

INSERT INTO schema_version (version)
SELECT 663 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 663);
