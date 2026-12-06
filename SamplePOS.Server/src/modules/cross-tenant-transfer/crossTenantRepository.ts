/**
 * Cross-tenant transfer repository — SQL only, no business rules.
 * Every function takes a Pool or PoolClient so services control transactions.
 */
import type { Pool, PoolClient } from 'pg';
import type {
  DiscrepancyStatus,
  DiscrepancyType,
  DispatchDocument,
  DispatchLine,
  DispatchStatus,
  ImportDiscrepancy,
  ImportDocument,
  ImportEvent,
  ImportLine,
  ImportStatus,
  LineResolutionStatus,
  MatchCandidate,
  ProductMatchStatus,
  SigningKeySummary,
  TradingPartner,
  TradingPartnerTrustStatus,
} from '../../../../shared/cross-tenant-transfer/index.js';
import { summarizeImport } from '../../../../shared/cross-tenant-transfer/index.js';

export type Db = Pool | PoolClient;

const num = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const dateOnly = (v: unknown): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

// ---------------------------------------------------------------------------
// Signing keys
// ---------------------------------------------------------------------------

export interface SigningKeyRow extends SigningKeySummary {
  privateKeyEncrypted: string;
}

function mapKey(r: Record<string, unknown>): SigningKeyRow {
  return {
    id: String(r.id),
    keyId: String(r.key_id),
    algorithm: String(r.algorithm),
    publicKey: String(r.public_key),
    fingerprint: String(r.fingerprint),
    version: num(r.version),
    status: r.status as SigningKeySummary['status'],
    createdAt: iso(r.created_at),
    retiredAt: isoOrNull(r.retired_at),
    privateKeyEncrypted: String(r.private_key_encrypted),
  };
}

export const signingKeyRepository = {
  async getActive(db: Db): Promise<SigningKeyRow | null> {
    const r = await db.query(`SELECT * FROM cross_tenant_signing_keys WHERE status = 'ACTIVE' LIMIT 1`);
    return r.rows[0] ? mapKey(r.rows[0]) : null;
  },
  async getById(db: Db, id: string): Promise<SigningKeyRow | null> {
    const r = await db.query(`SELECT * FROM cross_tenant_signing_keys WHERE id = $1`, [id]);
    return r.rows[0] ? mapKey(r.rows[0]) : null;
  },
  async list(db: Db): Promise<SigningKeyRow[]> {
    const r = await db.query(`SELECT * FROM cross_tenant_signing_keys ORDER BY version DESC`);
    return r.rows.map(mapKey);
  },
  async nextVersion(db: Db): Promise<number> {
    const r = await db.query<{ v: number | null }>(`SELECT MAX(version) AS v FROM cross_tenant_signing_keys`);
    return num(r.rows[0]?.v) + 1;
  },
  async retireActive(db: Db): Promise<void> {
    await db.query(`UPDATE cross_tenant_signing_keys SET status = 'RETIRED', retired_at = NOW() WHERE status = 'ACTIVE'`);
  },
  async insert(
    db: Db,
    k: { keyId: string; algorithm: string; publicKey: string; fingerprint: string; privateKeyEncrypted: string; encryptionScheme: string; version: number; createdBy: string | null },
  ): Promise<SigningKeyRow> {
    const r = await db.query(
      `INSERT INTO cross_tenant_signing_keys
         (key_id, algorithm, public_key, fingerprint, private_key_encrypted, encryption_scheme, version, status, created_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8) RETURNING *`,
      [k.keyId, k.algorithm, k.publicKey, k.fingerprint, k.privateKeyEncrypted, k.encryptionScheme, k.version, k.createdBy],
    );
    return mapKey(r.rows[0]);
  },
};

// ---------------------------------------------------------------------------
// Trading partners
// ---------------------------------------------------------------------------

