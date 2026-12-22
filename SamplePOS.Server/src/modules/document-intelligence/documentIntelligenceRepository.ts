import { Pool } from 'pg';
import {
  DOC_INTELLIGENCE_ENTITY_TYPE,
  DOC_INTELLIGENCE_METADATA_KEY,
  type DocIntelligenceClassification,
  type DocIntelligenceStatus,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import type {
  DocIntLifecycleFilter,
  DocIntRetentionPolicy,
} from '../../../../shared/domain/documentIntelligenceLifecycleSsot.js';
import { tableHasColumn } from '../../db/schemaColumnCache.js';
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
  const uploaded = row.uploadedAt ?? row.uploaded_at ?? row.created_at;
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
    uploadedAt: uploaded instanceof Date ? uploaded.toISOString() : String(uploaded),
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

  /**
   * Uploads (any lifecycle stage, including purged evidence) carrying the same supplier document
   * number — case- and whitespace-insensitive. Supplier/date/amount comparison is done by the
   * shared duplicate classifier, so a different supplier with the same number is not a duplicate.
   */
  async findSameDocumentNumber(externalDocumentNumber: string, excludeId: string): Promise<Document[]> {
    const key = externalDocumentNumber.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!key) return [];
    const di = `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'`;
    const result = await this.pool.query(
      `SELECT ${SELECT_COLS}
       FROM documents
       WHERE is_active = true AND entity_type = $1
         AND regexp_replace(LOWER(TRIM(COALESCE(
               ${di}->'extraction'->'header'->>'externalDocumentNumber',
               ${di}->'lifecycle'->'purge'->'evidence'->'identity'->>'documentNumber'))), '\\s+', ' ', 'g') = $2
         AND id <> $3
       ORDER BY created_at ASC
       LIMIT 20`,
      [DOC_INTELLIGENCE_ENTITY_TYPE, key, excludeId],
    );
    return result.rows.map(mapRow);
  }

  /**
   * Live business records that depend on this upload. Any hit blocks archive and purge.
   * Reads PO links (stored link or the `DocInt staging <id>` note), their goods receipts,
   * supplier bills on those receipts, and journals referencing the PO/GR.
   */
  async findBusinessDependencies(
    documentId: string,
    linked: { purchaseOrderId?: string | null; goodsReceiptId?: string | null },
  ): Promise<string[]> {
    const reasons: string[] = [];
    const pos = await this.pool.query<{ id: string; order_number: string | null; status: string | null }>(
      `SELECT id::text, order_number, status FROM purchase_orders
        WHERE id::text = ANY($1::text[]) OR notes ILIKE $2
        ORDER BY created_at`,
      [[linked.purchaseOrderId].filter(Boolean), `%DocInt staging ${documentId}%`],
    );
    for (const po of pos.rows) {
      reasons.push(`Linked to purchase order ${po.order_number ?? po.id} (${po.status ?? 'unknown'}).`);
    }
    const poIds = pos.rows.map((r) => r.id);
    const grs = await this.pool.query<{ id: string; receipt_number: string | null; status: string | null }>(
      `SELECT id::text, receipt_number, status FROM goods_receipts
        WHERE id::text = ANY($1::text[]) OR purchase_order_id::text = ANY($2::text[])
        ORDER BY created_at`,
      [[linked.goodsReceiptId].filter(Boolean), poIds],
    );
    for (const gr of grs.rows) {
      reasons.push(`Linked to goods receipt ${gr.receipt_number ?? gr.id} (${gr.status ?? 'unknown'}).`);
    }
    const grIds = grs.rows.map((r) => r.id);
    const grNumbers = grs.rows.map((r) => r.receipt_number).filter((n): n is string => Boolean(n));
    if (grIds.length) {
      const hasLinks = await this.pool.query<{ r: string | null }>(
        `SELECT to_regclass('public.supplier_invoice_grn_links')::text AS r`,
      );
      const bills = await this.pool.query<{ num: string | null; status: string | null }>(
        `SELECT si."SupplierInvoiceNumber" AS num, si."Status" AS status
           FROM supplier_invoices si
          WHERE si.deleted_at IS NULL
            AND (si."InternalReferenceNumber" = ANY($2::text[])
                 ${hasLinks.rows[0]?.r ? `OR si."Id"::text IN (SELECT invoice_id::text FROM supplier_invoice_grn_links WHERE grn_id::text = ANY($1::text[]))` : ''})`,
        [grIds, grNumbers],
      );
      for (const b of bills.rows) {
        reasons.push(`Supplier bill ${b.num ?? '(no number)'} (${b.status ?? 'unknown'}) is on the linked goods receipt.`);
      }
    }
    const refIds = [...poIds, ...grIds];
    if (refIds.length) {
      const journals = await this.pool.query<{ num: string; type: string }>(
        `SELECT "TransactionNumber" AS num, "ReferenceType" AS type FROM ledger_transactions
          WHERE "ReferenceId"::text = ANY($1::text[]) ORDER BY "TransactionDate", "TransactionNumber"`,
        [refIds],
      );
      for (const j of journals.rows) {
        reasons.push(`Accounting journal ${j.num} (${j.type}) references the linked purchase order or goods receipt.`);
      }
    }
    return reasons;
  }

  /** Other document rows (any entity type, active or not) that point at the same stored file. */
  async findOtherFileReferences(path: string, excludeId: string): Promise<string[]> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT id::text FROM documents WHERE path = $1 AND id <> $2`,
      [path, excludeId],
    );
    return result.rows.map((r) => r.id);
  }

  /** Archived uploads not yet purged (purge candidates; eligibility is re-checked per row). */
  async findArchivedNotPurged(limit: number): Promise<Document[]> {
    const lc = `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'lifecycle'`;
    const result = await this.pool.query(
      `SELECT ${SELECT_COLS}
       FROM documents
       WHERE is_active = true AND entity_type = $1
         AND jsonb_typeof(${lc}->'archive') = 'object'
         AND COALESCE(${lc}->'purge'->>'status', '') <> 'COMPLETED'
       ORDER BY created_at ASC
       LIMIT $2`,
      [DOC_INTELLIGENCE_ENTITY_TYPE, limit],
    );
    return result.rows.map(mapRow);
  }

  /**
   * Claim a purge atomically. Succeeds only while the row is still archived, not under legal hold,
   * and not purged or claimed by another run (a stale claim with the same id may be resumed).
   */
  async claimPurge(id: string, claim: Record<string, unknown>, claimId: string): Promise<boolean> {
    const lc = `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'lifecycle'`;
    const result = await this.pool.query(
      `UPDATE documents
          SET metadata = jsonb_set(metadata, '{${DOC_INTELLIGENCE_METADATA_KEY},lifecycle,purge}', $2::jsonb, true),
              updated_at = NOW()
        WHERE id = $1 AND is_active = true AND entity_type = $3
          AND jsonb_typeof(${lc}->'archive') = 'object'
          AND jsonb_typeof(${lc}->'legalHold') IS DISTINCT FROM 'object'
          AND (jsonb_typeof(${lc}->'purge') IS DISTINCT FROM 'object'
               OR (${lc}->'purge'->>'status' = 'IN_PROGRESS' AND ${lc}->'purge'->>'claimId' = $4))`,
      [id, JSON.stringify(claim), DOC_INTELLIGENCE_ENTITY_TYPE, claimId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Governance write (cancel / archive / restore / legal hold / retention / duplicate override):
   * refused while a purge is claimed or done, so it can never race a purge.
   */
  async updateMetadataUnlessPurging(id: string, metadata: Record<string, unknown>): Promise<boolean> {
    const lc = `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'lifecycle'`;
    const result = await this.pool.query(
      `UPDATE documents SET metadata = $2::jsonb, updated_at = NOW()
        WHERE id = $1 AND is_active = true AND entity_type = $3
          AND jsonb_typeof(${lc}->'purge') IS DISTINCT FROM 'object'`,
      [id, JSON.stringify(metadata), DOC_INTELLIGENCE_ENTITY_TYPE],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /** Write the purged state, only if this run still holds the claim. */
  async completePurge(id: string, metadata: Record<string, unknown>, claimId: string): Promise<boolean> {
    const lc = `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->'lifecycle'`;
    const result = await this.pool.query(
      `UPDATE documents SET metadata = $2::jsonb, updated_at = NOW()
        WHERE id = $1 AND is_active = true AND entity_type = $3
          AND ${lc}->'purge'->>'status' = 'IN_PROGRESS' AND ${lc}->'purge'->>'claimId' = $4`,
      [id, JSON.stringify(metadata), DOC_INTELLIGENCE_ENTITY_TYPE, claimId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /** Tenant retention override (system_settings.document_retention_policy) when the column exists. */
  async findRetentionPolicyOverride(): Promise<Partial<DocIntRetentionPolicy> | null> {
    if (!(await tableHasColumn(this.pool, 'system_settings', 'document_retention_policy'))) return null;
    const result = await this.pool.query<{ p: Partial<DocIntRetentionPolicy> | null }>(
      `SELECT document_retention_policy AS p FROM system_settings LIMIT 1`,
    );
    return result.rows[0]?.p ?? null;
  }

  /** Light status read of a goods receipt (no items). */
  async findGoodsReceiptStatus(
    goodsReceiptId: string,
  ): Promise<{ status: string; receiptNumber: string | null } | null> {
    const result = await this.pool.query(
      `SELECT status, receipt_number AS "receiptNumber" FROM goods_receipts WHERE id = $1`,
      [goodsReceiptId],
    );
    return result.rows[0] ?? null;
  }

  async list(filters: {
    status?: DocIntelligenceStatus;
    classification?: DocIntelligenceClassification;
    lifecycle?: DocIntLifecycleFilter;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ documents: Document[]; total: number }> {
    const where = [`is_active = true`, `entity_type = $1`];
    const params: unknown[] = [DOC_INTELLIGENCE_ENTITY_TYPE];

    // Same stage rules as docIntLifecycleStage (shared/domain/documentIntelligenceLifecycleSsot).
    const di = `metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'`;
    // COALESCE: rows without lifecycle data must read as "not archived", never NULL.
    const archived = `COALESCE(jsonb_typeof(${di}->'lifecycle'->'archive') = 'object' OR ${di}->'lifecycle'->'purge'->>'status' = 'COMPLETED', false)`;
    const status = `${di}->>'status'`;
    switch (filters.lifecycle ?? 'all') {
      case 'active':
        where.push(`NOT ${archived} AND COALESCE(${status}, '') NOT IN ('CANCELLED', 'COMMITTED')`);
        break;
      case 'completed':
        where.push(`NOT ${archived} AND ${status} = 'COMMITTED'`);
        break;
      case 'cancelled':
        where.push(`NOT ${archived} AND ${status} = 'CANCELLED'`);
        break;
      case 'archived':
        where.push(archived);
        break;
      case 'all':
        break;
    }

    if (filters.status) {
      params.push(filters.status);
      where.push(`metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->>'status' = $${params.length}`);
    }
    if (filters.classification) {
      params.push(filters.classification);
      where.push(`metadata->'${DOC_INTELLIGENCE_METADATA_KEY}'->>'classification' = $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      const p = `$${params.length}`;
      where.push(
        `(original_name ILIKE ${p} OR filename ILIKE ${p}
          OR ${di}->'extraction'->'header'->>'externalDocumentNumber' ILIKE ${p}
          OR ${di}->'extraction'->'header'->>'supplierName' ILIKE ${p}
          OR ${di}->'lifecycle'->'purge'->'evidence'->'identity'->>'documentNumber' ILIKE ${p})`,
      );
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
