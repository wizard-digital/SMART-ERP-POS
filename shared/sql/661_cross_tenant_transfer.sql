-- Migration 661: Cross-tenant goods transfer (signed .sptx packages)
--
-- Tenant A dispatches goods to Tenant B (separate database). The exported package is a
-- signed manifest (Ed25519). Tenant B imports it, resolves products against its own
-- catalogue, receives through the EXISTING goods_receipts workflow and posts through the
-- existing inventory posting engine.
--
-- This migration adds storage only. All posting goes through AccountingCore in the
-- service layer. No triggers write ledger rows.

-- ============================================================
-- 1. GL clearing account used by both legs
--    Sender:   DR 1350 / CR 1300  (inventory leaves the entity at cost)
--    Receiver: DR 1300 / CR 1350  (inventory arrives at transfer cost)
--    Settlement between legal entities is a finance decision (manual journal / AP-AR).
-- ============================================================
INSERT INTO accounts (
  "Id", "AccountCode", "AccountName", "AccountType", "NormalBalance",
  "IsPostingAccount", "IsActive", "Level", "CurrentBalance",
  "AllowManualPosting", "Description",
  "CreatedAt", "UpdatedAt"
)
SELECT
  gen_random_uuid(),
  '1350',
  'Inter-Entity Transfer Clearing',
  'ASSET',
  'DEBIT',
  true,
  true,
  2,
  0,
  true,
  'Clearing account for cross-tenant goods transfers (.sptx). Sender debits at dispatch, receiver credits at GRN posting. Settled by finance.',
  NOW(),
  NOW()
WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE "AccountCode" = '1350');

UPDATE accounts
SET "IsPostingAccount" = true,
    "IsActive" = true,
    "AllowedSources" = (
      SELECT ARRAY(
        SELECT DISTINCT unnest(
          COALESCE(accounts."AllowedSources", ARRAY[]::text[])
          || ARRAY['INVENTORY_MOVE', 'MANUAL_JOURNAL', 'SYSTEM_CORRECTION']::text[]
        )
      )
    ),
    "UpdatedAt" = NOW()
WHERE "AccountCode" = '1350';

-- ============================================================
-- 2. Tenant policy
-- ============================================================
ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS cross_tenant_product_create_policy TEXT NOT NULL DEFAULT 'MANAGER_APPROVAL';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'system_settings_ct_product_create_policy_chk'
  ) THEN
    ALTER TABLE system_settings
      ADD CONSTRAINT system_settings_ct_product_create_policy_chk
      CHECK (cross_tenant_product_create_policy IN ('MANAGER_APPROVAL', 'TRUSTED_SENDER_AUTO_CREATE'));
  END IF;
END $$;