function mapPartner(r: Record<string, unknown>): TradingPartner {
  return {
    id: String(r.id),
    partnerTenantId: String(r.partner_tenant_id),
    partnerName: String(r.partner_name),
    partnerReference: String(r.partner_reference),
    publicKey: String(r.public_key),
    keyFingerprint: String(r.key_fingerprint),
    keyVersion: num(r.key_version),
    keyAlgorithm: String(r.key_algorithm),
    trustStatus: r.trust_status as TradingPartnerTrustStatus,
    allowInbound: Boolean(r.allow_inbound),
    allowOutbound: Boolean(r.allow_outbound),
    autoCreateProducts: Boolean(r.auto_create_products),
    effectiveFrom: isoOrNull(r.effective_from),
    revokedAt: isoOrNull(r.revoked_at),
    revokedBy: r.revoked_by_id ? String(r.revoked_by_id) : null,
    revocationReason: r.revocation_reason ? String(r.revocation_reason) : null,
    approvedBy: r.approved_by_id ? String(r.approved_by_id) : null,
    approvedAt: isoOrNull(r.approved_at),
    createdBy: r.created_by_id ? String(r.created_by_id) : null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export const tradingPartnerRepository = {
  async list(db: Db): Promise<TradingPartner[]> {
    const r = await db.query(`SELECT * FROM cross_tenant_trading_partners ORDER BY partner_name ASC, key_version DESC`);
    return r.rows.map(mapPartner);
  },
  async getById(db: Db, id: string): Promise<TradingPartner | null> {
    const r = await db.query(`SELECT * FROM cross_tenant_trading_partners WHERE id = $1`, [id]);
    return r.rows[0] ? mapPartner(r.rows[0]) : null;
  },
  async lockById(db: Db, id: string): Promise<TradingPartner | null> {
    const r = await db.query(`SELECT * FROM cross_tenant_trading_partners WHERE id = $1 FOR UPDATE`, [id]);
    return r.rows[0] ? mapPartner(r.rows[0]) : null;
  },
  async findByTenantAndFingerprint(db: Db, partnerTenantId: string, fingerprint: string): Promise<TradingPartner | null> {
    const r = await db.query(
      `SELECT * FROM cross_tenant_trading_partners WHERE partner_tenant_id = $1 AND key_fingerprint = $2`,
      [partnerTenantId, fingerprint],
    );
    return r.rows[0] ? mapPartner(r.rows[0]) : null;
  },
  async findActiveByTenant(db: Db, partnerTenantId: string): Promise<TradingPartner | null> {
    const r = await db.query(
      `SELECT * FROM cross_tenant_trading_partners WHERE partner_tenant_id = $1 AND trust_status = 'ACTIVE'`,
      [partnerTenantId],
    );
    return r.rows[0] ? mapPartner(r.rows[0]) : null;
  },
  async insert(
    db: Db,
    p: {
      partnerTenantId: string; partnerName: string; partnerReference: string; publicKey: string; keyFingerprint: string;
      keyVersion: number; keyAlgorithm: string; trustStatus: TradingPartnerTrustStatus; allowInbound: boolean; allowOutbound: boolean;
      autoCreateProducts: boolean; createdBy: string | null; approvedBy: string | null;
    },
  ): Promise<TradingPartner> {
    const r = await db.query(
      `INSERT INTO cross_tenant_trading_partners
         (partner_tenant_id, partner_name, partner_reference, public_key, key_fingerprint, key_version, key_algorithm,
          trust_status, allow_inbound, allow_outbound, auto_create_products, created_by_id,
          approved_by_id, approved_at, effective_from)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text,$9,$10,$11,$12,$13,
               CASE WHEN $8::text = 'ACTIVE' THEN NOW() ELSE NULL END,
               CASE WHEN $8::text = 'ACTIVE' THEN NOW() ELSE NULL END)
       RETURNING *`,
      [
        p.partnerTenantId, p.partnerName, p.partnerReference, p.publicKey, p.keyFingerprint, p.keyVersion, p.keyAlgorithm,
        p.trustStatus, p.allowInbound, p.allowOutbound, p.autoCreateProducts, p.createdBy, p.approvedBy,
      ],
    );
    return mapPartner(r.rows[0]);
  },
  async setStatus(
    db: Db,
    id: string,
    status: TradingPartnerTrustStatus,
    actor: { userId: string | null; reason?: string | null },
  ): Promise<TradingPartner> {
    const r = await db.query(
      `UPDATE cross_tenant_trading_partners
       SET trust_status = $2::text,
           approved_by_id = CASE WHEN $2::text = 'ACTIVE' THEN $3::uuid ELSE approved_by_id END,
           approved_at = CASE WHEN $2::text = 'ACTIVE' THEN NOW() ELSE approved_at END,
           effective_from = CASE WHEN $2::text = 'ACTIVE' AND effective_from IS NULL THEN NOW() ELSE effective_from END,
           revoked_by_id = CASE WHEN $2::text = 'REVOKED' THEN $3::uuid ELSE revoked_by_id END,
           revoked_at = CASE WHEN $2::text = 'REVOKED' THEN NOW() ELSE revoked_at END,
           revocation_reason = CASE WHEN $2::text = 'REVOKED' THEN $4::text ELSE revocation_reason END,
           updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, status, actor.userId, actor.reason ?? null],
    );
    return mapPartner(r.rows[0]);
  },
  async updateFlags(
    db: Db,
    id: string,
    patch: { partnerName?: string; allowInbound?: boolean; allowOutbound?: boolean; autoCreateProducts?: boolean },
  ): Promise<TradingPartner> {
    const r = await db.query(
      `UPDATE cross_tenant_trading_partners
       SET partner_name = COALESCE($2, partner_name),
           allow_inbound = COALESCE($3, allow_inbound),
           allow_outbound = COALESCE($4, allow_outbound),
           auto_create_products = COALESCE($5, auto_create_products),
           updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, patch.partnerName ?? null, patch.allowInbound ?? null, patch.allowOutbound ?? null, patch.autoCreateProducts ?? null],
    );
    return mapPartner(r.rows[0]);
  },
};

// ---------------------------------------------------------------------------
// Dispatches (sender)
// ---------------------------------------------------------------------------

function mapDispatchLine(r: Record<string, unknown>): DispatchLine {
  return {
    id: String(r.id),
    dispatchId: String(r.dispatch_id),
    lineNumber: num(r.line_number),
    productId: String(r.product_id),
    sku: String(r.sku),
    barcode: r.barcode ? String(r.barcode) : null,
    productName: String(r.product_name),
    description: r.description ? String(r.description) : null,
    categoryName: r.category_name ? String(r.category_name) : null,
    quantityBase: num(r.quantity_base),
    baseUomName: String(r.base_uom_name),
    uomId: r.uom_id ? String(r.uom_id) : null,
    uomName: r.uom_name ? String(r.uom_name) : null,
    conversionFactor: num(r.conversion_factor) || 1,
    enteredQty: num(r.entered_qty),
    inventoryBatchId: r.inventory_batch_id ? String(r.inventory_batch_id) : null,
    lotNumber: r.lot_number ? String(r.lot_number) : null,
    expiryDate: dateOnly(r.expiry_date),
    manufacturingDate: dateOnly(r.manufacturing_date),
    unitCost: num(r.unit_cost),
    lineCost: num(r.line_cost),
    notes: r.notes ? String(r.notes) : null,
  };
}

function mapDispatch(r: Record<string, unknown>, lines: DispatchLine[]): DispatchDocument {
  return {
    id: String(r.id),
    dispatchNumber: String(r.dispatch_number),
    partnerId: String(r.partner_id),
    partnerName: String(r.partner_name ?? ''),
    partnerTenantId: String(r.partner_tenant_id ?? ''),
    sourceStoreId: r.source_store_id ? String(r.source_store_id) : null,
    sourceStoreName: r.source_store_name ? String(r.source_store_name) : null,
    status: r.status as DispatchStatus,
    notes: r.notes ? String(r.notes) : null,
    dispatchDate: dateOnly(r.dispatch_date) ?? '',
    dispatchedBy: r.dispatched_by_id ? String(r.dispatched_by_id) : null,
    dispatchedByName: r.dispatched_by_name ? String(r.dispatched_by_name) : null,
    dispatchedAt: isoOrNull(r.dispatched_at),
    journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
    totalCost: num(r.total_cost),
    manifestSha256: r.manifest_sha256 ? String(r.manifest_sha256) : null,
    exportedAt: isoOrNull(r.exported_at),
    exportCount: num(r.export_count),
    acknowledgedAt: isoOrNull(r.acknowledged_at),
    acknowledgement: (r.acknowledgement as DispatchDocument['acknowledgement']) ?? null,
    createdBy: r.created_by_id ? String(r.created_by_id) : null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    version: num(r.version),
    lineCount: lines.length > 0 ? lines.length : num(r.line_count),
    lines,
  };
}

const DISPATCH_SELECT = `
  SELECT d.*, tp.partner_name, tp.partner_tenant_id, sl.name AS source_store_name, u.full_name AS dispatched_by_name,
         (SELECT COUNT(*) FROM cross_tenant_dispatch_lines dl WHERE dl.dispatch_id = d.id) AS line_count
  FROM cross_tenant_dispatches d
  JOIN cross_tenant_trading_partners tp ON tp.id = d.partner_id
  LEFT JOIN store_locations sl ON sl.id = d.source_store_id
  LEFT JOIN users u ON u.id = d.dispatched_by_id`;

export interface DispatchRawRow {
  manifest: unknown;
  signature_value: string | null;
  signing_key_id: string | null;
  status: DispatchStatus;
}

export const dispatchRepository = {
  async nextNumber(db: Db): Promise<string> {
    const year = new Date().getFullYear();
    const r = await db.query<{ n: string }>(`SELECT nextval('cross_tenant_dispatch_seq')::text AS n`);
    return `XT-${year}-${String(r.rows[0]?.n ?? '1').padStart(5, '0')}`;
  },
  async list(db: Db, opts?: { status?: DispatchStatus; limit?: number }): Promise<DispatchDocument[]> {
    const params: unknown[] = [];
    let where = '';
    if (opts?.status) {
      params.push(opts.status);
      where = `WHERE d.status = $1`;
    }
    params.push(Math.min(Math.max(opts?.limit ?? 200, 1), 500));
    const r = await db.query(`${DISPATCH_SELECT} ${where} ORDER BY d.created_at DESC LIMIT $${params.length}`, params);
    return r.rows.map((row: Record<string, unknown>) => mapDispatch(row, []));
  },
  async getById(db: Db, id: string): Promise<DispatchDocument | null> {
    const r = await db.query(`${DISPATCH_SELECT} WHERE d.id = $1`, [id]);
    if (!r.rows[0]) return null;
    const l = await db.query(`SELECT * FROM cross_tenant_dispatch_lines WHERE dispatch_id = $1 ORDER BY line_number`, [id]);
    return mapDispatch(r.rows[0], l.rows.map(mapDispatchLine));
  },
  async lock(db: Db, id: string): Promise<{ status: DispatchStatus; version: number } | null> {
    const r = await db.query<{ status: DispatchStatus; version: number }>(
      `SELECT status, version FROM cross_tenant_dispatches WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return r.rows[0] ?? null;
  },
  async getRaw(db: Db, id: string): Promise<DispatchRawRow | null> {
    const r = await db.query<DispatchRawRow>(
      `SELECT manifest, signature_value, signing_key_id, status FROM cross_tenant_dispatches WHERE id = $1`,
      [id],
    );
    return r.rows[0] ?? null;
  },
  async insert(
    db: Db,
    d: { dispatchNumber: string; partnerId: string; sourceStoreId: string | null; dispatchDate: string; notes: string | null; createdBy: string },
  ): Promise<string> {
    const r = await db.query<{ id: string }>(
      `INSERT INTO cross_tenant_dispatches (dispatch_number, partner_id, source_store_id, dispatch_date, notes, created_by_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [d.dispatchNumber, d.partnerId, d.sourceStoreId, d.dispatchDate, d.notes, d.createdBy],
    );
    return r.rows[0].id;
  },
  async insertLine(
    db: Db,
    l: Omit<DispatchLine, 'id' | 'unitCost' | 'lineCost'> & { unitCost: number; lineCost: number },
  ): Promise<void> {
    await db.query(
      `INSERT INTO cross_tenant_dispatch_lines
         (dispatch_id, line_number, product_id, sku, barcode, product_name, description, category_name,
          quantity_base, base_uom_name, uom_id, uom_name, conversion_factor, entered_qty,
          inventory_batch_id, lot_number, expiry_date, manufacturing_date, unit_cost, line_cost, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [
        l.dispatchId, l.lineNumber, l.productId, l.sku, l.barcode, l.productName, l.description, l.categoryName,
        l.quantityBase, l.baseUomName, l.uomId, l.uomName, l.conversionFactor, l.enteredQty,
        l.inventoryBatchId, l.lotNumber, l.expiryDate, l.manufacturingDate, l.unitCost, l.lineCost, l.notes,
      ],
    );
  },
  async updateLineCost(
    db: Db,
    lineId: string,
    v: { unitCost: number; lineCost: number; lotNumber: string | null; expiryDate: string | null; consumedLayers: unknown },
  ): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_dispatch_lines
       SET unit_cost = $2, line_cost = $3, lot_number = COALESCE(lot_number, $4), expiry_date = COALESCE(expiry_date, $5), consumed_layers = $6
       WHERE id = $1`,
      [lineId, v.unitCost, v.lineCost, v.lotNumber, v.expiryDate, JSON.stringify(v.consumedLayers)],
    );
  },
  async markDispatched(
    db: Db,
    id: string,
    v: { userId: string; journalEntryId: string | null; totalCost: number; manifest: unknown; manifestSha256: string; signingKeyId: string; signatureValue: string },
  ): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_dispatches
       SET status = 'DISPATCH_AUTHORIZED', dispatched_by_id = $2, dispatched_at = NOW(), journal_entry_id = $3, total_cost = $4,
           manifest = $5::jsonb, manifest_sha256 = $6, signing_key_id = $7, signature_value = $8,
           updated_at = NOW(), version = version + 1
       WHERE id = $1`,
      [id, v.userId, v.journalEntryId, v.totalCost, JSON.stringify(v.manifest), v.manifestSha256, v.signingKeyId, v.signatureValue],
    );
  },
  async markExported(db: Db, id: string): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_dispatches
       SET status = CASE WHEN status = 'DISPATCH_AUTHORIZED' THEN 'EXPORTED' ELSE status END,
           exported_at = COALESCE(exported_at, NOW()), export_count = export_count + 1, updated_at = NOW()
       WHERE id = $1`,
      [id],
    );
  },
  async markCancelled(db: Db, id: string, reason: string): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_dispatches SET status = 'CANCELLED', cancelled_at = NOW(), cancel_reason = $2, updated_at = NOW(), version = version + 1 WHERE id = $1`,
      [id, reason],
    );
  },
  async markAcknowledged(db: Db, id: string, ack: unknown): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_dispatches SET status = 'ACKNOWLEDGED', acknowledged_at = NOW(), acknowledgement = $2::jsonb, updated_at = NOW(), version = version + 1 WHERE id = $1`,
      [id, JSON.stringify(ack)],
    );
  },
  async updateHeader(db: Db, id: string, v: { notes: string | null; dispatchDate: string | null; sourceStoreId: string | null | undefined; partnerId: string | undefined }): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_dispatches
       SET notes = $2, dispatch_date = COALESCE($3, dispatch_date),
           source_store_id = CASE WHEN $5::boolean THEN $4 ELSE source_store_id END,
           partner_id = COALESCE($6, partner_id),
           updated_at = NOW(), version = version + 1
       WHERE id = $1`,
      [id, v.notes, v.dispatchDate, v.sourceStoreId ?? null, v.sourceStoreId !== undefined, v.partnerId ?? null],
    );
  },
  async deleteLines(db: Db, id: string): Promise<void> {
    await db.query(`DELETE FROM cross_tenant_dispatch_lines WHERE dispatch_id = $1`, [id]);
  },
};

// ---------------------------------------------------------------------------
// Imports (receiver)
// ---------------------------------------------------------------------------

function mapDiscrepancy(r: Record<string, unknown>): ImportDiscrepancy {
  return {
    id: String(r.id),
    importId: String(r.import_id),
    importLineId: String(r.import_line_id),
    discrepancyType: r.discrepancy_type as DiscrepancyType,
    senderQty: num(r.sender_qty),
    observedQty: num(r.observed_qty),
    difference: num(r.difference),
    notes: r.notes ? String(r.notes) : null,
    status: r.status as DiscrepancyStatus,
    recordedBy: r.recorded_by_id ? String(r.recorded_by_id) : null,
    recordedAt: iso(r.recorded_at),
    approvedBy: r.approved_by_id ? String(r.approved_by_id) : null,
    approvedAt: isoOrNull(r.approved_at),
    resolutionNotes: r.resolution_notes ? String(r.resolution_notes) : null,
  };
}

function mapImportLine(r: Record<string, unknown>, discrepancies: ImportDiscrepancy[]): ImportLine {
  return {
    id: String(r.id),
    importId: String(r.import_id),
    lineNumber: num(r.line_number),
    senderProductId: String(r.sender_product_id),
    senderSku: String(r.sender_sku),
    senderBarcode: r.sender_barcode ? String(r.sender_barcode) : null,
    senderProductName: String(r.sender_product_name),
    senderDescription: r.sender_description ? String(r.sender_description) : null,
    senderCategory: r.sender_category ? String(r.sender_category) : null,
    senderQtyBase: num(r.sender_qty_base),
    senderBaseUom: String(r.sender_base_uom),
    senderUomName: r.sender_uom_name ? String(r.sender_uom_name) : null,
    senderConversionFactor: num(r.sender_conversion_factor) || 1,
    senderEnteredQty: num(r.sender_entered_qty),
    senderLotNumber: r.sender_lot_number ? String(r.sender_lot_number) : null,
    senderExpiryDate: dateOnly(r.sender_expiry_date),
    senderUnitCost: num(r.sender_unit_cost),
    matchStatus: r.match_status as ProductMatchStatus,
    matchCandidates: (r.match_candidates as MatchCandidate[]) ?? [],
    localProductId: r.local_product_id ? String(r.local_product_id) : null,
    localProductName: r.local_product_name ? String(r.local_product_name) : null,
    localSku: r.local_sku ? String(r.local_sku) : null,
    localBaseUomName: r.local_base_uom_name ? String(r.local_base_uom_name) : null,
    resolutionStatus: r.resolution_status as LineResolutionStatus,
    resolvedBy: r.resolved_by_id ? String(r.resolved_by_id) : null,
    resolvedAt: isoOrNull(r.resolved_at),
    holdReason: r.hold_reason ? String(r.hold_reason) : null,
    observedQty: numOrNull(r.observed_qty),
    acceptedQty: numOrNull(r.accepted_qty),
    rejectedQty: numOrNull(r.rejected_qty),
    observedLotNumber: r.observed_lot_number ? String(r.observed_lot_number) : null,
    observedExpiryDate: dateOnly(r.observed_expiry_date),
    verifiedBy: r.verified_by_id ? String(r.verified_by_id) : null,
    verifiedAt: isoOrNull(r.verified_at),
    goodsReceiptItemId: r.goods_receipt_item_id ? String(r.goods_receipt_item_id) : null,
    discrepancies,
  };
}

function mapImport(r: Record<string, unknown>, lines: ImportLine[]): ImportDocument {
  return {
    id: String(r.id),
    transferUuid: String(r.transfer_uuid),
    senderTenantId: String(r.sender_tenant_id),
    senderTenantSlug: String(r.sender_tenant_slug),
    senderName: String(r.sender_name),
    partnerId: String(r.partner_id),
    dispatchNumber: String(r.dispatch_number),
    dispatchDate: dateOnly(r.dispatch_date) ?? '',
    packageSha256: String(r.package_sha256),
    signatureKeyFingerprint: String(r.signature_key_fingerprint),
    signatureVerifiedAt: iso(r.signature_verified_at),
    destinationStoreId: r.destination_store_id ? String(r.destination_store_id) : null,
    destinationStoreName: r.destination_store_name ? String(r.destination_store_name) : null,
    goodsReceiptId: r.goods_receipt_id ? String(r.goods_receipt_id) : null,
    goodsReceiptNumber: r.goods_receipt_number ? String(r.goods_receipt_number) : null,
    goodsReceiptStatus: r.goods_receipt_status ? String(r.goods_receipt_status) : null,
    status: r.status as ImportStatus,
    importedBy: r.imported_by_id ? String(r.imported_by_id) : null,
    importedByName: r.imported_by_name ? String(r.imported_by_name) : null,
    importedAt: iso(r.imported_at),
    postedAt: isoOrNull(r.posted_at),
    cancelledAt: isoOrNull(r.cancelled_at),
    cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
    version: num(r.version),
    lines,
    summary: summarizeImport(lines),
  };
}

const IMPORT_SELECT = `
  SELECT i.*, sl.name AS destination_store_name, gr.receipt_number AS goods_receipt_number, gr.status AS goods_receipt_status,
         u.full_name AS imported_by_name
  FROM cross_tenant_transfer_imports i
  LEFT JOIN store_locations sl ON sl.id = i.destination_store_id
  LEFT JOIN goods_receipts gr ON gr.id = i.goods_receipt_id
  LEFT JOIN users u ON u.id = i.imported_by_id`;

const IMPORT_LINE_SELECT = `
  SELECT l.*, p.name AS local_product_name, p.sku AS local_sku, COALESCE(bu.symbol, bu.name) AS local_base_uom_name
  FROM cross_tenant_transfer_import_lines l
  LEFT JOIN products p ON p.id = l.local_product_id
  LEFT JOIN uoms bu ON bu.id = p.base_uom_id`;

export interface ImportLineRow {
  id: string;
  import_id: string;
  line_number: number;
  sender_product_id: string;
  sender_sku: string;
  sender_barcode: string | null;
  sender_product_name: string;
  sender_description: string | null;
  sender_category: string | null;
  sender_qty_base: string;
  sender_base_uom: string;
  sender_uom_name: string | null;
  sender_conversion_factor: string;
  sender_entered_qty: string;
  sender_lot_number: string | null;
  sender_expiry_date: Date | string | null;
  sender_unit_cost: string;
  match_status: ProductMatchStatus;
  match_candidates: MatchCandidate[];
  local_product_id: string | null;
  resolution_status: LineResolutionStatus;
  observed_qty: string | null;
  accepted_qty: string | null;
  goods_receipt_item_id: string | null;
}

export const importRepository = {
  async list(db: Db, opts?: { status?: ImportStatus; limit?: number }): Promise<ImportDocument[]> {
    const params: unknown[] = [];
    let where = '';
    if (opts?.status) {
      params.push(opts.status);
      where = `WHERE i.status = $1`;
    }
    params.push(Math.min(Math.max(opts?.limit ?? 200, 1), 500));
    const r = await db.query(`${IMPORT_SELECT} ${where} ORDER BY i.imported_at DESC LIMIT $${params.length}`, params);
    const docs: ImportDocument[] = [];
    for (const row of r.rows as Record<string, unknown>[]) {
      const lines = await importRepository.listLines(db, String(row.id));
      docs.push(mapImport(row, lines));
    }
    return docs;
  },
  async getById(db: Db, id: string): Promise<ImportDocument | null> {
    const r = await db.query(`${IMPORT_SELECT} WHERE i.id = $1`, [id]);
    if (!r.rows[0]) return null;
    return mapImport(r.rows[0], await importRepository.listLines(db, id));
  },
  async getByTransferUuid(db: Db, transferUuid: string): Promise<ImportDocument | null> {
    const r = await db.query(`${IMPORT_SELECT} WHERE i.transfer_uuid = $1`, [transferUuid]);
    if (!r.rows[0]) return null;
    return mapImport(r.rows[0], await importRepository.listLines(db, String(r.rows[0].id)));
  },
  async getByGoodsReceiptId(db: Db, goodsReceiptId: string): Promise<ImportDocument | null> {
    const r = await db.query(`${IMPORT_SELECT} WHERE i.goods_receipt_id = $1`, [goodsReceiptId]);
    if (!r.rows[0]) return null;
    return mapImport(r.rows[0], await importRepository.listLines(db, String(r.rows[0].id)));
  },
  async getStoredPackage(db: Db, id: string): Promise<unknown | null> {
    const r = await db.query<{ package: unknown }>(`SELECT package FROM cross_tenant_transfer_imports WHERE id = $1`, [id]);
    return r.rows[0]?.package ?? null;
  },
  async lock(db: Db, id: string): Promise<{ status: ImportStatus; goods_receipt_id: string | null; version: number } | null> {
    const r = await db.query<{ status: ImportStatus; goods_receipt_id: string | null; version: number }>(
      `SELECT status, goods_receipt_id, version FROM cross_tenant_transfer_imports WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return r.rows[0] ?? null;
  },
  async lockByGoodsReceiptId(db: Db, goodsReceiptId: string): Promise<{ id: string; status: ImportStatus } | null> {
    const r = await db.query<{ id: string; status: ImportStatus }>(
      `SELECT id, status FROM cross_tenant_transfer_imports WHERE goods_receipt_id = $1 FOR UPDATE`,
      [goodsReceiptId],
    );
    return r.rows[0] ?? null;
  },
  async listLines(db: Db, importId: string): Promise<ImportLine[]> {
    const l = await db.query(`${IMPORT_LINE_SELECT} WHERE l.import_id = $1 ORDER BY l.line_number`, [importId]);
    const d = await db.query(`SELECT * FROM cross_tenant_transfer_discrepancies WHERE import_id = $1 ORDER BY recorded_at`, [importId]);
    const byLine = new Map<string, ImportDiscrepancy[]>();
    for (const row of d.rows as Record<string, unknown>[]) {
      const disc = mapDiscrepancy(row);
      const arr = byLine.get(disc.importLineId) ?? [];
      arr.push(disc);
      byLine.set(disc.importLineId, arr);
    }
    return (l.rows as Record<string, unknown>[]).map((row) => mapImportLine(row, byLine.get(String(row.id)) ?? []));
  },
  async getLine(db: Db, importId: string, lineId: string, forUpdate = false): Promise<ImportLine | null> {
    const l = await db.query(
      `${IMPORT_LINE_SELECT} WHERE l.import_id = $1 AND l.id = $2 ${forUpdate ? 'FOR UPDATE OF l' : ''}`,
      [importId, lineId],
    );
    if (!l.rows[0]) return null;
    const d = await db.query(`SELECT * FROM cross_tenant_transfer_discrepancies WHERE import_line_id = $1 ORDER BY recorded_at`, [lineId]);
    return mapImportLine(l.rows[0], (d.rows as Record<string, unknown>[]).map(mapDiscrepancy));
  },
  /**
   * Inserts the import header. Relies on UNIQUE(transfer_uuid) — the caller handles 23505.
   */
  async insert(
    db: Db,
    v: {
      transferUuid: string; partnerId: string; senderTenantId: string; senderTenantSlug: string; senderName: string;
      dispatchNumber: string; dispatchDate: string; pkg: unknown; packageSha256: string; manifestSha256: string;
      signatureKeyFingerprint: string; destinationStoreId: string | null; importedBy: string;
    },
  ): Promise<string> {
    const r = await db.query<{ id: string }>(
      `INSERT INTO cross_tenant_transfer_imports
         (transfer_uuid, partner_id, sender_tenant_id, sender_tenant_slug, sender_name, dispatch_number, dispatch_date,
          package, package_sha256, manifest_sha256, signature_key_fingerprint, destination_store_id, imported_by_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,'IMPORTED') RETURNING id`,
      [
        v.transferUuid, v.partnerId, v.senderTenantId, v.senderTenantSlug, v.senderName, v.dispatchNumber, v.dispatchDate,
        JSON.stringify(v.pkg), v.packageSha256, v.manifestSha256, v.signatureKeyFingerprint, v.destinationStoreId, v.importedBy,
      ],
    );
    return r.rows[0].id;
  },
  async insertLine(
    db: Db,
    v: {
      importId: string; lineNumber: number; senderProductId: string; senderSku: string; senderBarcode: string | null;
      senderProductName: string; senderDescription: string | null; senderCategory: string | null; senderQtyBase: number;
      senderBaseUom: string; senderUomName: string | null; senderConversionFactor: number; senderEnteredQty: number;
      senderLotNumber: string | null; senderExpiryDate: string | null; senderUnitCost: number;
      matchStatus: ProductMatchStatus; matchCandidates: MatchCandidate[]; matchReason: string | null;
      localProductId: string | null; resolutionStatus: LineResolutionStatus; resolvedBy: string | null;
    },
  ): Promise<string> {
    const r = await db.query<{ id: string }>(
      `INSERT INTO cross_tenant_transfer_import_lines
         (import_id, line_number, sender_product_id, sender_sku, sender_barcode, sender_product_name, sender_description,
          sender_category, sender_qty_base, sender_base_uom, sender_uom_name, sender_conversion_factor, sender_entered_qty,
          sender_lot_number, sender_expiry_date, sender_unit_cost, match_status, match_candidates, match_reason,
          local_product_id, resolution_status, resolved_by_id, resolved_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21::text,$22,
               CASE WHEN $21::text = 'RESOLVED' THEN NOW() ELSE NULL END)
       RETURNING id`,
      [
        v.importId, v.lineNumber, v.senderProductId, v.senderSku, v.senderBarcode, v.senderProductName, v.senderDescription,
        v.senderCategory, v.senderQtyBase, v.senderBaseUom, v.senderUomName, v.senderConversionFactor, v.senderEnteredQty,
        v.senderLotNumber, v.senderExpiryDate, v.senderUnitCost, v.matchStatus, JSON.stringify(v.matchCandidates), v.matchReason,
        v.localProductId, v.resolutionStatus, v.resolvedBy,
      ],
    );
    return r.rows[0].id;
  },
  async resolveLine(
    db: Db,
    lineId: string,
    v: { localProductId: string; matchStatus: ProductMatchStatus; resolvedBy: string },
  ): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_transfer_import_lines
       SET local_product_id = $2, match_status = $3, resolution_status = 'RESOLVED', resolved_by_id = $4, resolved_at = NOW(),
           hold_reason = NULL, updated_at = NOW()
       WHERE id = $1`,
      [lineId, v.localProductId, v.matchStatus, v.resolvedBy],
    );
  },
  async holdLine(db: Db, lineId: string, v: { reason: string; userId: string }): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_transfer_import_lines
       SET resolution_status = 'HELD', hold_reason = $2, resolved_by_id = $3, resolved_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [lineId, v.reason, v.userId],
    );
  },
  async rejectLine(db: Db, lineId: string, v: { reason: string; userId: string }): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_transfer_import_lines
       SET resolution_status = 'REJECTED', hold_reason = $2, resolved_by_id = $3, resolved_at = NOW(),
           accepted_qty = 0, rejected_qty = COALESCE(observed_qty, 0), updated_at = NOW()
       WHERE id = $1`,
      [lineId, v.reason, v.userId],
    );
  },
  async setLineGoodsReceiptItem(db: Db, lineId: string, grItemId: string | null): Promise<void> {
    await db.query(`UPDATE cross_tenant_transfer_import_lines SET goods_receipt_item_id = $2, updated_at = NOW() WHERE id = $1`, [lineId, grItemId]);
  },
  async verifyLine(
    db: Db,
    lineId: string,
    v: { observedQty: number; acceptedQty: number; rejectedQty: number; observedLotNumber: string | null; observedExpiryDate: string | null; userId: string },
  ): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_transfer_import_lines
       SET observed_qty = $2, accepted_qty = $3, rejected_qty = $4, observed_lot_number = $5, observed_expiry_date = $6,
           verified_by_id = $7, verified_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [lineId, v.observedQty, v.acceptedQty, v.rejectedQty, v.observedLotNumber, v.observedExpiryDate, v.userId],
    );
  },
  async setGoodsReceipt(db: Db, importId: string, goodsReceiptId: string): Promise<void> {
    await db.query(`UPDATE cross_tenant_transfer_imports SET goods_receipt_id = $2, updated_at = NOW() WHERE id = $1`, [importId, goodsReceiptId]);
  },
  async setStatus(db: Db, importId: string, status: ImportStatus): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_transfer_imports
       SET status = $2::text, posted_at = CASE WHEN $2::text = 'RECEIVED_POSTED' THEN NOW() ELSE posted_at END,
           updated_at = NOW(), version = version + 1
       WHERE id = $1`,
      [importId, status],
    );
  },
  async markCancelled(db: Db, importId: string, v: { status: 'CANCELLED' | 'REJECTED'; reason: string; userId: string }): Promise<void> {
    await db.query(
      `UPDATE cross_tenant_transfer_imports
       SET status = $2, cancelled_at = NOW(), cancelled_by_id = $4, cancel_reason = $3, updated_at = NOW(), version = version + 1
       WHERE id = $1`,
      [importId, v.status, v.reason, v.userId],
    );
  },
  async bumpAcknowledgementCount(db: Db, importId: string): Promise<void> {
    await db.query(`UPDATE cross_tenant_transfer_imports SET acknowledgement_count = acknowledgement_count + 1 WHERE id = $1`, [importId]);
  },

  // Discrepancies
  async insertDiscrepancy(
    db: Db,
    v: { importId: string; lineId: string; type: DiscrepancyType; senderQty: number; observedQty: number; difference: number; notes: string | null; userId: string },
  ): Promise<ImportDiscrepancy> {
    const r = await db.query(
      `INSERT INTO cross_tenant_transfer_discrepancies
         (import_id, import_line_id, discrepancy_type, sender_qty, observed_qty, difference, notes, recorded_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [v.importId, v.lineId, v.type, v.senderQty, v.observedQty, v.difference, v.notes, v.userId],
    );
    return mapDiscrepancy(r.rows[0]);
  },
  /**
   * Remove OPEN discrepancies for a line. By default UOM_MISMATCH is kept: it is recorded when the
   * operator confirms a unit mismatch at mapping time and describes the product mapping, not the
   * physical count, so re-verifying quantities must not silently discard it.
   */
  async deleteOpenDiscrepanciesForLine(db: Db, lineId: string, opts?: { includeUomMismatch?: boolean }): Promise<void> {
    if (opts?.includeUomMismatch) {
      await db.query(`DELETE FROM cross_tenant_transfer_discrepancies WHERE import_line_id = $1 AND status = 'OPEN'`, [lineId]);
      return;
    }
    await db.query(`DELETE FROM cross_tenant_transfer_discrepancies WHERE import_line_id = $1 AND status = 'OPEN' AND discrepancy_type <> 'UOM_MISMATCH'`, [lineId]);
  },
  async getDiscrepancy(db: Db, importId: string, discrepancyId: string, forUpdate = false): Promise<ImportDiscrepancy | null> {
    const r = await db.query(
      `SELECT * FROM cross_tenant_transfer_discrepancies WHERE import_id = $1 AND id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`,
      [importId, discrepancyId],
    );
    return r.rows[0] ? mapDiscrepancy(r.rows[0]) : null;
  },
  async decideDiscrepancy(db: Db, id: string, v: { status: 'APPROVED' | 'REJECTED'; userId: string; resolutionNotes: string | null }): Promise<ImportDiscrepancy> {
    const r = await db.query(
      `UPDATE cross_tenant_transfer_discrepancies
       SET status = $2, approved_by_id = $3, approved_at = NOW(), resolution_notes = $4
       WHERE id = $1 RETURNING *`,
      [id, v.status, v.userId, v.resolutionNotes],
    );
    return mapDiscrepancy(r.rows[0]);
  },
  async countOpenDiscrepancies(db: Db, importId: string): Promise<number> {
    const r = await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM cross_tenant_transfer_discrepancies WHERE import_id = $1 AND status = 'OPEN'`, [importId]);
    return num(r.rows[0]?.c);
  },
};

// ---------------------------------------------------------------------------
// Product mappings
// ---------------------------------------------------------------------------

export interface ProductMappingRow {
  id: string;
  senderTenantId: string;
  senderProductId: string;
  senderSku: string;
  senderBarcode: string | null;
  senderProductName: string;
  localProductId: string;
  localProductName: string | null;
  localSku: string | null;
  mappingSource: string;
  isActive: boolean;
  createdAt: string;
}

export const productMappingRepository = {
  async findActive(db: Db, senderTenantId: string, senderProductId: string): Promise<ProductMappingRow | null> {
    const r = await db.query(
      `SELECT m.*, p.name AS local_product_name, p.sku AS local_sku
       FROM cross_tenant_product_mappings m LEFT JOIN products p ON p.id = m.local_product_id
       WHERE m.sender_tenant_id = $1 AND m.sender_product_id = $2 AND m.is_active = TRUE`,
      [senderTenantId, senderProductId],
    );
    return r.rows[0] ? mapMapping(r.rows[0]) : null;
  },
  async listForSender(db: Db, senderTenantId: string): Promise<ProductMappingRow[]> {
    const r = await db.query(
      `SELECT m.*, p.name AS local_product_name, p.sku AS local_sku
       FROM cross_tenant_product_mappings m LEFT JOIN products p ON p.id = m.local_product_id
       WHERE m.sender_tenant_id = $1 ORDER BY m.sender_product_name`,
      [senderTenantId],
    );
    return r.rows.map(mapMapping);
  },
  async upsert(
    db: Db,
    v: { senderTenantId: string; senderProductId: string; senderSku: string; senderBarcode: string | null; senderProductName: string; localProductId: string; mappingSource: string; firstImportId: string | null; userId: string },
  ): Promise<void> {
    await db.query(
      `INSERT INTO cross_tenant_product_mappings
         (sender_tenant_id, sender_product_id, sender_sku, sender_barcode, sender_product_name, local_product_id, mapping_source, first_import_id, created_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (sender_tenant_id, sender_product_id) DO UPDATE
         SET local_product_id = EXCLUDED.local_product_id, mapping_source = EXCLUDED.mapping_source, sender_sku = EXCLUDED.sender_sku,
             sender_barcode = EXCLUDED.sender_barcode, sender_product_name = EXCLUDED.sender_product_name, is_active = TRUE, updated_at = NOW()`,
      [v.senderTenantId, v.senderProductId, v.senderSku, v.senderBarcode, v.senderProductName, v.localProductId, v.mappingSource, v.firstImportId, v.userId],
    );
  },
  async deactivate(db: Db, id: string): Promise<void> {
    await db.query(`UPDATE cross_tenant_product_mappings SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, [id]);
  },
};

