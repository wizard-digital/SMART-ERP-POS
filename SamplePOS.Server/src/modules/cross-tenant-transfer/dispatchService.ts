/**
 * Sender side: dispatch goods to a trusted partner tenant and export a signed .sptx.
 *
 * Posting (one transaction):
 *   - FEFO / pinned-lot consume via lotService (existing engine)
 *   - stock_movements TRANSFER_OUT, reference CROSS_TENANT_DISPATCH, posts_gl = true
 *   - GL via AccountingCore.createJournalEntry: DR 1350 Inter-Entity Transfer Clearing / CR 1300 Inventory
 *   - inventory coupling invariant asserted
 *   - manifest frozen + signed with the tenant's active Ed25519 key
 */
import type { Pool, PoolClient } from 'pg';
import Decimal from 'decimal.js';
import type { AuditContext } from '../../../../shared/types/audit.js';
import {
  CROSS_TENANT_DISPATCH_ECONOMIC_EVENT,
  CROSS_TENANT_DISPATCH_REFERENCE_TYPE,
  INTER_ENTITY_TRANSFER_CLEARING_ACCOUNT,
  SPTX_FORMAT,
  SPTX_HASH_ALGORITHM,
  SPTX_PACKAGE_VERSION,
  SPTX_SIGNATURE_ALGORITHM,
  SptxAcknowledgementManifestSchema,
  SptxManifestSchema,
  SptxPackageEnvelopeSchema,
  acknowledgementPackagePreflightError,
  canTransitionDispatch,
  canonicalJsonStringify,
  normalizeSptxPackagePayload,
  round6,
  type CreateDispatchInput,
  type DispatchDocument,
  type DispatchStatus,
  type SptxAcknowledgementManifest,
  type SptxManifest,
  type SptxManifestLine,
  type SptxPackage,
} from '../../../../shared/cross-tenant-transfer/index.js';
import { consumeStoreIdForIssue } from '../../../../shared/store-issue/issuePlan.js';
import { BusinessError, NotFoundError, ValidationError } from '../../middleware/errorHandler.js';
import { AccountingCore } from '../../services/accountingCore.js';
import * as glEntryService from '../../services/glEntryService.js';
import { assertInventoryCouplingUnchanged, captureInventoryCoupling } from '../../services/inventorySubledgerCoupling.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import { allocateNextMovementNumber } from '../../utils/documentNumberAllocation.js';
import { syncProductQuantity } from '../../utils/inventorySync.js';
import logger from '../../utils/logger.js';
import { Money } from '../../utils/money.js';
import * as auditService from '../audit/auditService.js';
import { lotService } from '../inventory-lot/lotService.js';
import { isMultistoreEnabled } from '../inventory/warehouse/multistoreSettings.js';
import { storeLocationRepository } from '../inventory/warehouse/storeLocationRepository.js';
import { assertStoreIssueStock, wrapConsumeStockError } from '../kitchen-production/storeIssueStock.js';
import { resolveCanonicalProductUom } from '../products/uomService.js';
import { dispatchRepository, signingKeyRepository, tradingPartnerRepository, transferEventRepository } from './crossTenantRepository.js';
import { signManifest, verifyManifestSignature, manifestHashMatches, sha256Hex } from './sptxCrypto.js';
import { tradingPartnerService, type Actor, type TenantIdentity } from './tradingPartnerService.js';

type Db = Pool | PoolClient;

interface ProductSnapshot {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  description: string | null;
  categoryName: string | null;
  baseUomId: string | null;
  baseUomName: string;
  productType: string;
  isActive: boolean;
}