-- ============================================================
-- 3. This tenant's signing keys
--    private_key_encrypted: AES-256-GCM ciphertext (base64 iv.tag.data) sealed with a
--    server-side secret (SPTX_KEY_ENCRYPTION_SECRET). Never exported, never returned by API.
-- ============================================================
CREATE TABLE IF NOT EXISTS cross_tenant_signing_keys (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key_id                 VARCHAR(128) NOT NULL UNIQUE,
  algorithm              VARCHAR(32)  NOT NULL DEFAULT 'Ed25519' CHECK (algorithm IN ('Ed25519')),
  public_key             TEXT         NOT NULL,
  fingerprint            CHAR(64)     NOT NULL UNIQUE,
  private_key_encrypted  TEXT         NOT NULL,
  encryption_scheme      VARCHAR(32)  NOT NULL DEFAULT 'AES-256-GCM',
  version                INTEGER      NOT NULL CHECK (version >= 1),
  status                 VARCHAR(16)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED')),
  created_by_id          UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  retired_at             TIMESTAMPTZ  NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_ct_signing_keys_single_active
  ON cross_tenant_signing_keys ((status)) WHERE status = 'ACTIVE';

-- ============================================================
-- 4. Trusted trading partners (other tenants) and their public keys
-- ============================================================
CREATE TABLE IF NOT EXISTS cross_tenant_trading_partners (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_tenant_id     UUID         NOT NULL,
  partner_name          VARCHAR(255) NOT NULL,
  partner_reference     VARCHAR(128) NOT NULL,
  public_key            TEXT         NOT NULL,
  key_fingerprint       CHAR(64)     NOT NULL,
  key_version           INTEGER      NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  key_algorithm         VARCHAR(32)  NOT NULL DEFAULT 'Ed25519' CHECK (key_algorithm IN ('Ed25519')),
  trust_status          VARCHAR(16)  NOT NULL DEFAULT 'PENDING' CHECK (trust_status IN ('PENDING', 'ACTIVE', 'REVOKED')),
  allow_inbound         BOOLEAN      NOT NULL DEFAULT true,
  allow_outbound        BOOLEAN      NOT NULL DEFAULT true,
  auto_create_products  BOOLEAN      NOT NULL DEFAULT false,
  effective_from        TIMESTAMPTZ  NULL,
  revoked_at            TIMESTAMPTZ  NULL,
  revoked_by_id         UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  revocation_reason     TEXT         NULL,
  approved_by_id        UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  approved_at           TIMESTAMPTZ  NULL,
  created_by_id         UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT ux_ct_partner_tenant_key UNIQUE (partner_tenant_id, key_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_ct_partners_tenant ON cross_tenant_trading_partners (partner_tenant_id);
CREATE INDEX IF NOT EXISTS idx_ct_partners_fingerprint ON cross_tenant_trading_partners (key_fingerprint);
-- One ACTIVE key per partner tenant at a time (rotation retires the previous one).
CREATE UNIQUE INDEX IF NOT EXISTS ux_ct_partners_active_tenant
  ON cross_tenant_trading_partners (partner_tenant_id) WHERE trust_status = 'ACTIVE';

-- ============================================================
-- 5. Sender: dispatch documents (business id = transfer UUID = id)
-- ============================================================
CREATE SEQUENCE IF NOT EXISTS cross_tenant_dispatch_seq START 1;

CREATE TABLE IF NOT EXISTS cross_tenant_dispatches (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_number      VARCHAR(40)  NOT NULL UNIQUE,
  partner_id           UUID         NOT NULL REFERENCES cross_tenant_trading_partners(id) ON DELETE RESTRICT,
  source_store_id      UUID NULL REFERENCES store_locations(id) ON DELETE RESTRICT,
  status               VARCHAR(32)  NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'DISPATCH_AUTHORIZED', 'EXPORTED', 'ACKNOWLEDGED', 'CANCELLED')),
  dispatch_date        DATE         NOT NULL DEFAULT CURRENT_DATE,
  notes                TEXT         NULL,
  dispatched_by_id     UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  dispatched_at        TIMESTAMPTZ  NULL,
  journal_entry_id     UUID         NULL,
  total_cost           NUMERIC(18,4) NOT NULL DEFAULT 0,
  manifest             JSONB        NULL,
  manifest_sha256      CHAR(64)     NULL,
  signing_key_id       UUID NULL REFERENCES cross_tenant_signing_keys(id) ON DELETE RESTRICT,
  signature_value      TEXT         NULL,
  exported_at          TIMESTAMPTZ  NULL,
  export_count         INTEGER      NOT NULL DEFAULT 0,
  acknowledged_at      TIMESTAMPTZ  NULL,
  acknowledgement      JSONB        NULL,
  cancelled_at         TIMESTAMPTZ  NULL,
  cancel_reason        TEXT         NULL,
  created_by_id        UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  version              INTEGER      NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_ct_dispatches_partner ON cross_tenant_dispatches (partner_id);
CREATE INDEX IF NOT EXISTS idx_ct_dispatches_status ON cross_tenant_dispatches (status);
CREATE INDEX IF NOT EXISTS idx_ct_dispatches_created ON cross_tenant_dispatches (created_at DESC);

CREATE TABLE IF NOT EXISTS cross_tenant_dispatch_lines (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id          UUID         NOT NULL REFERENCES cross_tenant_dispatches(id) ON DELETE CASCADE,
  line_number          INTEGER      NOT NULL CHECK (line_number >= 1),
  product_id           UUID         NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  sku                  VARCHAR(255) NOT NULL,
  barcode              VARCHAR(255) NULL,
  product_name         VARCHAR(255) NOT NULL,
  description          TEXT         NULL,
  category_name        VARCHAR(255) NULL,
  quantity_base        NUMERIC(18,4) NOT NULL CHECK (quantity_base > 0),
  base_uom_name        VARCHAR(100) NOT NULL,
  uom_id               UUID NULL REFERENCES uoms(id) ON DELETE RESTRICT,
  uom_name             VARCHAR(100) NULL,
  conversion_factor    NUMERIC(18,6) NOT NULL DEFAULT 1 CHECK (conversion_factor > 0),
  entered_qty          NUMERIC(18,4) NOT NULL CHECK (entered_qty > 0),
  inventory_batch_id   UUID NULL REFERENCES inventory_batches(id) ON DELETE SET NULL,
  lot_number           VARCHAR(100) NULL,
  expiry_date          DATE         NULL,
  manufacturing_date   DATE         NULL,
  unit_cost            NUMERIC(18,6) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  line_cost            NUMERIC(18,4) NOT NULL DEFAULT 0 CHECK (line_cost >= 0),
  consumed_layers      JSONB        NULL,
  notes                TEXT         NULL,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT ux_ct_dispatch_line_number UNIQUE (dispatch_id, line_number)
);

CREATE INDEX IF NOT EXISTS idx_ct_dispatch_lines_product ON cross_tenant_dispatch_lines (product_id);

-- ============================================================
-- 6. Receiver: imports (transfer UUID is the business identity — UNIQUE)
-- ============================================================
CREATE TABLE IF NOT EXISTS cross_tenant_transfer_imports (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_uuid             UUID         NOT NULL,
  partner_id                UUID         NOT NULL REFERENCES cross_tenant_trading_partners(id) ON DELETE RESTRICT,
  sender_tenant_id          UUID         NOT NULL,
  sender_tenant_slug        VARCHAR(128) NOT NULL,
  sender_name               VARCHAR(255) NOT NULL,
  dispatch_number           VARCHAR(64)  NOT NULL,
  dispatch_date             DATE         NOT NULL,
  package                   JSONB        NOT NULL,
  package_sha256            CHAR(64)     NOT NULL,
  manifest_sha256           CHAR(64)     NOT NULL,
  signature_key_fingerprint CHAR(64)     NOT NULL,
  signature_verified_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  destination_store_id      UUID NULL REFERENCES store_locations(id) ON DELETE RESTRICT,
  goods_receipt_id          UUID NULL REFERENCES goods_receipts(id) ON DELETE SET NULL,
  status                    VARCHAR(32)  NOT NULL DEFAULT 'IMPORTED'
    CHECK (status IN (
      'IMPORTED', 'PRODUCT_REVIEW_REQUIRED', 'READY_FOR_VERIFICATION', 'RECEIVING_IN_PROGRESS',
      'DISCREPANCY_REVIEW', 'RECEIVED_PENDING_POSTING', 'RECEIVED_POSTED', 'REJECTED', 'CANCELLED'
    )),
  imported_by_id            UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  imported_at               TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  posted_at                 TIMESTAMPTZ  NULL,
  cancelled_at              TIMESTAMPTZ  NULL,
  cancelled_by_id           UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  cancel_reason             TEXT         NULL,
  acknowledgement_count     INTEGER      NOT NULL DEFAULT 0,
  created_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  version                   INTEGER      NOT NULL DEFAULT 1,
  CONSTRAINT ux_ct_import_transfer_uuid UNIQUE (transfer_uuid)
);

CREATE INDEX IF NOT EXISTS idx_ct_imports_status ON cross_tenant_transfer_imports (status);
CREATE INDEX IF NOT EXISTS idx_ct_imports_partner ON cross_tenant_transfer_imports (partner_id);
CREATE INDEX IF NOT EXISTS idx_ct_imports_gr ON cross_tenant_transfer_imports (goods_receipt_id) WHERE goods_receipt_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ct_imports_imported_at ON cross_tenant_transfer_imports (imported_at DESC);

CREATE TABLE IF NOT EXISTS cross_tenant_transfer_import_lines (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id                 UUID         NOT NULL REFERENCES cross_tenant_transfer_imports(id) ON DELETE CASCADE,
  line_number               INTEGER      NOT NULL CHECK (line_number >= 1),
  -- Sender data: immutable copy of the signed manifest line
  sender_product_id         UUID         NOT NULL,
  sender_sku                VARCHAR(255) NOT NULL,
  sender_barcode            VARCHAR(255) NULL,
  sender_product_name       VARCHAR(255) NOT NULL,
  sender_description        TEXT         NULL,
  sender_category           VARCHAR(255) NULL,
  sender_qty_base           NUMERIC(18,4) NOT NULL CHECK (sender_qty_base > 0),
  sender_base_uom           VARCHAR(100) NOT NULL,
  sender_uom_name           VARCHAR(100) NULL,
  sender_conversion_factor  NUMERIC(18,6) NOT NULL DEFAULT 1,
  sender_entered_qty        NUMERIC(18,4) NOT NULL,
  sender_lot_number         VARCHAR(100) NULL,
  sender_expiry_date        DATE         NULL,
  sender_unit_cost          NUMERIC(18,6) NOT NULL DEFAULT 0,
  -- Receiver product resolution
  match_status              VARCHAR(32)  NOT NULL
    CHECK (match_status IN (
      'MATCHED_MAPPING', 'MATCHED_BARCODE', 'MATCHED_SKU', 'MATCHED_MANUAL',
      'MISSING_FROM_CATALOGUE', 'AMBIGUOUS_MATCH', 'INVALID_PRODUCT_DATA', 'UOM_INCOMPATIBLE'
    )),
  match_candidates          JSONB        NOT NULL DEFAULT '[]'::jsonb,
  match_reason              TEXT         NULL,
  local_product_id          UUID NULL REFERENCES products(id) ON DELETE RESTRICT,
  resolution_status         VARCHAR(16)  NOT NULL DEFAULT 'UNRESOLVED'
    CHECK (resolution_status IN ('UNRESOLVED', 'RESOLVED', 'HELD', 'REJECTED')),
  resolved_by_id            UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  resolved_at               TIMESTAMPTZ  NULL,
  hold_reason               TEXT         NULL,
  -- Receiver verification (never overwrites sender_* columns)
  observed_qty              NUMERIC(18,4) NULL CHECK (observed_qty IS NULL OR observed_qty >= 0),
  accepted_qty              NUMERIC(18,4) NULL CHECK (accepted_qty IS NULL OR accepted_qty >= 0),
  rejected_qty              NUMERIC(18,4) NULL CHECK (rejected_qty IS NULL OR rejected_qty >= 0),
  observed_lot_number       VARCHAR(100) NULL,
  observed_expiry_date      DATE         NULL,
  verified_by_id            UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  verified_at               TIMESTAMPTZ  NULL,
  goods_receipt_item_id     UUID NULL REFERENCES goods_receipt_items(id) ON DELETE SET NULL,
  created_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT ux_ct_import_line_number UNIQUE (import_id, line_number),
  CONSTRAINT chk_ct_import_line_accepted_le_observed
    CHECK (accepted_qty IS NULL OR observed_qty IS NULL OR accepted_qty <= observed_qty)
);

CREATE INDEX IF NOT EXISTS idx_ct_import_lines_import ON cross_tenant_transfer_import_lines (import_id);
CREATE INDEX IF NOT EXISTS idx_ct_import_lines_local_product ON cross_tenant_transfer_import_lines (local_product_id) WHERE local_product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ct_import_lines_gr_item ON cross_tenant_transfer_import_lines (goods_receipt_item_id) WHERE goods_receipt_item_id IS NOT NULL;

-- ============================================================
-- 7. Persistent sender product -> local product mappings (tenant scoped by DB)
-- ============================================================
CREATE TABLE IF NOT EXISTS cross_tenant_product_mappings (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_tenant_id     UUID         NOT NULL,
  sender_product_id    UUID         NOT NULL,
  sender_sku           VARCHAR(255) NOT NULL,
  sender_barcode       VARCHAR(255) NULL,
  sender_product_name  VARCHAR(255) NOT NULL,
  local_product_id     UUID         NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  mapping_source       VARCHAR(32)  NOT NULL
    CHECK (mapping_source IN ('AUTO_BARCODE', 'AUTO_SKU', 'MANUAL_MAP', 'CREATED_FROM_IMPORT', 'AUTO_CREATED')),
  is_active            BOOLEAN      NOT NULL DEFAULT true,
  first_import_id      UUID NULL REFERENCES cross_tenant_transfer_imports(id) ON DELETE SET NULL,
  created_by_id        UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT ux_ct_mapping_sender_product UNIQUE (sender_tenant_id, sender_product_id)
);

CREATE INDEX IF NOT EXISTS idx_ct_mappings_local_product ON cross_tenant_product_mappings (local_product_id);

-- ============================================================
-- 8. Discrepancies (separate from accepted quantity)
-- ============================================================
CREATE TABLE IF NOT EXISTS cross_tenant_transfer_discrepancies (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id            UUID         NOT NULL REFERENCES cross_tenant_transfer_imports(id) ON DELETE CASCADE,
  import_line_id       UUID         NOT NULL REFERENCES cross_tenant_transfer_import_lines(id) ON DELETE CASCADE,
  discrepancy_type     VARCHAR(32)  NOT NULL
    CHECK (discrepancy_type IN ('SHORTAGE', 'EXCESS', 'DAMAGE', 'WRONG_PRODUCT', 'WRONG_BATCH', 'EXPIRED_GOODS', 'UOM_MISMATCH', 'OTHER')),
  sender_qty           NUMERIC(18,4) NOT NULL,
  observed_qty         NUMERIC(18,4) NOT NULL,
  difference           NUMERIC(18,4) NOT NULL,
  notes                TEXT         NULL,
  status               VARCHAR(16)  NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'APPROVED', 'REJECTED')),
  recorded_by_id       UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  recorded_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  approved_by_id       UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  approved_at          TIMESTAMPTZ  NULL,
  resolution_notes     TEXT         NULL
);

