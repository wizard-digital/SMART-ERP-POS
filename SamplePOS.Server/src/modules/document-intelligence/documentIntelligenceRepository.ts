import { Pool } from 'pg';
import {
  DOC_INTELLIGENCE_ENTITY_TYPE,
  DOC_INTELLIGENCE_METADATA_KEY,
  type DocIntelligenceClassification,
  type DocIntelligenceStatus,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import type { Document } from '../documents/documentRepository.js';

function parseJsonField<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === 'object') return value as T;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function mapRow(row: Record<string, unknown>): Document {
  return {
    id: String(row.id),
    filename: String(row.filename),
    originalName: String(row.originalName ?? row.original_name),
    mimeType: String(row.mimeType ?? row.mime_type),
    size: Number(row.size),
    path: String(row.path),
    entityType: row.entityType != null || row.entity_type != null
      ? String(row.entityType ?? row.entity_type)
      : undefined,
    entityId: row.entityId != null || row.entity_id != null
      ? String(row.entityId ?? row.entity_id)
      : undefined,
    uploadedBy: String(row.uploadedBy ?? row.uploaded_by),
    uploadedAt: String(row.uploadedAt ?? row.uploaded_at ?? row.created_at),
    tags: parseJsonField(row.tags, [] as string[]),
    metadata: parseJsonField(row.metadata, {} as Record<string, unknown>),
    isActive: row.isActive !== false && row.is_active !== false,
  };
}

const SELECT_COLS = `
  id, filename, original_name as "originalName", mime_type as "mimeType",
  size, path, entity_type as "entityType", entity_id as "entityId",
  uploaded_by as "uploadedBy", created_at as "uploadedAt", tags, metadata, is_active as "isActive"
`;

/**
 * Query helpers for DocInt staging rows stored in documents + metadata.
 * Does not introduce a parallel attachment table.
 */
export class DocumentIntelligenceRepository {
  constructor(private pool: Pool) {}

  async findById(id: string): Promise<Document | null> {
    const result = await this.pool.query(
      `SELECT ${SELECT_COLS}
       FROM documents
       WHERE id = $1 AND is_active = true AND entity_type = $2`,
      [id, DOC_INTELLIGENCE_ENTITY_TYPE],
    );
    if (!result.rows[0]) return null;
    return mapRow(result.rows[0]);
  }

  async findByContentHash(contentHash: string, excludeId?: string): Promise<Document[]> {
    const params: unknown[] = [DOC_INTELLIGENCE_ENTITY_TYPE, contentHash];
    let sql = `
      SELECT ${SELECT_COLS}
      FROM documents
      WHERE is_active = true
        AND entity_type = $1
        AND metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->>'contentHash' = $2
    `;
    if (excludeId) {
      params.push(excludeId);
      sql += ` AND id <> $${params.length}`;
    }
    sql += ' ORDER BY created_at DESC LIMIT 20';
    const result = await this.pool.query(sql, params);
    return result.rows.map(mapRow);
  }

  /**
   * Business-document duplicates (not physical hash).
   * Prefer fingerprint (supplier|doc#|currency); fall back to doc# + optional supplier/currency filters.
   */
  async findBusinessDuplicateHints(
    criteria: {
      fingerprint?: string | null;
      externalDocumentNumber?: string | null;
      supplierId?: string | null;
      supplierName?: string | null;
      currency?: string | null;
    },
    excludeId?: string,
  ): Promise<Document[]> {
    const fingerprint = criteria.fingerprint?.trim();
    const docNo = criteria.externalDocumentNumber?.trim();
    if (!fingerprint && !docNo) return [];

    const params: unknown[] = [DOC_INTELLIGENCE_ENTITY_TYPE];
    const where = [`is_active = true`, `entity_type = $1`];

    if (fingerprint) {
      params.push(fingerprint);
      where.push(
        `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->>'businessFingerprint' = $${params.length}`,
      );
    } else {
      params.push(docNo);
      where.push(
        `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'extraction'->'header'->>'externalDocumentNumber' = $${params.length}`,
      );
      if (criteria.supplierId?.trim()) {
        params.push(criteria.supplierId.trim());
        where.push(
          `(metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'matching'->'supplier'->>'supplierId' = $${params.length}
            OR metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'matching'->'supplier'->>'supplierId' IS NULL)`,
        );
      } else if (criteria.supplierName?.trim()) {
        params.push(criteria.supplierName.trim().toLowerCase());
        where.push(
          `(LOWER(COALESCE(metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'extraction'->'header'->>'supplierName','')) = $${params.length}
            OR COALESCE(metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'extraction'->'header'->>'supplierName','') = '')`,
        );
      }
      if (criteria.currency?.trim()) {
        params.push(criteria.currency.trim().toLowerCase());
        where.push(
          `(LOWER(COALESCE(metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'extraction'->'header'->>'currency','')) = $${params.length}
            OR COALESCE(metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'extraction'->'header'->>'currency','') = '')`,
        );
      }
    }

    if (excludeId) {
      params.push(excludeId);
      where.push(`id <> $${params.length}`);
    }

    const sql = `
      SELECT ${SELECT_COLS}
      FROM documents
      WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT 20
    `;
    const result = await this.pool.query(sql, params);
    return result.rows.map(mapRow);
  }

  async list(filters: {
    status?: DocIntelligenceStatus;
    classification?: DocIntelligenceClassification;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ documents: Document[]; total: number }> {
    const where = [`is_active = true`, `entity_type = $1`];
    const params: unknown[] = [DOC_INTELLIGENCE_ENTITY_TYPE];

    if (filters.status) {
      params.push(filters.status);
      where.push(`metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->>'status' = $${params.length}`);
    }
    if (filters.classification) {
      params.push(filters.classification);
      where.push(`metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->>'classification' = $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search}%`);
      where.push(`(original_name ILIKE $${params.length} OR filename ILIKE $${params.length})`);
    }

    const whereSql = where.join(' AND ');
    const countResult = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM documents WHERE ${whereSql}`,
      params,
    );

    params.push(filters.limit, filters.offset);
    const dataResult = await this.pool.query(
      `SELECT ${SELECT_COLS}
       FROM documents
       WHERE ${whereSql}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      documents: dataResult.rows.map(mapRow),
      total: countResult.rows[0]?.count ?? 0,
    };
  }
}