async function loadProductSnapshot(db: Db, productId: string): Promise<ProductSnapshot> {
  const r = await db.query(
    `SELECT p.id, p.name, p.sku, p.barcode, p.description, p.product_type, COALESCE(p.is_active, TRUE) AS is_active,
            p.base_uom_id, COALESCE(bu.symbol, bu.name, 'EACH') AS base_uom_name,
            COALESCE(pc.name, p.category) AS category_name
     FROM products p
     LEFT JOIN uoms bu ON bu.id = p.base_uom_id
     LEFT JOIN product_categories pc ON pc.id = p.category_id
     WHERE p.id = $1`,
    [productId],
  );
  const row = r.rows[0];
  if (!row) throw new NotFoundError('Product');
  return {
    id: String(row.id),
    name: String(row.name),
    sku: String(row.sku ?? ''),
    barcode: row.barcode ? String(row.barcode) : null,
    description: row.description ? String(row.description) : null,
    categoryName: row.category_name ? String(row.category_name) : null,
    baseUomId: row.base_uom_id ? String(row.base_uom_id) : null,
    baseUomName: String(row.base_uom_name),
    productType: String(row.product_type ?? 'inventory'),
    isActive: Boolean(row.is_active),
  };
}

async function uomName(db: Db, uomId: string | null): Promise<string | null> {
  if (!uomId) return null;
  const r = await db.query<{ n: string | null }>(`SELECT COALESCE(symbol, name) AS n FROM uoms WHERE id = $1`, [uomId]);
  return r.rows[0]?.n ?? null;
}

