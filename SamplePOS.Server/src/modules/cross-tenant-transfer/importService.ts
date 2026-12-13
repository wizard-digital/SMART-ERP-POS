/**
 * Receiver side: validate and import a signed .sptx, resolve products against the local
 * catalogue, drive the EXISTING goods-receipt draft, record verification and discrepancies,
 * and emit a signed acknowledgement for the sender.
 *
 * Imported content is untrusted even when the signature verifies: every id is re-resolved
 * locally, destination store comes from the receiver, quantities are validated.
 */
import type { Pool, PoolClient } from 'pg';
import type { AuditContext } from '../../../../shared/types/audit.js';
import {
  CROSS_TENANT_RECEIPT_REFERENCE_TYPE,
  DEFAULT_PRODUCT_CREATE_POLICY,
  SPTX_FORMAT,
  SPTX_HASH_ALGORITHM,
  SPTX_MAX_LINES,
  SPTX_MAX_PACKAGE_BYTES,
  SPTX_PACKAGE_VERSION,
  SPTX_SIGNATURE_ALGORITHM,
  SptxManifestSchema,
  SptxPackageEnvelopeSchema,
  canTransitionImport,
  canonicalJsonStringify,
  canAcknowledgeImport,
  deriveImportStatus,
  isAutoResolvedMatch,
  matchImportLine,
  normalizeSptxPackagePayload,
  planVerification,
  round6,
  summarizeImport,
  uomNamesCompatible,
  type CreateProductFromLineInput,
  type DiscrepancyType,
  type ImportDocument,
  type ImportEvent,
  type ImportLine,
  type ImportPreview,
  type ImportStatus,
  type MatchResult,
  type ProductCreatePolicy,
  type SptxAcknowledgementManifest,
  type SptxManifest,
  type SptxPackage,
  type TradingPartner,
  type VerifyLineInput,
} from '../../../../shared/cross-tenant-transfer/index.js';
import { BusinessError, ForbiddenError, NotFoundError, ValidationError } from '../../middleware/errorHandler.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import logger from '../../utils/logger.js';
import * as auditService from '../audit/auditService.js';
import { goodsReceiptService } from '../goods-receipts/goodsReceiptService.js';
import { goodsReceiptRepository } from '../goods-receipts/goodsReceiptRepository.js';
import { isMultistoreEnabled } from '../inventory/warehouse/multistoreSettings.js';
import { storeLocationRepository } from '../inventory/warehouse/storeLocationRepository.js';
import * as productService from '../products/productService.js';
import {
  catalogueLookupRepository,
  importRepository,
  productMappingRepository,
  tradingPartnerRepository,
  transferEventRepository,
  type CatalogueRow,
} from './crossTenantRepository.js';
import { manifestHashMatches, sha256Hex, signManifest, verifyManifestSignature } from './sptxCrypto.js';
import { tradingPartnerService, type Actor, type TenantIdentity } from './tradingPartnerService.js';

type Db = Pool | PoolClient;

export interface ImportActor extends Actor {
  permissions: ReadonlySet<string>;
}

const PERM_APPROVE = 'inventory.transfer.approve';
const PERM_CREATE_PRODUCT = 'inventory.create';

function auditCtx(actor: Actor): AuditContext {
  return actor.audit ?? { userId: actor.userId, userRole: actor.userRole ?? undefined };
}