CREATE INDEX IF NOT EXISTS idx_ct_discrepancies_import ON cross_tenant_transfer_discrepancies (import_id);
CREATE INDEX IF NOT EXISTS idx_ct_discrepancies_line ON cross_tenant_transfer_discrepancies (import_line_id);
CREATE INDEX IF NOT EXISTS idx_ct_discrepancies_open ON cross_tenant_transfer_discrepancies (import_id) WHERE status = 'OPEN';

-- ============================================================
-- 9. Transition / event history (both sides)
-- ============================================================
CREATE TABLE IF NOT EXISTS cross_tenant_transfer_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope           VARCHAR(16)  NOT NULL CHECK (scope IN ('DISPATCH', 'IMPORT', 'PARTNER', 'KEY')),
  entity_id       UUID         NOT NULL,
  event_type      VARCHAR(64)  NOT NULL,
  from_status     VARCHAR(32)  NULL,
  to_status       VARCHAR(32)  NULL,
  user_id         UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  user_role       VARCHAR(64)  NULL,
  correlation_id  VARCHAR(128) NULL,
  payload         JSONB        NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ct_events_entity ON cross_tenant_transfer_events (scope, entity_id, created_at);

-- ============================================================
-- 10. RBAC catalog entries for existing tenants (mirrors rbac/permissions.ts; pattern 642)
--     Existing keys reused: inventory.transfer.dispatch / receive / approve, purchasing.post,
--     inventory.create, inventory.read, purchasing.read.
-- ============================================================
INSERT INTO rbac_permissions_catalog (key, module, action, description)
VALUES
  ('inventory.transfer.import', 'inventory', 'create',
   'Import signed partner transfer packages (.sptx) into receiving'),
  ('inventory.transfer.resolve_products', 'inventory', 'update',
   'Map or create local products for imported partner transfer lines'),
  ('system.trading_partners', 'system', 'manage',
   'Manage trusted trading partners, signing keys and transfer policy')