async function loadBatch(db: Db, batchId: string, productId: string, forUpdate: boolean) {
  const r = await db.query<{ id: string; batch_number: string; expiry_date: Date | null; remaining_quantity: string; cost_price: string; status: string }>(
    `SELECT id, batch_number, expiry_date, remaining_quantity, cost_price, status::text AS status
     FROM inventory_batches WHERE id = $1 AND product_id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [batchId, productId],
  );
  if (!r.rows[0]) throw new ValidationError('Selected batch does not belong to this product');
  return r.rows[0];
}

async function validateSourceStore(db: Db, storeId: string | null, multistore: boolean): Promise<void> {
  if (multistore && !storeId) throw new ValidationError('Source store is required when multistore is enabled');
  if (!storeId) return;
  const store = await storeLocationRepository.getById(db, storeId);
  if (!store?.isActive) throw new ValidationError('Source store is not active');
  if (store.storeType !== 'MAIN' && store.storeType !== 'SELLING') {
    throw new ValidationError('Goods can only be dispatched from MAIN or SELLING stores');
  }
}

async function assertPartnerOutbound(db: Db, partnerId: string) {
  const partner = await tradingPartnerRepository.getById(db, partnerId);
  if (!partner) throw new NotFoundError('Trading partner');
  if (partner.trustStatus !== 'ACTIVE') {
    throw new BusinessError(`Trading partner ${partner.partnerName} is ${partner.trustStatus}`, 'ERR_CT_PARTNER_NOT_ACTIVE');
  }
  if (!partner.allowOutbound) {
    throw new BusinessError(`Outbound transfers to ${partner.partnerName} are disabled`, 'ERR_CT_PARTNER_OUTBOUND_DISABLED');
  }
  return partner;
}

async function writeLines(client: PoolClient, dispatchId: string, input: CreateDispatchInput): Promise<void> {
  let lineNumber = 0;
  const seen = new Set<string>();
  for (const line of input.lines) {
    lineNumber += 1;
    const product = await loadProductSnapshot(client, line.productId);
    if (!product.isActive) throw new ValidationError(`Product ${product.name} is inactive`);
    if (product.productType.toLowerCase() === 'service') {
      throw new ValidationError(`Cannot transfer service product "${product.name}"`);
    }
    const dedupeKey = `${line.productId}:${line.inventoryBatchId ?? ''}`;
    if (seen.has(dedupeKey)) throw new ValidationError(`Duplicate line for ${product.name}`);
    seen.add(dedupeKey);

    const uom = await resolveCanonicalProductUom(line.productId, line.uomId ?? null, client);
    const factor = uom.conversionFactor > 0 ? uom.conversionFactor : 1;
    const quantityBase = round6(line.quantity * factor);
    if (!(quantityBase > 0)) throw new ValidationError(`Quantity for ${product.name} must be positive`);

    let lotNumber: string | null = null;
    let expiryDate: string | null = null;
    if (line.inventoryBatchId) {
      const batch = await loadBatch(client, line.inventoryBatchId, line.productId, false);
      lotNumber = batch.batch_number;
      expiryDate = batch.expiry_date ? new Date(batch.expiry_date).toISOString().slice(0, 10) : null;
    }
    await dispatchRepository.insertLine(client, {
      dispatchId,
      lineNumber,
      productId: product.id,
      sku: product.sku,
      barcode: product.barcode,
      productName: product.name,
      description: product.description,
      categoryName: product.categoryName,
      quantityBase,
      baseUomName: product.baseUomName,
      uomId: line.uomId ?? null,
      uomName: line.uomId ? await uomName(client, line.uomId) : product.baseUomName,
      conversionFactor: factor,
      enteredQty: line.quantity,
      inventoryBatchId: line.inventoryBatchId ?? null,
      lotNumber,
      expiryDate,
      manufacturingDate: null,
      unitCost: 0,
      lineCost: 0,
      notes: line.notes ?? null,
    });
  }
}

async function insertDispatchMovement(
  client: PoolClient,
  p: { productId: string; batchId: string; quantityBase: number; unitCost: number; dispatchId: string; notes: string; userId: string; uomId: string | null; baseUomId: string | null; conversionFactor: number },
): Promise<void> {
  const movementNumber = await allocateNextMovementNumber(client);
  const factor = p.conversionFactor > 0 ? p.conversionFactor : 1;
  await client.query(
    `INSERT INTO stock_movements (
       movement_number, product_id, batch_id, movement_type, quantity, unit_cost,
       reference_type, reference_id, notes, created_by_id, economic_event, posts_gl,
       uom_id, base_uom_id, entered_qty, conversion_factor
     ) VALUES ($1,$2,$3,'TRANSFER_OUT',$4,$5,$6,$7,$8,$9,$10,true,$11,$12,$13,$14)`,
    [
      movementNumber, p.productId, p.batchId, p.quantityBase.toFixed(6), p.unitCost,
      CROSS_TENANT_DISPATCH_REFERENCE_TYPE, p.dispatchId, p.notes, p.userId, CROSS_TENANT_DISPATCH_ECONOMIC_EVENT,
      p.uomId, p.baseUomId, (p.quantityBase / factor).toFixed(6), factor,
    ],
  );
}

function buildManifest(doc: DispatchDocument, tenant: TenantIdentity, partner: { partnerTenantId: string; partnerReference: string; partnerName: string }, sourceStoreCode: string | null, currency: string | null, dispatchedByName: string | null, lines: Array<{ line: DispatchDocument['lines'][number]; unitCost: number }>): SptxManifest {
  const manifestLines: SptxManifestLine[] = lines.map(({ line, unitCost }) => ({
    lineNumber: line.lineNumber,
    senderProductId: line.productId,
    sku: line.sku,
    barcode: line.barcode,
    name: line.productName,
    description: line.description,
    category: line.categoryName,
    quantityBase: round6(line.quantityBase),
    baseUom: line.baseUomName,
    uom: line.uomName,
    conversionFactor: round6(line.conversionFactor),
    enteredQty: round6(line.enteredQty),
    lotNumber: line.lotNumber,
    expiryDate: line.expiryDate,
    manufacturingDate: line.manufacturingDate,
    unitCost: round6(unitCost),
    notes: line.notes,
  }));
  const totalCost = Money.toNumber(Money.round(manifestLines.reduce((s, l) => s.plus(new Decimal(l.unitCost).times(l.quantityBase)), new Decimal(0))));
  return {
    documentVersion: 1,
    transferUuid: doc.id,
    createdAt: new Date().toISOString(),
    sender: { tenantId: tenant.tenantId, tenantSlug: tenant.tenantSlug, tenantName: tenant.tenantName },
    destination: { tenantId: partner.partnerTenantId, tenantSlug: partner.partnerReference, tenantName: partner.partnerName },
    dispatch: {
      dispatchNumber: doc.dispatchNumber,
      dispatchDate: doc.dispatchDate,
      dispatchedBy: doc.dispatchedBy ?? doc.createdBy ?? 'unknown',
      dispatchedByName,
      sourceStoreCode,
      sourceStoreName: doc.sourceStoreName,
      notes: doc.notes,
      totalCost,
      currency,
    },
    lines: manifestLines,
  };
}

async function logEvent(db: Db, id: string, eventType: string, from: DispatchStatus | null, to: DispatchStatus | null, actor: Actor, payload: Record<string, unknown> = {}) {
  await transferEventRepository.insert(db, { scope: 'DISPATCH', entityId: id, eventType, fromStatus: from, toStatus: to, userId: actor.userId, userRole: actor.userRole ?? null, payload });
}

function auditCtx(actor: Actor): AuditContext {
  return actor.audit ?? { userId: actor.userId, userRole: actor.userRole ?? undefined };
}

export const dispatchService = {
  async list(pool: Pool, opts?: { status?: DispatchStatus; limit?: number }): Promise<DispatchDocument[]> {
    return dispatchRepository.list(pool, opts);
  },

  async getById(pool: Pool, id: string): Promise<DispatchDocument> {
    const doc = await dispatchRepository.getById(pool, id);
    if (!doc) throw new NotFoundError('Partner dispatch');
    return doc;
  },

  async createDraft(pool: Pool, input: CreateDispatchInput, actor: Actor): Promise<DispatchDocument> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await assertPartnerOutbound(client, input.partnerId);
      const multistore = await isMultistoreEnabled(client);
      await validateSourceStore(client, input.sourceStoreId ?? null, multistore);
      const dispatchNumber = await dispatchRepository.nextNumber(client);
      const id = await dispatchRepository.insert(client, {
        dispatchNumber,
        partnerId: input.partnerId,
        sourceStoreId: input.sourceStoreId ?? null,
        dispatchDate: input.dispatchDate ?? getBusinessDate(),
        notes: input.notes ?? null,
        createdBy: actor.userId,
      });
      await writeLines(client, id, input);
      await logEvent(client, id, 'DISPATCH_CREATED', null, 'DRAFT', actor, { lines: input.lines.length });
      await client.query('COMMIT');
      return (await dispatchRepository.getById(pool, id))!;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async updateDraft(pool: Pool, id: string, input: CreateDispatchInput, actor: Actor): Promise<DispatchDocument> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await dispatchRepository.lock(client, id);
      if (!lock) throw new NotFoundError('Partner dispatch');
      if (lock.status !== 'DRAFT') throw new BusinessError('Only DRAFT dispatches can be edited', 'ERR_CT_DISPATCH_STATUS');
      await assertPartnerOutbound(client, input.partnerId);
      const multistore = await isMultistoreEnabled(client);
      await validateSourceStore(client, input.sourceStoreId ?? null, multistore);
      await dispatchRepository.updateHeader(client, id, { notes: input.notes ?? null, dispatchDate: input.dispatchDate ?? null, sourceStoreId: input.sourceStoreId ?? null, partnerId: input.partnerId });
      await dispatchRepository.deleteLines(client, id);
      await writeLines(client, id, input);
      await logEvent(client, id, 'DISPATCH_UPDATED', 'DRAFT', 'DRAFT', actor, { lines: input.lines.length });
      await client.query('COMMIT');
      return (await dispatchRepository.getById(pool, id))!;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  async cancel(pool: Pool, id: string, reason: string, actor: Actor): Promise<DispatchDocument> {
    if (!reason?.trim()) throw new ValidationError('Cancel reason is required');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await dispatchRepository.lock(client, id);
      if (!lock) throw new NotFoundError('Partner dispatch');
      if (!canTransitionDispatch(lock.status, 'CANCELLED')) {
        throw new BusinessError(`Cannot cancel a dispatch in status ${lock.status}. Posted dispatches require a partner return.`, 'ERR_CT_DISPATCH_STATUS');
      }
      await dispatchRepository.markCancelled(client, id, reason);
      await logEvent(client, id, 'DISPATCH_CANCELLED', lock.status, 'CANCELLED', actor, { reason });
      await client.query('COMMIT');
      return (await dispatchRepository.getById(pool, id))!;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  /**
   * Authorize + post the dispatch: consume stock, record movements, post GL, freeze and sign the manifest.
   * Idempotency: row lock + status check; GL idempotencyKey CROSS_TENANT_DISPATCH-<id>.
   */
  async dispatch(pool: Pool, tenant: TenantIdentity, id: string, actor: Actor): Promise<DispatchDocument> {
    const signingKey = await tradingPartnerService.ensureActiveSigningKey(pool, tenant, actor);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await dispatchRepository.lock(client, id);
      if (!lock) throw new NotFoundError('Partner dispatch');
      if (!canTransitionDispatch(lock.status, 'DISPATCH_AUTHORIZED')) {
        throw new BusinessError(`Dispatch is already ${lock.status}`, 'ERR_CT_DISPATCH_STATUS');
      }
      const doc = (await dispatchRepository.getById(client, id))!;
      if (doc.lines.length === 0) throw new ValidationError('Dispatch has no lines');
      const partner = await assertPartnerOutbound(client, doc.partnerId);
      const multistore = await isMultistoreEnabled(client);
      await validateSourceStore(client, doc.sourceStoreId, multistore);
      const consumeStoreId = consumeStoreIdForIssue(multistore, doc.sourceStoreId);

      const couplingBefore = await captureInventoryCoupling(client);
      let totalCost = new Decimal(0);
      const costedLines: Array<{ line: DispatchDocument['lines'][number]; unitCost: number }> = [];

      for (const line of doc.lines) {
        const product = await loadProductSnapshot(client, line.productId);
        if (!product.isActive) throw new ValidationError(`Product ${product.name} is inactive`);

        if (line.inventoryBatchId) {
          const batch = await loadBatch(client, line.inventoryBatchId, line.productId, true);
          if (batch.status !== 'ACTIVE') {
            throw new ValidationError(`Batch ${batch.batch_number} of ${product.name} is ${batch.status} and cannot be dispatched`);
          }
          if (Number(batch.remaining_quantity) + 1e-6 < line.quantityBase) {
            throw new ValidationError(`Batch ${batch.batch_number} of ${product.name} has ${Number(batch.remaining_quantity)} available, ${line.quantityBase} requested`);
          }
        } else {
          await assertStoreIssueStock(client, { productId: line.productId, productName: product.name, issuedQty: line.quantityBase, storeLocationId: doc.sourceStoreId, multistore });
        }

        let consumed;
        try {
          consumed = await lotService.consumeLot(client, {
            productId: line.productId,
            quantity: line.quantityBase,
            storeLocationId: consumeStoreId,
            specificLotId: line.inventoryBatchId,
            selectionPolicy: line.inventoryBatchId ? 'MANUAL' : 'FEFO',
            referenceType: CROSS_TENANT_DISPATCH_REFERENCE_TYPE,
            referenceId: doc.id,
            userId: actor.userId,
            productName: product.name,
            recordMovement: false,
            syncProduct: false,
          });
        } catch (err) {
          return wrapConsumeStockError(err, { productName: product.name, requested: line.quantityBase, available: 0, storeLabel: doc.sourceStoreName ?? 'company stock' });
        }
        if (consumed.shortfall > 1e-6) {
          throw new ValidationError(`Insufficient stock for ${product.name}: short by ${consumed.shortfall}`);
        }
        const lineCost = Money.parseDb(consumed.totalCost);
        totalCost = totalCost.plus(lineCost);
        const unitCost = line.quantityBase > 0 ? Number(lineCost.div(line.quantityBase).toFixed(6)) : 0;

        for (const layer of consumed.layers) {
          await insertDispatchMovement(client, {
            productId: line.productId,
            batchId: layer.lotId,
            quantityBase: Number(layer.quantity),
            unitCost: layer.costPrice,
            dispatchId: doc.id,
            notes: `Partner dispatch ${doc.dispatchNumber} → ${partner.partnerName} — ${product.name}`,
            userId: actor.userId,
            uomId: line.uomId,
            baseUomId: product.baseUomId,
            conversionFactor: line.conversionFactor,
          });
        }
        await syncProductQuantity(client, line.productId);

        const firstLayer = consumed.layers[0];
        let lotNumber = line.lotNumber;
        let expiryDate = line.expiryDate;
        if (!lotNumber && consumed.layers.length === 1 && firstLayer) {
          lotNumber = firstLayer.lotNumber ?? null;
          const b = await client.query<{ expiry_date: Date | null }>(`SELECT expiry_date FROM inventory_batches WHERE id = $1`, [firstLayer.lotId]);
          expiryDate = b.rows[0]?.expiry_date ? new Date(b.rows[0].expiry_date).toISOString().slice(0, 10) : null;
        }
        await dispatchRepository.updateLineCost(client, line.id, {
          unitCost,
          lineCost: Money.toNumber(Money.round(lineCost)),
          lotNumber,
          expiryDate,
          consumedLayers: consumed.layers.map((l) => ({ lotId: l.lotId, lotNumber: l.lotNumber, quantity: l.quantity, costPrice: l.costPrice })),
        });
        costedLines.push({ line: { ...line, lotNumber, expiryDate }, unitCost });
      }

      const totalCostNum = Money.toNumber(Money.round(totalCost));
      let journalEntryId: string | null = null;
      if (totalCostNum > 0) {
        const result = await AccountingCore.createJournalEntry(
          {
            entryDate: doc.dispatchDate || getBusinessDate(),
            description: `Partner dispatch ${doc.dispatchNumber} to ${partner.partnerName}`,
            referenceType: CROSS_TENANT_DISPATCH_REFERENCE_TYPE,
            referenceId: doc.id,
            referenceNumber: doc.dispatchNumber,
            lines: [
              { accountCode: INTER_ENTITY_TRANSFER_CLEARING_ACCOUNT, description: `Inter-entity transfer ${doc.dispatchNumber} → ${partner.partnerName}`, debitAmount: totalCostNum, creditAmount: 0 },
              { accountCode: glEntryService.AccountCodes.INVENTORY, description: `Inventory dispatched ${doc.dispatchNumber}`, debitAmount: 0, creditAmount: totalCostNum },
            ],
            userId: actor.userId,
            idempotencyKey: `${CROSS_TENANT_DISPATCH_REFERENCE_TYPE}-${doc.id}`,
            source: 'INVENTORY_MOVE',
          },
          undefined,
          client,
        );
        journalEntryId = result.transactionId;
      }

      const sourceStore = doc.sourceStoreId ? await storeLocationRepository.getById(client, doc.sourceStoreId) : null;
      const currencyRes = await client.query<{ c: string | null }>(`SELECT currency_code AS c FROM system_settings LIMIT 1`);
      const userRes = await client.query<{ n: string | null }>(`SELECT full_name AS n FROM users WHERE id = $1`, [actor.userId]);
      const manifest = buildManifest(
        { ...doc, dispatchedBy: actor.userId },
        tenant,
        partner,
        sourceStore?.code ?? null,
        currencyRes.rows[0]?.c ?? null,
        userRes.rows[0]?.n ?? null,
        costedLines,
      );
      const parsed = SptxManifestSchema.safeParse(manifest);
      if (!parsed.success) {
        throw new BusinessError(`Manifest failed validation: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, 'ERR_CT_MANIFEST_INVALID');
      }
      const signed = signManifest(parsed.data, signingKey.privateKeyEncrypted);

      await dispatchRepository.markDispatched(client, doc.id, {
        userId: actor.userId,
        journalEntryId,
        totalCost: totalCostNum,
        manifest: parsed.data,
        manifestSha256: signed.manifestSha256,
        signingKeyId: signingKey.id,
        signatureValue: signed.signature,
      });
      await logEvent(client, doc.id, 'DISPATCH_AUTHORIZED', 'DRAFT', 'DISPATCH_AUTHORIZED', actor, { totalCost: totalCostNum, journalEntryId, manifestSha256: signed.manifestSha256, keyFingerprint: signingKey.fingerprint });

      assertInventoryCouplingUnchanged(couplingBefore, await captureInventoryCoupling(client), `partner dispatch ${doc.dispatchNumber}`);
      await client.query('COMMIT');

      await auditService.logAction(
        pool,
        {
          entityType: 'INVENTORY_ADJUSTMENT',
          entityId: doc.id,
          entityNumber: doc.dispatchNumber,
          action: 'FINALIZE',
          actionDetails: `Partner dispatch ${doc.dispatchNumber} posted to ${partner.partnerName}: ${doc.lines.length} lines, cost ${totalCostNum}`,
          severity: 'WARNING',
          category: 'INVENTORY',
          tags: ['cross-tenant', 'dispatch', 'post'],
        },
        auditCtx(actor),
      );
      logger.info('Partner dispatch posted', { dispatchId: doc.id, dispatchNumber: doc.dispatchNumber, totalCost: totalCostNum, journalEntryId });
      return (await dispatchRepository.getById(pool, id))!;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  /** Build the .sptx package from the frozen manifest. Re-export is allowed and counted. */
  async exportPackage(pool: Pool, id: string, actor: Actor): Promise<{ fileName: string; pkg: SptxPackage }> {
    const raw = await dispatchRepository.getRaw(pool, id);
    if (!raw) throw new NotFoundError('Partner dispatch');
    if (raw.status !== 'DISPATCH_AUTHORIZED' && raw.status !== 'EXPORTED' && raw.status !== 'ACKNOWLEDGED') {
      throw new BusinessError('Dispatch must be posted before export', 'ERR_CT_DISPATCH_STATUS');
    }
    if (!raw.manifest || !raw.signature_value || !raw.signing_key_id) {
      throw new BusinessError('Dispatch has no signed manifest', 'ERR_CT_DISPATCH_UNSIGNED');
    }
    const key = await signingKeyRepository.getById(pool, raw.signing_key_id);
    if (!key) throw new BusinessError('Signing key not found', 'ERR_CT_KEY_MISSING');
    const manifest = SptxManifestSchema.parse(raw.manifest);
    // Defensive: the stored signature must verify against the stored public key before we hand it out.
    if (!verifyManifestSignature(manifest, raw.signature_value, key.publicKey)) {
      throw new BusinessError('Stored manifest signature does not verify — refusing to export', 'ERR_CT_SIGNATURE_INVALID');
    }
    const pkg: SptxPackage = {
      format: SPTX_FORMAT,
      version: SPTX_PACKAGE_VERSION,
      kind: 'TRANSFER',
      manifest,
      integrity: { algorithm: SPTX_HASH_ALGORITHM, manifestSha256: sha256Hex(Buffer.from(canonicalJsonStringify(manifest), 'utf8')) },
      signature: { algorithm: SPTX_SIGNATURE_ALGORITHM, keyId: key.keyId, keyFingerprint: key.fingerprint, keyVersion: key.version, value: raw.signature_value },
    };
    await dispatchRepository.markExported(pool, id);
    await transferEventRepository.insert(pool, { scope: 'DISPATCH', entityId: id, eventType: 'DISPATCH_EXPORTED', fromStatus: raw.status, toStatus: 'EXPORTED', userId: actor.userId, userRole: actor.userRole ?? null, payload: { manifestSha256: pkg.integrity.manifestSha256 } });
    await auditService.logAction(
      pool,
      { entityType: 'INVENTORY_ADJUSTMENT', entityId: id, entityNumber: manifest.dispatch.dispatchNumber, action: 'EXPORT', actionDetails: `Partner dispatch ${manifest.dispatch.dispatchNumber} exported as .sptx (sha256 ${pkg.integrity.manifestSha256.slice(0, 16)}…)`, severity: 'INFO', category: 'INVENTORY', tags: ['cross-tenant', 'export'] },
      auditCtx(actor),
    );
    return { fileName: `${manifest.dispatch.dispatchNumber}.sptx`, pkg };
  },

  /**
   * Receiver → sender feedback. The acknowledgement is signed by the receiver (our trusted partner)
   * and references our transfer UUID. Updates status to ACKNOWLEDGED and stores the summary.
   */
  async importAcknowledgement(pool: Pool, tenant: TenantIdentity, rawPackage: unknown, actor: Actor): Promise<DispatchDocument> {
    const normalized = normalizeSptxPackagePayload(rawPackage);
    const preflight = acknowledgementPackagePreflightError(normalized);
    if (preflight) throw new ValidationError(preflight);
    const env = SptxPackageEnvelopeSchema.parse(normalized);
    if (!manifestHashMatches(env.manifest, env.integrity.manifestSha256)) {
      throw new ValidationError('Acknowledgement integrity hash does not match');
    }
    const parsed = SptxAcknowledgementManifestSchema.safeParse(env.manifest);
    if (!parsed.success) throw new ValidationError('Acknowledgement manifest is invalid');
    const ack: SptxAcknowledgementManifest = parsed.data;
    if (ack.destination.tenantId !== tenant.tenantId) {
      throw new BusinessError('Acknowledgement is addressed to a different tenant', 'ERR_CT_WRONG_DESTINATION');
    }
    const partner = await tradingPartnerRepository.findByTenantAndFingerprint(pool, ack.sender.tenantId, env.signature.keyFingerprint);
    if (!partner) throw new BusinessError('Acknowledgement signer is not a registered trading partner key', 'ERR_CT_UNTRUSTED_SENDER');
    if (partner.trustStatus !== 'ACTIVE') throw new BusinessError(`Partner key is ${partner.trustStatus}`, 'ERR_CT_PARTNER_NOT_ACTIVE');
    if (!verifyManifestSignature(ack, env.signature.value, partner.publicKey)) {
      throw new BusinessError('Acknowledgement signature is invalid', 'ERR_CT_SIGNATURE_INVALID');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await dispatchRepository.lock(client, ack.transferUuid);
      if (!lock) throw new NotFoundError('Partner dispatch for acknowledgement');
      const doc = (await dispatchRepository.getById(client, ack.transferUuid))!;
      if (doc.partnerTenantId !== partner.partnerTenantId) {
        throw new BusinessError('Acknowledgement came from a different partner than the dispatch destination', 'ERR_CT_PARTNER_MISMATCH');
      }
      if (!canTransitionDispatch(lock.status, 'ACKNOWLEDGED')) {
        throw new BusinessError(`Dispatch in status ${lock.status} cannot be acknowledged`, 'ERR_CT_DISPATCH_STATUS');
      }
      const dispatchedQtyTotal = round6(ack.lines.reduce((s, l) => s + l.dispatchedQty, 0));
      const acceptedQtyTotal = round6(ack.lines.reduce((s, l) => s + l.acceptedQty, 0));
      const discrepancyCount = ack.lines.reduce((s, l) => s + l.discrepancies.length, 0);
      await dispatchRepository.markAcknowledged(client, doc.id, {
        receiverStatus: ack.receiverStatus,
        receiverReference: ack.receiverReference,
        acceptedQtyTotal,
        dispatchedQtyTotal,
        discrepancyCount,
        acknowledgedAt: new Date().toISOString(),
        lines: ack.lines,
      });
      await logEvent(client, doc.id, 'DISPATCH_ACKNOWLEDGED', lock.status, 'ACKNOWLEDGED', actor, { receiverStatus: ack.receiverStatus, receiverReference: ack.receiverReference, acceptedQtyTotal, dispatchedQtyTotal, discrepancyCount });
      await client.query('COMMIT');
      await auditService.logAction(
        pool,
        { entityType: 'INVENTORY_ADJUSTMENT', entityId: doc.id, entityNumber: doc.dispatchNumber, action: 'STATUS_CHANGE', actionDetails: `Partner acknowledgement imported for ${doc.dispatchNumber}: receiver ${ack.receiverStatus}, accepted ${acceptedQtyTotal}/${dispatchedQtyTotal}, ${discrepancyCount} discrepancies`, severity: discrepancyCount > 0 ? 'WARNING' : 'INFO', category: 'INVENTORY', tags: ['cross-tenant', 'acknowledgement'] },
        auditCtx(actor),
      );
      return (await dispatchRepository.getById(pool, doc.id))!;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },
};