function mapMapping(r: Record<string, unknown>): ProductMappingRow {
  return {
    id: String(r.id),
    senderTenantId: String(r.sender_tenant_id),
    senderProductId: String(r.sender_product_id),
    senderSku: String(r.sender_sku),
    senderBarcode: r.sender_barcode ? String(r.sender_barcode) : null,
    senderProductName: String(r.sender_product_name),
    localProductId: String(r.local_product_id),
    localProductName: r.local_product_name ? String(r.local_product_name) : null,
    localSku: r.local_sku ? String(r.local_sku) : null,
    mappingSource: String(r.mapping_source),
    isActive: Boolean(r.is_active),
    createdAt: iso(r.created_at),
  };
}

// ---------------------------------------------------------------------------
// Catalogue lookups used by the matcher (tenant DB = tenant scope)
// ---------------------------------------------------------------------------

export interface CatalogueRow {
  productId: string;
  sku: string;
  barcode: string | null;
  name: string;
  baseUomName: string | null;
  isActive: boolean;
  productType: string | null;
}

const CATALOGUE_SELECT = `
  SELECT p.id AS product_id, p.sku, p.barcode, p.name, COALESCE(p.is_active, TRUE) AS is_active, p.product_type,
         COALESCE(bu.symbol, bu.name) AS base_uom_name
  FROM products p LEFT JOIN uoms bu ON bu.id = p.base_uom_id`;