async function logEvent(db: Db, importId: string, eventType: string, from: ImportStatus | null, to: ImportStatus | null, actor: Actor | null, payload: Record<string, unknown> = {}) {
  await transferEventRepository.insert(db, { scope: 'IMPORT', entityId: importId, eventType, fromStatus: from, toStatus: to, userId: actor?.userId ?? null, userRole: actor?.userRole ?? null, payload });
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

// ---------------------------------------------------------------------------
// Package validation (pure read)
// ---------------------------------------------------------------------------

interface ValidatedPackage {
  manifest: SptxManifest;
  partner: TradingPartner;
  manifestSha256: string;
  packageSha256: string;
  keyFingerprint: string;
}

function emptyPreview(): ImportPreview {
  return {
    valid: false,
    errors: [],
    warnings: [],
    transferUuid: null,
    sender: null,
    destination: null,
    dispatch: null,
    partner: null,
    signatureVerified: false,
    destinationMatches: false,
    alreadyImported: null,
    lines: [],
    summary: { totalLines: 0, matched: 0, missing: 0, ambiguous: 0, invalid: 0, uomIncompatible: 0 },
  };
}

async function matchLine(db: Db, senderTenantId: string, line: SptxManifest['lines'][number]): Promise<MatchResult> {
  const mapping = await productMappingRepository.findActive(db, senderTenantId, line.senderProductId);
  let mappingCandidate: CatalogueRow | null = null;
  if (mapping) {
    mappingCandidate = await catalogueLookupRepository.byId(db, mapping.localProductId);
  }
  const barcodeMatches = line.barcode ? await catalogueLookupRepository.byBarcode(db, line.barcode) : [];
  const skuMatches = await catalogueLookupRepository.bySku(db, line.sku);
  return matchImportLine({
    line,
    mapping: mappingCandidate,
    barcodeMatches,
    skuMatches,
  });
}

/**
 * Full validation pipeline. Never throws for package problems — returns errors in the preview.
 * Throws only for infrastructure failures.
 */
async function validatePackage(pool: Db, tenant: TenantIdentity, rawInput: unknown): Promise<{ preview: ImportPreview; validated: ValidatedPackage | null; normalizedPackage: unknown }> {
  const preview = emptyPreview();
  const rawPackage = normalizeSptxPackagePayload(rawInput);

  const serialized = (() => {
    try {
      return JSON.stringify(rawPackage);
    } catch {
      return null;
    }
  })();
  if (!serialized) {
    preview.errors.push('Package is not valid JSON');
    return { preview, validated: null, normalizedPackage: rawPackage };
  }
  if (Buffer.byteLength(serialized, 'utf8') > SPTX_MAX_PACKAGE_BYTES) {
    preview.errors.push(`Package exceeds the ${Math.round(SPTX_MAX_PACKAGE_BYTES / 1024)} KB limit`);
    return { preview, validated: null, normalizedPackage: rawPackage };
  }

  const env = SptxPackageEnvelopeSchema.safeParse(rawPackage);
  if (!env.success) {
    const raw = (rawPackage ?? {}) as Record<string, unknown>;
    if (raw.format !== SPTX_FORMAT) preview.errors.push('Not a SPTX package (format marker missing)');
    else if (raw.version !== SPTX_PACKAGE_VERSION) preview.errors.push(`Unsupported package version ${String(raw.version)} (supported: ${SPTX_PACKAGE_VERSION})`);
    else preview.errors.push(`Package envelope is malformed: ${env.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    return { preview, validated: null, normalizedPackage: rawPackage };
  }
  if (env.data.kind !== 'TRANSFER') {
    preview.errors.push('Package is an acknowledgement, not a transfer. Use Partner transfers → Import acknowledgement (-ack.sptx) on the sending business.');
    return { preview, validated: null, normalizedPackage: rawPackage };
  }
  if (env.data.signature.algorithm !== SPTX_SIGNATURE_ALGORITHM || env.data.integrity.algorithm !== SPTX_HASH_ALGORITHM) {
    preview.errors.push('Unsupported signature or hash algorithm');
    return { preview, validated: null, normalizedPackage: rawPackage };
  }

  const manifestParsed = SptxManifestSchema.safeParse(env.data.manifest);
  if (!manifestParsed.success) {
    preview.errors.push(`Manifest is invalid: ${manifestParsed.error.issues.slice(0, 8).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    return { preview, validated: null, normalizedPackage: rawPackage };
  }
  const manifest = manifestParsed.data;
  preview.transferUuid = manifest.transferUuid;
  preview.sender = manifest.sender;
  preview.destination = manifest.destination;
  preview.dispatch = manifest.dispatch;

  if (!manifestHashMatches(manifest, env.data.integrity.manifestSha256)) {
    preview.errors.push('Integrity check failed: manifest hash does not match (package altered or corrupted)');
  }
  const manifestSha256 = sha256Hex(Buffer.from(canonicalJsonStringify(manifest), 'utf8'));

  preview.destinationMatches = manifest.destination.tenantId === tenant.tenantId;
  if (!preview.destinationMatches) {
    preview.errors.push(`Package is addressed to tenant "${manifest.destination.tenantName}" (${manifest.destination.tenantSlug}), not to this tenant`);
  }

  // Trust: resolve the signer from OUR partner registry by (sender tenant, key fingerprint).
  const keyFingerprint = env.data.signature.keyFingerprint;
  const partner = await tradingPartnerRepository.findByTenantAndFingerprint(pool, manifest.sender.tenantId, keyFingerprint);
  if (!partner) {
    const anyActive = await tradingPartnerRepository.findActiveByTenant(pool, manifest.sender.tenantId);
    preview.errors.push(
      anyActive
        ? `Package signed with an unknown key (fingerprint ${keyFingerprint.slice(0, 16)}…) for partner ${anyActive.partnerName}. Register the rotated key before importing.`
        : `Sender "${manifest.sender.tenantName}" is not a registered trading partner`,
    );
  } else {
    preview.partner = { id: partner.id, partnerName: partner.partnerName, trustStatus: partner.trustStatus };
    if (partner.trustStatus === 'REVOKED') preview.errors.push(`Signing key of ${partner.partnerName} was revoked${partner.revocationReason ? ` (${partner.revocationReason})` : ''}`);
    else if (partner.trustStatus !== 'ACTIVE') preview.errors.push(`Trading partner ${partner.partnerName} is ${partner.trustStatus}`);
    if (!partner.allowInbound) preview.errors.push(`Inbound transfers from ${partner.partnerName} are disabled`);
    if (partner.keyVersion !== env.data.signature.keyVersion) {
      preview.warnings.push(`Signature declares key version ${env.data.signature.keyVersion}; registered key is version ${partner.keyVersion}`);
    }
    preview.signatureVerified = verifyManifestSignature(manifest, env.data.signature.value, partner.publicKey);
    if (!preview.signatureVerified) preview.errors.push('Digital signature is invalid — the manifest was not signed by the registered partner key or was tampered with');
    if (partner.partnerReference !== manifest.sender.tenantSlug) {
      preview.warnings.push(`Sender slug "${manifest.sender.tenantSlug}" differs from registered reference "${partner.partnerReference}"`);
    }
  }

  // Duplicate / conflict detection by transfer UUID (business identity)
  const existing = await importRepository.getByTransferUuid(pool, manifest.transferUuid);
  if (existing) {
    preview.alreadyImported = { importId: existing.id, status: existing.status, goodsReceiptNumber: existing.goodsReceiptNumber };
    const storedManifestSha = await pool.query<{ m: string }>(`SELECT manifest_sha256 AS m FROM cross_tenant_transfer_imports WHERE id = $1`, [existing.id]);
    if (storedManifestSha.rows[0]?.m && storedManifestSha.rows[0].m !== manifestSha256) {
      preview.errors.push(`Transfer ${manifest.transferUuid} was already imported with DIFFERENT content. This package is rejected.`);
    } else {
      preview.warnings.push(`Transfer already imported as ${existing.goodsReceiptNumber ?? existing.id} (${existing.status}); re-import returns the existing document.`);
    }
  }

  if (manifest.dispatch.dispatchDate > getBusinessDate()) {
    preview.warnings.push('Dispatch date is in the future');
  }

  // Product matching preview (read-only)
  for (const line of manifest.lines) {
    const match = await matchLine(pool, manifest.sender.tenantId, line);
    const localName = match.localProductId ? match.candidates.find((c) => c.productId === match.localProductId)?.name ?? null : null;
    preview.lines.push({
      lineNumber: line.lineNumber,
      senderProductId: line.senderProductId,
      sku: line.sku,
      barcode: line.barcode,
      name: line.name,
      quantityBase: line.quantityBase,
      baseUom: line.baseUom,
      lotNumber: line.lotNumber,
      expiryDate: line.expiryDate,
      matchStatus: match.status,
      localProductId: match.localProductId,
      localProductName: localName,
      candidates: match.candidates,
    });
    preview.summary.totalLines += 1;
    if (isAutoResolvedMatch(match.status)) preview.summary.matched += 1;
    else if (match.status === 'MISSING_FROM_CATALOGUE') preview.summary.missing += 1;
    else if (match.status === 'AMBIGUOUS_MATCH') preview.summary.ambiguous += 1;
    else if (match.status === 'INVALID_PRODUCT_DATA') preview.summary.invalid += 1;
    else if (match.status === 'UOM_INCOMPATIBLE') preview.summary.uomIncompatible += 1;
  }

  preview.valid = preview.errors.length === 0;
  const validated: ValidatedPackage | null =
    partner && preview.signatureVerified && preview.destinationMatches && manifestHashMatches(manifest, env.data.integrity.manifestSha256)
      ? { manifest, partner, manifestSha256, packageSha256: sha256Hex(Buffer.from(serialized, 'utf8')), keyFingerprint }
      : null;
  return { preview, validated, normalizedPackage: rawPackage };
}

// ---------------------------------------------------------------------------
// GRN draft synchronisation (always inside caller's transaction)
// ---------------------------------------------------------------------------

/**
 * Receiver-owned batch number for the GRN item. The sender lot stays on the import line
 * (`senderLotNumber`); the receiver's inventory_batches has a (product, batch_number) unique
 * index and partners legitimately ship the same lot more than once, so a lot that already
 * exists locally for this product is suffixed with the dispatch number (then a counter).
 */
async function receiverBatchNumber(client: PoolClient, productId: string, preferred: string | null, dispatchNumber: string): Promise<string | null> {
  if (!preferred) return null;
  const exists = async (candidate: string): Promise<boolean> => {
    const r = await client.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM inventory_batches WHERE product_id = $1 AND batch_number = $2`, [productId, candidate]);
    return Number(r.rows[0].n) > 0;
  };
  if (!(await exists(preferred))) return preferred;
  const base = `${preferred}/${dispatchNumber}`;
  if (!(await exists(base))) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!(await exists(candidate))) return candidate;
  }
  throw new BusinessError(`Cannot derive a unique batch number for lot ${preferred}`, 'ERR_CT_BATCH_NUMBER');
}

async function grItemFromLine(client: PoolClient, line: ImportLine, destinationStoreId: string | null, dispatchNumber: string) {
  return {
    productId: line.localProductId!,
    productName: line.localProductName ?? line.senderProductName,
    orderedQuantity: line.senderQtyBase,
    receivedQuantity: line.acceptedQty ?? line.senderQtyBase,
    unitCost: line.senderUnitCost,
    batchNumber: await receiverBatchNumber(client, line.localProductId!, line.observedLotNumber ?? line.senderLotNumber ?? null, dispatchNumber),
    expiryDate: line.observedExpiryDate ?? line.senderExpiryDate ?? null,
    uomId: null,
    targetStoreLocationId: destinationStoreId,
  };
}

/**
 * Ensure the GRN draft reflects every RESOLVED line with accepted qty > 0 (or unverified).
 * Lines whose GRN item cannot be created (existing receiving business rules — e.g. expiry
 * required / too short) are put on HOLD with the rule message so the operator decides.
 */
async function syncGoodsReceiptDraft(client: PoolClient, importId: string, actor: Actor): Promise<void> {
  const doc = await importRepository.getById(client, importId);
  if (!doc) throw new NotFoundError('Partner transfer import');
  if (doc.status === 'RECEIVED_POSTED' || doc.status === 'CANCELLED' || doc.status === 'REJECTED') return;

  const resolved = doc.lines.filter((l) => l.resolutionStatus === 'RESOLVED' && l.localProductId && (l.acceptedQty == null || l.acceptedQty > 0));
  if (resolved.length === 0) return;

  let grId = doc.goodsReceiptId;
  let grStatus = doc.goodsReceiptStatus;
  if (grId && grStatus !== 'DRAFT') {
    // Draft was cancelled outside this workflow — detach and recreate.
    grId = null;
  }

  if (!grId) {
    const pending = resolved.filter((l) => !l.goodsReceiptItemId);
    const created: Array<{ line: ImportLine }> = [];
    let firstLine: ImportLine | null = null;
    for (const line of pending) {
      try {
        await client.query('SAVEPOINT ct_gr_create');
        const res = await goodsReceiptService.createGR(client, {
          receiptDate: getBusinessDate(),
          notes: `Partner transfer ${doc.dispatchNumber} from ${doc.senderName} (${CROSS_TENANT_RECEIPT_REFERENCE_TYPE} ${doc.transferUuid})`,
          receivedBy: actor.userId,
          items: [await grItemFromLine(client, line, doc.destinationStoreId, doc.dispatchNumber)],
        });
        await client.query('RELEASE SAVEPOINT ct_gr_create');
        grId = res.gr.id;
        grStatus = 'DRAFT';
        await importRepository.setGoodsReceipt(client, importId, grId);
        await importRepository.setLineGoodsReceiptItem(client, line.id, res.items[0]?.id ?? null);
        await logEvent(client, importId, 'GRN_DRAFT_CREATED', doc.status, doc.status, actor, { goodsReceiptId: grId, goodsReceiptNumber: res.gr.grNumber });
        firstLine = line;
        created.push({ line });
        break;
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT ct_gr_create');
        await holdLineForRule(client, importId, line, err, actor);
      }
    }
    if (!grId || !firstLine) return;
    for (const line of pending) {
      if (line.id === firstLine.id) continue;
      await addLineToGr(client, importId, grId, line, doc.destinationStoreId, doc.dispatchNumber, actor);
    }
    return;
  }

  for (const line of resolved) {
    if (line.goodsReceiptItemId) continue;
    await addLineToGr(client, importId, grId, line, doc.destinationStoreId, doc.dispatchNumber, actor);
  }
}

async function addLineToGr(client: PoolClient, importId: string, grId: string, line: ImportLine, destinationStoreId: string | null, dispatchNumber: string, actor: Actor) {
  try {
    await client.query('SAVEPOINT ct_gr_add');
    const item = await goodsReceiptService.addGRItem(client, grId, await grItemFromLine(client, line, destinationStoreId, dispatchNumber));
    await client.query('RELEASE SAVEPOINT ct_gr_add');
    await importRepository.setLineGoodsReceiptItem(client, line.id, item.id);
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT ct_gr_add');
    await holdLineForRule(client, importId, line, err, actor);
  }
}

async function holdLineForRule(client: PoolClient, importId: string, line: ImportLine, err: unknown, actor: Actor) {
  const message = err instanceof Error ? err.message : String(err);
  logger.warn('Cross-tenant import line held by receiving rule', { importId, lineId: line.id, message });
  await importRepository.holdLine(client, line.id, { reason: `Receiving rule: ${message}`, userId: actor.userId });
  await logEvent(client, importId, 'LINE_HELD_BY_RULE', null, null, actor, { lineId: line.id, lineNumber: line.lineNumber, message });
}

async function recomputeStatus(client: PoolClient, importId: string, actor: Actor | null): Promise<ImportDocument> {
  const doc = await importRepository.getById(client, importId);
  if (!doc) throw new NotFoundError('Partner transfer import');
  const next = deriveImportStatus(
    doc.lines.map((l) => ({ ...l, openDiscrepancies: l.discrepancies.filter((d) => d.status === 'OPEN').length })),
    doc.status,
  );
  if (next !== doc.status) {
    if (!canTransitionImport(doc.status, next)) {
      // Resolving the last held line *during* verification skips READY_FOR_VERIFICATION; record that
      // hop explicitly so the history stays faithful to the state machine instead of widening it.
      if (doc.status === 'PRODUCT_REVIEW_REQUIRED' && canTransitionImport('READY_FOR_VERIFICATION', next)) {
        await importRepository.setStatus(client, importId, 'READY_FOR_VERIFICATION');
        await logEvent(client, importId, 'STATUS_CHANGED', doc.status, 'READY_FOR_VERIFICATION', actor);
        doc.status = 'READY_FOR_VERIFICATION';
      } else {
        throw new BusinessError(`Illegal status transition ${doc.status} → ${next}`, 'ERR_CT_IMPORT_TRANSITION');
      }
    }
    if (next === 'REJECTED') {
      await importRepository.markCancelled(client, importId, { status: 'REJECTED', reason: 'All lines rejected or held with zero acceptance', userId: actor?.userId ?? 'system' });
      if (doc.goodsReceiptId && doc.goodsReceiptStatus === 'DRAFT') {
        await goodsReceiptService.cancelGR(client, doc.goodsReceiptId);
      }
    } else {
      await importRepository.setStatus(client, importId, next);
    }
    await logEvent(client, importId, 'STATUS_CHANGED', doc.status, next, actor);
  }
  return (await importRepository.getById(client, importId))!;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export const importService = {
  async validate(pool: Pool, tenant: TenantIdentity, rawPackage: unknown): Promise<ImportPreview> {
    return (await validatePackage(pool, tenant, rawPackage)).preview;
  },

  async list(pool: Pool, opts?: { status?: ImportStatus; limit?: number }): Promise<ImportDocument[]> {
    return importRepository.list(pool, opts);
  },

  async getById(pool: Pool, id: string): Promise<ImportDocument> {
    const doc = await importRepository.getById(pool, id);
    if (!doc) throw new NotFoundError('Partner transfer import');
    return doc;
  },

  async getByGoodsReceiptId(pool: Pool, goodsReceiptId: string): Promise<ImportDocument | null> {
    return importRepository.getByGoodsReceiptId(pool, goodsReceiptId);
  },

  async events(pool: Pool, id: string): Promise<ImportEvent[]> {
    return transferEventRepository.list(pool, 'IMPORT', id);
  },

  /**
   * Import a package. Idempotent on transfer UUID: a re-import with identical content returns
   * the existing document; identical UUID with different content is rejected and audited.
   */
  async importPackage(pool: Pool, tenant: TenantIdentity, rawPackage: unknown, opts: { destinationStoreId?: string | null; fileName?: string | null }, actor: ImportActor): Promise<{ doc: ImportDocument; created: boolean }> {
    const { preview, validated, normalizedPackage } = await validatePackage(pool, tenant, rawPackage);

    if (preview.alreadyImported) {
      const conflict = preview.errors.some((e) => e.includes('DIFFERENT content'));
      if (conflict) {
        await auditService.logAction(
          pool,
          { entityType: 'GOODS_RECEIPT', entityId: preview.alreadyImported.importId, entityNumber: preview.transferUuid ?? undefined, action: 'REJECT', actionDetails: `Rejected re-import of transfer ${preview.transferUuid}: same UUID, different manifest content`, severity: 'CRITICAL', category: 'SECURITY', tags: ['cross-tenant', 'import', 'conflict'] },
          auditCtx(actor),
        );
        throw new BusinessError('A transfer with this UUID was already imported with different content. Import rejected.', 'ERR_CT_IMPORT_CONFLICT', { importId: preview.alreadyImported.importId });
      }
      if (preview.errors.length === 0 || preview.errors.every((e) => e.includes('already imported'))) {
        const existing = await importRepository.getById(pool, preview.alreadyImported.importId);
        if (existing) return { doc: existing, created: false };
      }
    }

    if (!preview.valid || !validated) {
      await auditService.logAction(
        pool,
        { entityType: 'GOODS_RECEIPT', entityNumber: preview.transferUuid ?? opts.fileName ?? undefined, action: 'REJECT', actionDetails: `Partner transfer package rejected: ${preview.errors.join(' | ')}`, severity: 'WARNING', category: 'SECURITY', tags: ['cross-tenant', 'import', 'rejected'] },
        auditCtx(actor),
      );
      throw new ValidationError(`Package rejected: ${preview.errors.join('; ')}`);
    }

    const { manifest, partner, manifestSha256, packageSha256, keyFingerprint } = validated;

    // Destination store — receiver's decision, never from the package.
    const multistore = await isMultistoreEnabled(pool);
    let destinationStoreId: string | null = null;
    if (multistore) {
      const store = opts.destinationStoreId
        ? await storeLocationRepository.getById(pool, opts.destinationStoreId)
        : await storeLocationRepository.getDefaultReceivingStore(pool);
      if (!store?.isActive) throw new ValidationError('A valid active destination store is required');
      if (store.storeType !== 'MAIN' && store.storeType !== 'SELLING') throw new ValidationError('Destination store must be a MAIN or SELLING store');
      destinationStoreId = store.id;
    }

    const policy = await tradingPartnerService.getProductCreatePolicy(pool);
    const autoCreate = policy === 'TRUSTED_SENDER_AUTO_CREATE' && partner.autoCreateProducts;

    const client = await pool.connect();
    let importId: string;
    try {
      await client.query('BEGIN');
      try {
        importId = await importRepository.insert(client, {
          transferUuid: manifest.transferUuid,
          partnerId: partner.id,
          senderTenantId: manifest.sender.tenantId,
          senderTenantSlug: manifest.sender.tenantSlug,
          senderName: manifest.sender.tenantName,
          dispatchNumber: manifest.dispatch.dispatchNumber,
          dispatchDate: manifest.dispatch.dispatchDate,
          pkg: normalizedPackage,
          packageSha256,
          manifestSha256,
          signatureKeyFingerprint: keyFingerprint,
          destinationStoreId,
          importedBy: actor.userId,
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          await client.query('ROLLBACK');
          // Lost the race — behave exactly like the sequential duplicate path.
          const existing = await importRepository.getByTransferUuid(pool, manifest.transferUuid);
          if (!existing) throw err;
          const stored = await pool.query<{ m: string }>(`SELECT manifest_sha256 AS m FROM cross_tenant_transfer_imports WHERE id = $1`, [existing.id]);
          if (stored.rows[0]?.m !== manifestSha256) {
            throw new BusinessError('A transfer with this UUID was already imported with different content. Import rejected.', 'ERR_CT_IMPORT_CONFLICT', { importId: existing.id });
          }
          return { doc: existing, created: false };
        }
        throw err;
      }

      await logEvent(client, importId, 'IMPORTED', null, 'IMPORTED', actor, { transferUuid: manifest.transferUuid, dispatchNumber: manifest.dispatch.dispatchNumber, sender: manifest.sender, keyFingerprint, manifestSha256, lines: manifest.lines.length, fileName: opts.fileName ?? null });

      for (const line of manifest.lines) {
        const match = await matchLine(client, manifest.sender.tenantId, line);
        let localProductId = match.localProductId;
        let matchStatus = match.status;
        let resolution: ImportLine['resolutionStatus'] = localProductId ? 'RESOLVED' : 'UNRESOLVED';

        if (!localProductId && match.status === 'MISSING_FROM_CATALOGUE' && autoCreate) {
          try {
            await client.query('SAVEPOINT ct_auto_create');
            const product = await createLocalProductFromLine(client, line, {}, actor);
            await client.query('RELEASE SAVEPOINT ct_auto_create');
            localProductId = product.id;
            matchStatus = 'MATCHED_MANUAL';
            resolution = 'RESOLVED';
            await productMappingRepository.upsert(client, { senderTenantId: manifest.sender.tenantId, senderProductId: line.senderProductId, senderSku: line.sku, senderBarcode: line.barcode, senderProductName: line.name, localProductId: product.id, mappingSource: 'AUTO_CREATED', firstImportId: importId, userId: actor.userId });
            await logEvent(client, importId, 'PRODUCT_AUTO_CREATED', null, null, actor, { lineNumber: line.lineNumber, productId: product.id, sku: product.sku, policy });
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT ct_auto_create');
            logger.warn('Auto product creation failed; line left for review', { importId, lineNumber: line.lineNumber, error: err instanceof Error ? err.message : String(err) });
          }
        }

        await importRepository.insertLine(client, {
          importId,
          lineNumber: line.lineNumber,
          senderProductId: line.senderProductId,
          senderSku: line.sku,
          senderBarcode: line.barcode,
          senderProductName: line.name,
          senderDescription: line.description,
          senderCategory: line.category,
          senderQtyBase: line.quantityBase,
          senderBaseUom: line.baseUom,
          senderUomName: line.uom,
          senderConversionFactor: line.conversionFactor,
          senderEnteredQty: line.enteredQty,
          senderLotNumber: line.lotNumber,
          senderExpiryDate: line.expiryDate,
          senderUnitCost: line.unitCost,
          matchStatus,
          matchCandidates: match.candidates,
          matchReason: match.reason,
          localProductId,
          resolutionStatus: resolution,
          resolvedBy: localProductId ? actor.userId : null,
        });

        // Persist auto matches as mappings so future imports resolve by identity, not by lookup.
        if (localProductId && (match.status === 'MATCHED_BARCODE' || match.status === 'MATCHED_SKU')) {
          await productMappingRepository.upsert(client, { senderTenantId: manifest.sender.tenantId, senderProductId: line.senderProductId, senderSku: line.sku, senderBarcode: line.barcode, senderProductName: line.name, localProductId, mappingSource: match.status === 'MATCHED_BARCODE' ? 'AUTO_BARCODE' : 'AUTO_SKU', firstImportId: importId, userId: actor.userId });
        }
      }

      await syncGoodsReceiptDraft(client, importId, actor);
      const doc = await recomputeStatus(client, importId, actor);
      await client.query('COMMIT');

      await auditService.logAction(
        pool,
        { entityType: 'GOODS_RECEIPT', entityId: doc.id, entityNumber: doc.goodsReceiptNumber ?? doc.dispatchNumber, action: 'IMPORT', actionDetails: `Partner transfer ${doc.dispatchNumber} from ${doc.senderName} imported (${doc.summary.totalLines} lines: ${doc.summary.matched} matched, ${doc.summary.missing} missing, ${doc.summary.ambiguous} ambiguous, ${doc.summary.invalid + doc.summary.uomIncompatible} invalid/UoM) → ${doc.status}`, severity: 'INFO', category: 'INVENTORY', tags: ['cross-tenant', 'import'] },
        auditCtx(actor),
      );
      return { doc, created: true };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  },

  // ----- Product resolution --------------------------------------------------

  async mapLine(pool: Pool, importId: string, lineId: string, input: { localProductId: string; confirmUomMismatch: boolean }, actor: ImportActor): Promise<ImportDocument> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await importRepository.lock(client, importId);
      if (!lock) throw new NotFoundError('Partner transfer import');
      assertOpenForResolution(lock.status);
      const doc = (await importRepository.getById(client, importId))!;
      const line = await importRepository.getLine(client, importId, lineId, true);
      if (!line) throw new NotFoundError('Import line');
      if (line.acceptedQty != null) throw new BusinessError('Line is already verified; mapping cannot change', 'ERR_CT_LINE_VERIFIED');

      const product = await catalogueLookupRepository.byId(client, input.localProductId);
      if (!product) throw new NotFoundError('Local product');
      if (!product.isActive) throw new ValidationError(`Local product ${product.name} is inactive`);
      if ((product.productType ?? 'inventory').toLowerCase() === 'service') throw new ValidationError('Cannot receive goods into a service product');

      const uomOk = uomNamesCompatible(line.senderBaseUom, product.baseUomName);
      if (!uomOk && !input.confirmUomMismatch) {
        throw new BusinessError(`Sender base unit "${line.senderBaseUom}" differs from local base unit "${product.baseUomName}". Confirm the UoM mismatch to proceed; a UOM_MISMATCH discrepancy will be recorded for approval.`, 'ERR_CT_UOM_MISMATCH');
      }

      // Re-mapping a line that already sits on the GRN draft: the draft item must follow the new
      // product, otherwise finalize would post stock to the previously matched product.
      if (line.goodsReceiptItemId && line.localProductId && line.localProductId !== product.productId) {
        await detachGrItem(client, importId, line);
      }
      await importRepository.resolveLine(client, line.id, { localProductId: product.productId, matchStatus: 'MATCHED_MANUAL', resolvedBy: actor.userId });
      await productMappingRepository.upsert(client, { senderTenantId: doc.senderTenantId, senderProductId: line.senderProductId, senderSku: line.senderSku, senderBarcode: line.senderBarcode, senderProductName: line.senderProductName, localProductId: product.productId, mappingSource: 'MANUAL_MAP', firstImportId: importId, userId: actor.userId });
      // Re-mapping replaces any still-open UoM mismatch recorded against the previous mapping.
      await client.query(`DELETE FROM cross_tenant_transfer_discrepancies WHERE import_line_id = $1 AND status = 'OPEN' AND discrepancy_type = 'UOM_MISMATCH'`, [line.id]);
      if (!uomOk) {
        await importRepository.insertDiscrepancy(client, { importId, lineId: line.id, type: 'UOM_MISMATCH', senderQty: line.senderQtyBase, observedQty: line.senderQtyBase, difference: 0, notes: `Sender "${line.senderBaseUom}" ↔ local "${product.baseUomName}" confirmed by operator`, userId: actor.userId });
      }
      await logEvent(client, importId, 'LINE_MAPPED', null, null, actor, { lineId: line.id, lineNumber: line.lineNumber, localProductId: product.productId, uomMismatchConfirmed: !uomOk });
      await syncGoodsReceiptDraft(client, importId, actor);
      const updated = await recomputeStatus(client, importId, actor);
      await client.query('COMMIT');
      await auditService.logAction(pool, { entityType: 'PRODUCT', entityId: product.productId, entityNumber: product.sku, action: 'UPDATE', actionDetails: `Mapped partner product ${line.senderSku} (${doc.senderName}) → local ${product.sku} for ${doc.dispatchNumber} line ${line.lineNumber}`, severity: 'INFO', category: 'MASTER_DATA', tags: ['cross-tenant', 'product-mapping'] }, auditCtx(actor));
      return updated;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  },

  /**
   * Create a local product for a MISSING line through the existing product workflow.
   * Policy MANAGER_APPROVAL (default): requires inventory.transfer.approve in addition to inventory.create.
   */
  async createProductForLine(pool: Pool, importId: string, lineId: string, overrides: CreateProductFromLineInput, actor: ImportActor): Promise<ImportDocument> {
    if (!actor.permissions.has(PERM_CREATE_PRODUCT)) throw new ForbiddenError('Product creation permission (inventory.create) is required');
    const policy = await tradingPartnerService.getProductCreatePolicy(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await importRepository.lock(client, importId);
      if (!lock) throw new NotFoundError('Partner transfer import');
      assertOpenForResolution(lock.status);
      const doc = (await importRepository.getById(client, importId))!;
      const line = await importRepository.getLine(client, importId, lineId, true);
      if (!line) throw new NotFoundError('Import line');
      if (line.localProductId && line.resolutionStatus === 'RESOLVED') throw new BusinessError('Line is already resolved', 'ERR_CT_LINE_RESOLVED');
      if (line.matchStatus === 'INVALID_PRODUCT_DATA' && !overrides.sku && !overrides.name) {
        throw new ValidationError('Sender product data is invalid; provide name and SKU to create a local product');
      }
      const partner = await tradingPartnerRepository.getById(client, doc.partnerId);
      const autoAllowed = policy === 'TRUSTED_SENDER_AUTO_CREATE' && Boolean(partner?.autoCreateProducts);
      if (!autoAllowed && !actor.permissions.has(PERM_APPROVE)) {
        throw new ForbiddenError(`Policy ${policy}: creating products from partner transfers requires manager approval (inventory.transfer.approve)`);
      }

      const product = await createLocalProductFromLine(client, {
        senderProductId: line.senderProductId, sku: line.senderSku, barcode: line.senderBarcode, name: line.senderProductName, description: line.senderDescription,
        category: line.senderCategory, baseUom: line.senderBaseUom, quantityBase: line.senderQtyBase, conversionFactor: line.senderConversionFactor,
      }, overrides, actor);

      await importRepository.resolveLine(client, line.id, { localProductId: product.id, matchStatus: 'MATCHED_MANUAL', resolvedBy: actor.userId });
      await productMappingRepository.upsert(client, { senderTenantId: doc.senderTenantId, senderProductId: line.senderProductId, senderSku: line.senderSku, senderBarcode: line.senderBarcode, senderProductName: line.senderProductName, localProductId: product.id, mappingSource: 'CREATED_FROM_IMPORT', firstImportId: importId, userId: actor.userId });
      if (!product.uomOk) {
        await importRepository.insertDiscrepancy(client, { importId, lineId: line.id, type: 'UOM_MISMATCH', senderQty: line.senderQtyBase, observedQty: line.senderQtyBase, difference: 0, notes: `Sender "${line.senderBaseUom}" ↔ local "${product.baseUomName}" (created product) confirmed by operator`, userId: actor.userId });
      }
      await logEvent(client, importId, 'PRODUCT_CREATED_FROM_LINE', null, null, actor, { lineId: line.id, lineNumber: line.lineNumber, productId: product.id, sku: product.sku, localBaseUom: product.baseUomName, uomMismatchConfirmed: !product.uomOk, policy, autoAllowed });
      await syncGoodsReceiptDraft(client, importId, actor);
      const updated = await recomputeStatus(client, importId, actor);
      await client.query('COMMIT');
      await auditService.logAction(pool, { entityType: 'PRODUCT', entityId: product.id, entityNumber: product.sku, action: 'CREATE', actionDetails: `Product ${product.sku} created from partner transfer ${doc.dispatchNumber} line ${line.lineNumber} (${doc.senderName}); policy ${policy}`, severity: 'WARNING', category: 'MASTER_DATA', tags: ['cross-tenant', 'product-create'] }, auditCtx(actor));
      return updated;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  },

  async holdLine(pool: Pool, importId: string, lineId: string, reason: string, actor: ImportActor): Promise<ImportDocument> {
    return withImportTx(pool, importId, actor, async (client, lock) => {
      assertOpenForResolution(lock.status);
      const line = await importRepository.getLine(client, importId, lineId, true);
      if (!line) throw new NotFoundError('Import line');
      if (line.acceptedQty != null) throw new BusinessError('Verified lines cannot be put on hold', 'ERR_CT_LINE_VERIFIED');
      if (line.goodsReceiptItemId) await detachGrItem(client, importId, line);
      await client.query(`UPDATE cross_tenant_transfer_import_lines SET local_product_id = NULL WHERE id = $1`, [line.id]);
      await importRepository.holdLine(client, line.id, { reason, userId: actor.userId });
      await logEvent(client, importId, 'LINE_HELD', null, null, actor, { lineId, lineNumber: line.lineNumber, reason });
    });
  },

  async rejectLine(pool: Pool, importId: string, lineId: string, reason: string, actor: ImportActor): Promise<ImportDocument> {
    if (!actor.permissions.has(PERM_APPROVE)) throw new ForbiddenError('Rejecting a transfer line requires inventory.transfer.approve');
    return withImportTx(pool, importId, actor, async (client, lock) => {
      if (lock.status === 'RECEIVED_POSTED') throw new BusinessError('Posted transfers cannot be changed', 'ERR_CT_IMPORT_STATUS');
      const line = await importRepository.getLine(client, importId, lineId, true);
      if (!line) throw new NotFoundError('Import line');
      if (line.goodsReceiptItemId) await detachGrItem(client, importId, line);
      await importRepository.rejectLine(client, line.id, { reason, userId: actor.userId });
      await importRepository.insertDiscrepancy(client, { importId, lineId: line.id, type: line.matchStatus === 'MISSING_FROM_CATALOGUE' || line.matchStatus === 'AMBIGUOUS_MATCH' ? 'WRONG_PRODUCT' : 'OTHER', senderQty: line.senderQtyBase, observedQty: line.observedQty ?? 0, difference: -line.senderQtyBase, notes: `Line rejected: ${reason}`, userId: actor.userId });
      await logEvent(client, importId, 'LINE_REJECTED', null, null, actor, { lineId, lineNumber: line.lineNumber, reason });
    });
  },

  // ----- Verification --------------------------------------------------------

  async verifyLine(pool: Pool, importId: string, lineId: string, input: VerifyLineInput, actor: ImportActor): Promise<ImportDocument> {
    return withImportTx(pool, importId, actor, async (client, lock) => {
      if (!['READY_FOR_VERIFICATION', 'RECEIVING_IN_PROGRESS', 'DISCREPANCY_REVIEW', 'RECEIVED_PENDING_POSTING', 'PRODUCT_REVIEW_REQUIRED'].includes(lock.status)) {
        throw new BusinessError(`Cannot verify lines while the transfer is ${lock.status}`, 'ERR_CT_IMPORT_STATUS');
      }
      let doc = (await importRepository.getById(client, importId))!;
      const line = await importRepository.getLine(client, importId, lineId, true);
      if (!line) throw new NotFoundError('Import line');
      // A line HELD by a receiving rule (e.g. expiry required, sender manifest carried none because
      // the dispatch spanned several lots) keeps its local product; the operator supplies the observed
      // lot/expiry here and the rule is re-evaluated below. Lines without a product stay blocked.
      const heldByRule = line.resolutionStatus === 'HELD' && !!line.localProductId && /^Receiving rule:/.test(line.holdReason ?? '');
      if ((line.resolutionStatus !== 'RESOLVED' && !heldByRule) || !line.localProductId) {
        throw new BusinessError('Resolve the product for this line before verifying quantities', 'ERR_CT_LINE_UNRESOLVED');
      }
      if (line.discrepancies.some((d) => d.status === 'APPROVED' || d.status === 'REJECTED') && line.acceptedQty != null) {
        throw new BusinessError('This line has decided discrepancies; re-verification is locked', 'ERR_CT_LINE_LOCKED');
      }

      let plan;
      try {
        plan = planVerification({
          dispatchedQty: line.senderQtyBase,
          observedQty: input.observedQty,
          acceptedQty: input.acceptedQty,
          senderLotNumber: line.senderLotNumber,
          observedLotNumber: input.observedLotNumber,
          senderExpiryDate: line.senderExpiryDate,
          observedExpiryDate: input.observedExpiryDate,
          today: getBusinessDate(),
        });
      } catch (err) {
        throw new ValidationError(err instanceof Error ? err.message : String(err));
      }

      await importRepository.verifyLine(client, line.id, {
        observedQty: plan.observedQty,
        acceptedQty: plan.acceptedQty,
        rejectedQty: plan.rejectedQty,
        observedLotNumber: input.observedLotNumber ?? null,
        observedExpiryDate: input.observedExpiryDate ?? null,
        userId: actor.userId,
      });

      // Discrepancies: replace OPEN ones for this line with implied + explicit set.
      await importRepository.deleteOpenDiscrepanciesForLine(client, line.id);
      const explicit = input.discrepancies ?? [];
      const toRecord: Array<{ type: DiscrepancyType; difference: number; notes: string | null }> = [];
      for (const d of plan.impliedDiscrepancies) {
        if (!explicit.some((e) => e.type === d.type)) toRecord.push({ type: d.type, difference: d.difference, notes: 'Auto-detected during verification' });
      }
      for (const e of explicit) {
        const implied = plan.impliedDiscrepancies.find((d) => d.type === e.type);
        const qty = e.quantity != null ? e.quantity : null;
        let difference = implied?.difference ?? 0;
        if (qty != null) difference = e.type === 'EXCESS' ? round6(qty) : -round6(qty);
        toRecord.push({ type: e.type, difference, notes: e.notes ?? null });
      }
      if (plan.rejectedQty > 0 && !toRecord.some((d) => ['DAMAGE', 'EXPIRED_GOODS', 'WRONG_PRODUCT', 'WRONG_BATCH', 'OTHER'].includes(d.type))) {
        toRecord.push({ type: 'OTHER', difference: -plan.rejectedQty, notes: `${plan.rejectedQty} observed but not accepted — reason required` });
      }
      for (const d of toRecord) {
        await importRepository.insertDiscrepancy(client, { importId, lineId: line.id, type: d.type, senderQty: line.senderQtyBase, observedQty: plan.observedQty, difference: d.difference, notes: d.notes, userId: actor.userId });
      }

      if (heldByRule) {
        // Lift the hold now that observed attributes are recorded; the receiving engine re-runs its
        // rules when the GRN item is (re)created below and any violation aborts this transaction.
        await importRepository.resolveLine(client, line.id, { localProductId: line.localProductId, matchStatus: line.matchStatus, resolvedBy: actor.userId });
        if ((!doc.goodsReceiptId || doc.goodsReceiptStatus !== 'DRAFT') && plan.acceptedQty > 0) {
          // No draft yet (every line was held): build it from this line, surfacing the rule verbatim.
          const res = await goodsReceiptService.createGR(client, {
            receiptDate: getBusinessDate(),
            notes: `Partner transfer ${doc.dispatchNumber} from ${doc.senderName} (${CROSS_TENANT_RECEIPT_REFERENCE_TYPE} ${doc.transferUuid})`,
            receivedBy: actor.userId,
            items: [await grItemFromLine(client, { ...line, acceptedQty: plan.acceptedQty, observedLotNumber: input.observedLotNumber ?? null, observedExpiryDate: input.observedExpiryDate ?? null }, doc.destinationStoreId, doc.dispatchNumber)],
          });
          await importRepository.setGoodsReceipt(client, importId, res.gr.id);
          await importRepository.setLineGoodsReceiptItem(client, line.id, res.items[0]?.id ?? null);
          await logEvent(client, importId, 'GRN_DRAFT_CREATED', doc.status, doc.status, actor, { goodsReceiptId: res.gr.id, goodsReceiptNumber: res.gr.grNumber });
          doc = (await importRepository.getById(client, importId))!;
          line.goodsReceiptItemId = res.items[0]?.id ?? null;
        }
      }

      // Mirror accepted quantity into the existing GRN draft item (receiving SSOT).
      if (doc.goodsReceiptId && doc.goodsReceiptStatus === 'DRAFT') {
        if (plan.acceptedQty > 0) {
          if (line.goodsReceiptItemId) {
            await goodsReceiptService.updateGRItem(client, doc.goodsReceiptId, line.goodsReceiptItemId, {
              receivedQuantity: plan.acceptedQty,
              batchNumber: await receiverBatchNumber(client, line.localProductId!, input.observedLotNumber ?? line.senderLotNumber ?? null, doc.dispatchNumber),
              expiryDate: input.observedExpiryDate ?? line.senderExpiryDate ?? null,
            });
          } else {
            const item = await goodsReceiptService.addGRItem(client, doc.goodsReceiptId, await grItemFromLine(client, { ...line, acceptedQty: plan.acceptedQty, observedLotNumber: input.observedLotNumber ?? null, observedExpiryDate: input.observedExpiryDate ?? null }, doc.destinationStoreId, doc.dispatchNumber));
            await importRepository.setLineGoodsReceiptItem(client, line.id, item.id);
          }
        } else if (line.goodsReceiptItemId) {
          await detachGrItem(client, importId, { ...line, acceptedQty: 0 });
        }
      }

      await logEvent(client, importId, 'LINE_VERIFIED', null, null, actor, { lineId: line.id, lineNumber: line.lineNumber, dispatchedQty: line.senderQtyBase, observedQty: plan.observedQty, acceptedQty: plan.acceptedQty, rejectedQty: plan.rejectedQty, variance: plan.variance, discrepancies: toRecord.map((d) => d.type) });
    }, (doc) => {
      // All lines verified with nothing accepted → nothing to receive.
      const active = doc.lines.filter((l) => l.resolutionStatus !== 'REJECTED');
      const allVerified = active.length > 0 && active.every((l) => l.acceptedQty != null);
      if (allVerified && doc.summary.acceptedQtyTotal <= 0) {
        return 'REJECTED';
      }
      return null;
    });
  },

  async decideDiscrepancy(pool: Pool, importId: string, discrepancyId: string, input: { decision: 'APPROVED' | 'REJECTED'; resolutionNotes?: string | null }, actor: ImportActor): Promise<ImportDocument> {
    if (!actor.permissions.has(PERM_APPROVE)) throw new ForbiddenError('Approving discrepancies requires inventory.transfer.approve');
    return withImportTx(pool, importId, actor, async (client, lock) => {
      if (lock.status === 'RECEIVED_POSTED' || lock.status === 'CANCELLED' || lock.status === 'REJECTED') {
        throw new BusinessError(`Transfer is ${lock.status}`, 'ERR_CT_IMPORT_STATUS');
      }
      const disc = await importRepository.getDiscrepancy(client, importId, discrepancyId, true);
      if (!disc) throw new NotFoundError('Discrepancy');
      if (disc.status !== 'OPEN') throw new BusinessError('Discrepancy already decided', 'ERR_CT_DISCREPANCY_DECIDED');
      if (disc.recordedBy && disc.recordedBy === actor.userId && !actor.permissions.has('inventory.transfer.override')) {
        throw new ForbiddenError('Segregation of duties: the user who recorded a discrepancy cannot approve it');
      }
      const decided = await importRepository.decideDiscrepancy(client, discrepancyId, { status: input.decision, userId: actor.userId, resolutionNotes: input.resolutionNotes ?? null });
      if (input.decision === 'REJECTED') {
        // Rejected discrepancy → the line must be re-verified; clear acceptance so it reopens.
        const line = await importRepository.getLine(client, importId, disc.importLineId, true);
        if (line && line.acceptedQty != null) {
          await client.query(`UPDATE cross_tenant_transfer_import_lines SET observed_qty = NULL, accepted_qty = NULL, rejected_qty = NULL, verified_by_id = NULL, verified_at = NULL, updated_at = NOW() WHERE id = $1`, [line.id]);
          await importRepository.deleteOpenDiscrepanciesForLine(client, line.id);
        }
      }
      await logEvent(client, importId, input.decision === 'APPROVED' ? 'DISCREPANCY_APPROVED' : 'DISCREPANCY_REJECTED', null, null, actor, { discrepancyId, lineId: decided.importLineId, type: decided.discrepancyType, difference: decided.difference, notes: input.resolutionNotes ?? null });
    });
  },

  async cancel(pool: Pool, importId: string, reason: string, actor: ImportActor, asRejected = false): Promise<ImportDocument> {
    if (!actor.permissions.has(PERM_APPROVE)) throw new ForbiddenError('Cancelling or rejecting a partner transfer requires inventory.transfer.approve');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const lock = await importRepository.lock(client, importId);
      if (!lock) throw new NotFoundError('Partner transfer import');
      const target: ImportStatus = asRejected ? 'REJECTED' : 'CANCELLED';
      if (!canTransitionImport(lock.status, target)) throw new BusinessError(`Cannot ${asRejected ? 'reject' : 'cancel'} a transfer in status ${lock.status}`, 'ERR_CT_IMPORT_STATUS');
      const doc = (await importRepository.getById(client, importId))!;
      // Import first, GRN second: the GRN draft is owned by the import, and goodsReceiptService.cancelGR
      // refuses to cancel a partner-transfer draft while its import is still live.
      await importRepository.markCancelled(client, importId, { status: target, reason, userId: actor.userId });
      if (doc.goodsReceiptId && doc.goodsReceiptStatus === 'DRAFT') {
        await goodsReceiptService.cancelGR(client, doc.goodsReceiptId);
      }
      await logEvent(client, importId, asRejected ? 'IMPORT_REJECTED' : 'IMPORT_CANCELLED', lock.status, target, actor, { reason });
      await client.query('COMMIT');
      await auditService.logAction(pool, { entityType: 'GOODS_RECEIPT', entityId: doc.goodsReceiptId ?? doc.id, entityNumber: doc.goodsReceiptNumber ?? doc.dispatchNumber, action: asRejected ? 'REJECT' : 'CANCEL', actionDetails: `Partner transfer ${doc.dispatchNumber} ${asRejected ? 'rejected' : 'cancelled'}: ${reason}`, severity: 'WARNING', category: 'INVENTORY', tags: ['cross-tenant', asRejected ? 'reject' : 'cancel'] }, auditCtx(actor));
      return (await importRepository.getById(pool, importId))!;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  },

  // ----- Acknowledgement (receiver → sender) -------------------------------

  async buildAcknowledgement(pool: Pool, tenant: TenantIdentity, importId: string, actor: ImportActor): Promise<{ fileName: string; pkg: SptxPackage }> {
    const doc = await importRepository.getById(pool, importId);
    if (!doc) throw new NotFoundError('Partner transfer import');
    if (!canAcknowledgeImport(doc.status)) {
      throw new BusinessError(
        `Acknowledgement can only be issued once the transfer is posted, rejected or cancelled (current status ${doc.status})`,
        'ERR_CT_ACK_NOT_FINAL',
      );
    }
    const key = await tradingPartnerService.ensureActiveSigningKey(pool, tenant, actor);
    const ack: SptxAcknowledgementManifest = {
      documentVersion: 1,
      transferUuid: doc.transferUuid,
      createdAt: new Date().toISOString(),
      sender: { tenantId: tenant.tenantId, tenantSlug: tenant.tenantSlug, tenantName: tenant.tenantName },
      destination: { tenantId: doc.senderTenantId, tenantSlug: doc.senderTenantSlug, tenantName: doc.senderName },
      receiverStatus: doc.status,
      receiverReference: doc.goodsReceiptNumber,
      lines: doc.lines.map((l) => ({
        lineNumber: l.lineNumber,
        senderProductId: l.senderProductId,
        dispatchedQty: l.senderQtyBase,
        acceptedQty: l.resolutionStatus === 'REJECTED' ? 0 : (l.acceptedQty ?? 0),
        observedQty: l.observedQty,
        discrepancies: l.discrepancies.filter((d) => d.status !== 'REJECTED').map((d) => ({ type: d.discrepancyType, difference: d.difference, notes: d.notes })),
      })),
    };
    const signed = signManifest(ack, key.privateKeyEncrypted);
    const pkg: SptxPackage = {
      format: SPTX_FORMAT,
      version: SPTX_PACKAGE_VERSION,
      kind: 'ACKNOWLEDGEMENT',
      manifest: ack,
      integrity: { algorithm: SPTX_HASH_ALGORITHM, manifestSha256: signed.manifestSha256 },
      signature: { algorithm: SPTX_SIGNATURE_ALGORITHM, keyId: key.keyId, keyFingerprint: key.fingerprint, keyVersion: key.version, value: signed.signature },
    };
    await importRepository.bumpAcknowledgementCount(pool, importId);
    await logEvent(pool, importId, 'ACKNOWLEDGEMENT_EXPORTED', null, null, actor, { receiverStatus: doc.status, manifestSha256: signed.manifestSha256 });
    return { fileName: `${doc.dispatchNumber}-ack.sptx`, pkg };
  },

  // ----- Reconciliation ----------------------------------------------------

  async reconciliation(pool: Pool, importId: string): Promise<{
    import: ImportDocument;
    goodsReceipt: { id: string; grNumber: string; status: string; items: Array<{ id: string; productId: string; productName: string; receivedQuantity: number; unitCost: number; batchNumber: string | null; expiryDate: string | null }> } | null;
    journal: { transactionId: string; transactionNumber: string; totalDebits: number; totalCredits: number; lines: Array<{ accountCode: string; debit: number; credit: number }> } | null;
    stockMovements: Array<{ movementNumber: string; productId: string; quantity: number; unitCost: number | null; batchId: string | null }>;
    lines: Array<{ lineNumber: number; senderProductName: string; localProductName: string | null; dispatchedQty: number; observedQty: number | null; acceptedQty: number | null; receivedInGrn: number | null; variance: number | null; discrepancies: number; openDiscrepancies: number }>;
    events: ImportEvent[];
  }> {
    const doc = await importRepository.getById(pool, importId);
    if (!doc) throw new NotFoundError('Partner transfer import');
    let goodsReceipt = null;
    let journal = null;
    let stockMovements: Array<{ movementNumber: string; productId: string; quantity: number; unitCost: number | null; batchId: string | null }> = [];
    const grItemQty = new Map<string, number>();
    if (doc.goodsReceiptId) {
      const gr = await goodsReceiptRepository.getGRById(pool, doc.goodsReceiptId);
      if (gr) {
        goodsReceipt = {
          id: gr.gr.id,
          grNumber: gr.gr.grNumber,
          status: gr.gr.status,
          items: gr.items.map((i) => ({ id: i.id, productId: i.productId, productName: i.productName, receivedQuantity: Number(i.receivedQuantity), unitCost: Number(i.unitCost), batchNumber: i.batchNumber, expiryDate: i.expiryDate })),
        };
        for (const i of gr.items) grItemQty.set(i.id, Number(i.receivedQuantity));
      }
      const j = await pool.query(
        `SELECT t."Id" AS id, t."TransactionNumber" AS transaction_number, t."TotalDebitAmount" AS total_debits, t."TotalCreditAmount" AS total_credits
         FROM ledger_transactions t
         WHERE t."ReferenceType" = $1 AND t."ReferenceId" = $2 AND COALESCE(t."IsReversed", false) = false
         ORDER BY t."CreatedAt" DESC LIMIT 1`,
        [CROSS_TENANT_RECEIPT_REFERENCE_TYPE, doc.goodsReceiptId],
      );
      if (j.rows[0]) {
        const lines = await pool.query(
          `SELECT a."AccountCode" AS account_code, e."DebitAmount" AS debit_amount, e."CreditAmount" AS credit_amount
           FROM ledger_entries e JOIN accounts a ON a."Id" = e."AccountId" WHERE e."TransactionId" = $1 ORDER BY a."AccountCode"`,
          [j.rows[0].id],
        );
        journal = {
          transactionId: String(j.rows[0].id),
          transactionNumber: String(j.rows[0].transaction_number),
          totalDebits: Number(j.rows[0].total_debits),
          totalCredits: Number(j.rows[0].total_credits),
          lines: lines.rows.map((r: Record<string, unknown>) => ({ accountCode: String(r.account_code), debit: Number(r.debit_amount), credit: Number(r.credit_amount) })),
        };
      }
      const m = await pool.query(
        `SELECT movement_number, product_id, quantity, unit_cost, batch_id FROM stock_movements WHERE reference_type = 'GOODS_RECEIPT' AND reference_id = $1 ORDER BY created_at`,
        [doc.goodsReceiptId],
      );
      stockMovements = m.rows.map((r: Record<string, unknown>) => ({ movementNumber: String(r.movement_number), productId: String(r.product_id), quantity: Number(r.quantity), unitCost: r.unit_cost == null ? null : Number(r.unit_cost), batchId: r.batch_id ? String(r.batch_id) : null }));
    }
    const lines = doc.lines.map((l) => ({
      lineNumber: l.lineNumber,
      senderProductName: l.senderProductName,
      localProductName: l.localProductName,
      dispatchedQty: l.senderQtyBase,
      observedQty: l.observedQty,
      acceptedQty: l.acceptedQty,
      receivedInGrn: l.goodsReceiptItemId ? grItemQty.get(l.goodsReceiptItemId) ?? null : null,
      variance: l.observedQty == null ? null : round6(l.observedQty - l.senderQtyBase),
      discrepancies: l.discrepancies.length,
      openDiscrepancies: l.discrepancies.filter((d) => d.status === 'OPEN').length,
    }));
    return { import: doc, goodsReceipt, journal, stockMovements, lines, events: await transferEventRepository.list(pool, 'IMPORT', importId) };
  },

  async listMappings(pool: Pool, senderTenantId: string) {
    return productMappingRepository.listForSender(pool, senderTenantId);
  },

  async deactivateMapping(pool: Pool, mappingId: string, actor: ImportActor) {
    await productMappingRepository.deactivate(pool, mappingId);
    await auditService.logAction(pool, { entityType: 'PRODUCT', entityId: mappingId, action: 'UPDATE', actionDetails: 'Partner product mapping deactivated', severity: 'INFO', category: 'MASTER_DATA', tags: ['cross-tenant', 'product-mapping'] }, auditCtx(actor));
  },

  async defaultPolicy(): Promise<ProductCreatePolicy> {
    return DEFAULT_PRODUCT_CREATE_POLICY;
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function assertOpenForResolution(status: ImportStatus): void {
  if (!['IMPORTED', 'PRODUCT_REVIEW_REQUIRED', 'READY_FOR_VERIFICATION', 'RECEIVING_IN_PROGRESS'].includes(status)) {
    throw new BusinessError(`Products cannot be changed while the transfer is ${status}`, 'ERR_CT_IMPORT_STATUS');
  }
}

async function withImportTx(
  pool: Pool,
  importId: string,
  actor: ImportActor,
  work: (client: PoolClient, lock: { status: ImportStatus; goods_receipt_id: string | null; version: number }) => Promise<void>,
  forceStatus?: (doc: ImportDocument) => ImportStatus | null,
): Promise<ImportDocument> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lock = await importRepository.lock(client, importId);
    if (!lock) throw new NotFoundError('Partner transfer import');
    await work(client, lock);
    await syncGoodsReceiptDraft(client, importId, actor);
    let doc = await recomputeStatus(client, importId, actor);
    const forced = forceStatus?.(doc) ?? null;
    if (forced === 'REJECTED' && doc.status !== 'REJECTED') {
      await importRepository.markCancelled(client, importId, { status: 'REJECTED', reason: 'Nothing accepted after verification of all lines', userId: actor.userId });
      if (doc.goodsReceiptId && doc.goodsReceiptStatus === 'DRAFT') await goodsReceiptService.cancelGR(client, doc.goodsReceiptId);
      await logEvent(client, importId, 'STATUS_CHANGED', doc.status, 'REJECTED', actor, { reason: 'zero acceptance' });
      doc = (await importRepository.getById(client, importId))!;
    }
    await client.query('COMMIT');
    return doc;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Remove the GRN draft item for a line (keeps at least one item — the GRN rule). */
async function detachGrItem(client: PoolClient, importId: string, line: ImportLine): Promise<void> {
  if (!line.goodsReceiptItemId) return;
  const doc = await importRepository.getById(client, importId);
  if (!doc?.goodsReceiptId || doc.goodsReceiptStatus !== 'DRAFT') return;
  const gr = await goodsReceiptRepository.getGRById(client, doc.goodsReceiptId);
  if (!gr) return;
  if (gr.items.length <= 1) {
    // Last item: leave the GRN draft as-is; status derivation / finalize guard handle it.
    await importRepository.setLineGoodsReceiptItem(client, line.id, null);
    await client.query(`DELETE FROM goods_receipt_items WHERE id = $1 AND goods_receipt_id = $2`, [line.goodsReceiptItemId, doc.goodsReceiptId]);
    return;
  }
  await goodsReceiptService.removeGRItem(client, doc.goodsReceiptId, line.goodsReceiptItemId);
  await importRepository.setLineGoodsReceiptItem(client, line.id, null);
}

/**
 * Create a local product through productService.createProduct (existing workflow).
 * Pre-filled: name, sku, barcode, description, category, base unit, trackExpiry (if sender lot has expiry).
 * NOT copied: selling price, margin, tax, accounting, cost, stores, reorder, supplier links.
 * Creates no stock, no batches, no journals.
 */
async function createLocalProductFromLine(
  client: PoolClient,
  line: { senderProductId: string; sku: string; barcode: string | null; name: string; description: string | null; category: string | null; baseUom: string; quantityBase: number; conversionFactor: number },
  overrides: CreateProductFromLineInput,
  actor: Actor,
) {
  const sku = (overrides.sku ?? line.sku).trim();
  const name = (overrides.name ?? line.name).trim();
  if (!sku || !name) throw new ValidationError('Name and SKU are required to create a product');
  const existingSku = await catalogueLookupRepository.bySku(client, sku);
  if (existingSku.length > 0) {
    throw new BusinessError(`SKU ${sku} already exists locally (${existingSku[0].name}). Map the line to it instead or choose a different SKU.`, 'ERR_CT_SKU_EXISTS');
  }
  const barcode = overrides.barcode === undefined ? line.barcode : overrides.barcode;
  if (barcode) {
    const existingBarcode = await catalogueLookupRepository.byBarcode(client, barcode);
    if (existingBarcode.length > 0) {
      throw new BusinessError(`Barcode ${barcode} already exists locally (${existingBarcode[0].name}). Map the line instead or clear the barcode.`, 'ERR_CT_BARCODE_EXISTS');
    }
  }
  // The sender's base unit travels as the symbol-or-name the sender uses ("tb", "PKT", "Each"). The product
  // engine resolves `unitOfMeasure` by canonical *name* only, so map the sender value onto this tenant's
  // catalogue by symbol or name first; an unknown unit falls back to the tenant default and is caught below.
  const requestedUom = (overrides.unitOfMeasure ?? line.baseUom).trim();
  const localUom = await client.query<{ name: string }>(
    `SELECT name FROM uoms WHERE LOWER(TRIM(symbol)) = LOWER($1) OR LOWER(TRIM(name)) = LOWER($1) ORDER BY (LOWER(TRIM(name)) = LOWER($1)) DESC LIMIT 1`,
    [requestedUom],
  );
  const product = await productService.createProduct(
    {
      name,
      sku,
      barcode: barcode ?? undefined,
      description: (overrides.description === undefined ? line.description : overrides.description) ?? undefined,
      category: (overrides.category === undefined ? line.category : overrides.category) ?? undefined,
      productType: 'inventory',
      availableInRestaurant: true,
      isPreparedFood: false,
      isBuffetCover: false,
      unitOfMeasure: localUom.rows[0]?.name ?? requestedUom,
      conversionFactor: 1,
      costPrice: 0,
      sellingPrice: overrides.sellingPrice ?? 0,
      costingMethod: 'FIFO',
      isTaxable: false,
      taxRate: 0,
      autoUpdatePrice: false,
      quantityOnHand: 0,
      reorderLevel: 0,
      trackExpiry: overrides.trackExpiry ?? false,
      minDaysBeforeExpirySale: 0,
      isActive: true,
      leadTimeDays: 0,
      reorderQuantity: 0,
    },
    client,
  );
  if (!product.id) throw new BusinessError('Product creation did not return an id', 'ERR_CT_PRODUCT_CREATE');
  // A product whose base unit differs from the sender's would receive "3 tb" as "3 Each". Refuse (the
  // caller's transaction/savepoint rolls the create back) unless the operator explicitly confirmed; the
  // caller then records a UOM_MISMATCH discrepancy exactly like a manual map.
  const created = await catalogueLookupRepository.byId(client, product.id);
  const baseUomName = created?.baseUomName ?? null;
  const uomOk = uomNamesCompatible(line.baseUom, baseUomName);
  if (!uomOk && !overrides.confirmUomMismatch) {
    throw new BusinessError(
      `Sender base unit "${line.baseUom}" is not in your unit catalogue; the product would be created with base unit "${baseUomName}". Add the unit in Settings → Units of measure and retry, or confirm the UoM mismatch (a UOM_MISMATCH discrepancy will be recorded for approval).`,
      'ERR_CT_UOM_MISMATCH',
    );
  }
  logger.info('Local product created from partner transfer line', { productId: product.id, sku, baseUomName, uomOk, by: actor.userId });
  return { id: product.id, sku: product.sku ?? sku, name: product.name ?? name, baseUomName, uomOk };
}

export { SPTX_MAX_LINES as IMPORT_MAX_LINES, summarizeImport };