ON CONFLICT (key) DO NOTHING;

INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
SELECT r.id, p.key, u.id
FROM rbac_roles r
CROSS JOIN (VALUES
  ('inventory.transfer.import'),
  ('inventory.transfer.resolve_products'),
  ('system.trading_partners')
) AS p(key)
CROSS JOIN LATERAL (
  SELECT id FROM users ORDER BY created_at NULLS LAST LIMIT 1
) u
WHERE r.name IN ('Super Administrator', 'Administrator', 'Admin', 'Super Admin', 'Manager', 'Store Manager')
ON CONFLICT (role_id, permission_key) DO NOTHING;

-- Warehouse Clerk: import + resolve (receiving operations), not partner administration.
INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
SELECT r.id, p.key, u.id
FROM rbac_roles r
CROSS JOIN (VALUES
  ('inventory.transfer.import'),
  ('inventory.transfer.resolve_products')
) AS p(key)
CROSS JOIN LATERAL (
  SELECT id FROM users ORDER BY created_at NULLS LAST LIMIT 1
) u
WHERE r.name IN ('Warehouse Clerk')
ON CONFLICT (role_id, permission_key) DO NOTHING;

-- ============================================================
-- 11. Version
-- ============================================================
INSERT INTO schema_version (version)
SELECT 661 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 661);