function mapCatalogue(r: Record<string, unknown>): CatalogueRow {
  return {
    productId: String(r.product_id),
    sku: String(r.sku ?? ''),
    barcode: r.barcode ? String(r.barcode) : null,
    name: String(r.name),
    baseUomName: r.base_uom_name ? String(r.base_uom_name) : null,
    isActive: Boolean(r.is_active),
    productType: r.product_type ? String(r.product_type) : null,
  };
}

export const catalogueLookupRepository = {
  async byBarcode(db: Db, barcode: string): Promise<CatalogueRow[]> {
    const r = await db.query(`${CATALOGUE_SELECT} WHERE LOWER(TRIM(p.barcode)) = LOWER(TRIM($1))`, [barcode]);
    return r.rows.map(mapCatalogue);
  },
  async bySku(db: Db, sku: string): Promise<CatalogueRow[]> {
    const r = await db.query(`${CATALOGUE_SELECT} WHERE LOWER(TRIM(p.sku)) = LOWER(TRIM($1))`, [sku]);
    return r.rows.map(mapCatalogue);
  },
  async byId(db: Db, productId: string): Promise<CatalogueRow | null> {
    const r = await db.query(`${CATALOGUE_SELECT} WHERE p.id = $1`, [productId]);
    return r.rows[0] ? mapCatalogue(r.rows[0]) : null;
  },
};

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export const transferEventRepository = {
  async insert(
    db: Db,
    e: { scope: 'DISPATCH' | 'IMPORT' | 'PARTNER' | 'KEY'; entityId: string; eventType: string; fromStatus?: string | null; toStatus?: string | null; userId?: string | null; userRole?: string | null; correlationId?: string | null; payload?: Record<string, unknown> },
  ): Promise<void> {
    await db.query(
      // clock_timestamp() (not NOW()) so several events logged inside one transaction keep their true order in the timeline.
      `INSERT INTO cross_tenant_transfer_events (scope, entity_id, event_type, from_status, to_status, user_id, user_role, correlation_id, payload, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb, clock_timestamp())`,
      [e.scope, e.entityId, e.eventType, e.fromStatus ?? null, e.toStatus ?? null, e.userId ?? null, e.userRole ?? null, e.correlationId ?? null, JSON.stringify(e.payload ?? {})],
    );
  },
  async list(db: Db, scope: 'DISPATCH' | 'IMPORT' | 'PARTNER' | 'KEY', entityId: string): Promise<ImportEvent[]> {
    const r = await db.query(
      `SELECT * FROM cross_tenant_transfer_events WHERE scope = $1 AND entity_id = $2 ORDER BY created_at ASC`,
      [scope, entityId],
    );
    return (r.rows as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      scope: row.scope as ImportEvent['scope'],
      entityId: String(row.entity_id),
      eventType: String(row.event_type),
      fromStatus: row.from_status ? String(row.from_status) : null,
      toStatus: row.to_status ? String(row.to_status) : null,
      userId: row.user_id ? String(row.user_id) : null,
      userRole: row.user_role ? String(row.user_role) : null,
      correlationId: row.correlation_id ? String(row.correlation_id) : null,
      payload: (row.payload as Record<string, unknown>) ?? {},
      createdAt: iso(row.created_at),
    }));
  },
};

export const crossTenantSettingsRepository = {
  async getProductCreatePolicy(db: Db): Promise<string> {
    const r = await db.query<{ v: string | null }>(`SELECT cross_tenant_product_create_policy AS v FROM system_settings LIMIT 1`);
    return r.rows[0]?.v ?? 'MANAGER_APPROVAL';
  },
  async setProductCreatePolicy(db: Db, policy: string, userId: string): Promise<void> {
    await db.query(`UPDATE system_settings SET cross_tenant_product_create_policy = $1, updated_by_id = $2, updated_at = NOW()`, [policy, userId]);
  },
};
