-- Migration 662: Bring generic file-attachment `documents` table into the numbered
-- tenant schema gate (previously only lived under dated migrations/).
--
-- Justification (Document Intelligence Increment 1 + existing DocumentService):
--   DocumentService already depends on `documents`. The dated file
--   shared/sql/migrations/20251204_create_documents_table.sql is outside
--   CURRENT_SCHEMA_VERSION / NUMBERED_MIGRATION application.
--   This migration is idempotent CREATE IF NOT EXISTS — no transaction-behavior change.
--
-- Document Intelligence staging state is stored in documents.metadata JSON
-- (key docIntelligence). No parallel attachment table is introduced.

CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    filename VARCHAR(255) NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    size BIGINT NOT NULL CHECK (size > 0),
    path TEXT NOT NULL,
    entity_type VARCHAR(50),
    entity_id UUID,
    uploaded_by UUID NOT NULL REFERENCES users(id),
    tags JSONB DEFAULT '[]',
    metadata JSONB DEFAULT '{}',
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_entity ON documents(entity_type, entity_id) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_documents_uploaded_by ON documents(uploaded_by) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_documents_created_at ON documents(created_at) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_documents_mime_type ON documents(mime_type) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_documents_filename ON documents(filename) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_documents_tags ON documents USING GIN(tags) WHERE is_active = true;

-- Expression indexes for DocInt staging queries (safe if metadata absent)
CREATE INDEX IF NOT EXISTS idx_documents_docint_status
  ON documents ((metadata->'docIntelligence'->>'status'))
  WHERE is_active = true AND entity_type = 'DOC_INTELLIGENCE';

CREATE INDEX IF NOT EXISTS idx_documents_docint_hash
  ON documents ((metadata->'docIntelligence'->>'contentHash'))
  WHERE is_active = true AND entity_type = 'DOC_INTELLIGENCE';

CREATE OR REPLACE FUNCTION update_documents_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

DROP TRIGGER IF EXISTS update_documents_updated_at_trigger ON documents;
CREATE TRIGGER update_documents_updated_at_trigger
    BEFORE UPDATE ON documents
    FOR EACH ROW
    EXECUTE FUNCTION update_documents_updated_at();

COMMENT ON TABLE documents IS 'Uploaded file attachments; DocInt staging uses entity_type DOC_INTELLIGENCE + metadata.docIntelligence';

INSERT INTO schema_version (version)
SELECT 662 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 662);
