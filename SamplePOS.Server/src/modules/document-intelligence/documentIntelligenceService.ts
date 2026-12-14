import crypto from 'crypto';
import fs from 'fs/promises';
import { Pool } from 'pg';
import {
  DOC_INTELLIGENCE_ENTITY_TYPE,
  DOC_INTELLIGENCE_METADATA_KEY,
  applyDocIntelligenceStatus,
  canReprocessDocIntelligence,
  createInitialDocIntelligenceState,
  isDocIntReviewBlockingWarning,
  isReadyForAdapter,
  normalizeBusinessDocKey,
  type DocIntelligenceClassification,
  type DocIntelligenceCorrection,
  type DocIntelligenceState,
  type DocIntelligenceStatus,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import { businessDuplicateNote } from '../../../../shared/domain/documentIntelligenceBusinessDuplicate.js';
import {
  pickDocumentExpiryWhenProductTracksExpiry,
  proposedLotUsableOnDraftGr,
} from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import {
  resolveDocumentUnitCostForDraftGr,
  shouldSeedReceivedQuantityFromDocument,
} from '../../../../shared/domain/documentIntelligenceCommercialSsot.js';
import { assertDocIntelligenceAction } from '../../../../shared/domain/documentIntelligenceWorkflowSsot.js';
import { extractLabelBlocks } from '../../../../shared/domain/documentIntelligenceLotExtract.js';
import { localOcr } from './extraction/ocr/localOcr.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import { purchaseOrderService } from '../purchase-orders/purchaseOrderService.js';
import { purchaseOrderRepository } from '../purchase-orders/purchaseOrderRepository.js';
import { goodsReceiptService } from '../goods-receipts/goodsReceiptService.js';
import { goodsReceiptRepository } from '../goods-receipts/goodsReceiptRepository.js';
import { logAction } from '../audit/auditService.js';
import type { AuditContext } from '../../../../shared/types/audit.js';
import { DocumentService } from '../documents/documentService.js';
import type { Document } from '../documents/documentRepository.js';
import { jobQueue } from '../../services/jobQueue.js';
import type { TenantPoolConfig } from '../../db/connectionManager.js';
import logger from '../../utils/logger.js';
import {
  DOC_INTELLIGENCE_ALLOWED_KINDS,
  DOC_INTELLIGENCE_MAX_BYTES,
  detectFileSignature,
} from './fileSignature.js';
import { DocumentIntelligenceRepository } from './documentIntelligenceRepository.js';
import { runExtraction } from './extraction/providerRegistry.js';
import { attachTallyCodeExpiryLots } from './extraction/pdfEmbeddedTextParsers.js';
import {
  buildLotEnrichmentMeta,
  enrichPdfLinesWithPageOcr,
  extractionNeedsLotHeal,
} from './extraction/hybridPdfLotEnrichment.js';
import { resolveSafeDocumentPath } from '../documents/pathSafety.js';
import {
  applyMatchingToState,
  runDocumentMatching,
} from './documentIntelligenceMatchingService.js';
import { docIntCatalogueLookup } from './docIntCatalogueLookup.js';
import { supplierProductMappingRepository } from './supplierProductMappingRepository.js';
import { isAutoResolvedLineMatch } from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import {
  isFinancialSummaryProductCandidate,
  sanitizeDocIntelligenceProductRegion,
  sanitizeExtractionProductLines,
} from '../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { withDocumentLock } from './documentIntelligenceLocks.js';

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function readDocIntelligenceState(doc: Document): DocIntelligenceState | null {
  const meta = asObject(doc.metadata);
  const raw = meta[DOC_INTELLIGENCE_METADATA_KEY];
  if (!raw || typeof raw !== 'object') return null;
  return raw as DocIntelligenceState;
}

function writeStateIntoMetadata(
  doc: Document,
  state: DocIntelligenceState,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const meta = asObject(doc.metadata);
  return {
    ...meta,
    ...extra,
    [DOC_INTELLIGENCE_METADATA_KEY]: state,
  };
}

function setPathValue(target: Record<string, unknown>, pathExpr: string, value: unknown): void {
  const parts = pathExpr.split('.').filter(Boolean);
  if (parts.length === 0) throw new Error('Correction path is empty');
  let cursor: Record<string, unknown> | unknown[] = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    const nextKey = parts[i + 1];
    const isIndex = /^\d+$/.test(nextKey);
    if (Array.isArray(cursor)) {
      const idx = Number(key);
      if (!cursor[idx] || typeof cursor[idx] !== 'object') {
        cursor[idx] = isIndex ? [] : {};
      }
      cursor = cursor[idx] as Record<string, unknown> | unknown[];
    } else {
      if (!cursor[key] || typeof cursor[key] !== 'object') {
        cursor[key] = isIndex ? [] : {};
      }
      cursor = cursor[key] as Record<string, unknown> | unknown[];
    }
  }
  const last = parts[parts.length - 1];
  if (Array.isArray(cursor)) {
    cursor[Number(last)] = value;
  } else {
    cursor[last] = value;
  }
}

function getPathValue(target: Record<string, unknown>, pathExpr: string): unknown {
  const parts = pathExpr.split('.').filter(Boolean);
  let cursor: unknown = target;
  for (const part of parts) {
    if (cursor == null || typeof cursor !== 'object') return undefined;
    cursor = Array.isArray(cursor) ? cursor[Number(part)] : (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

export type DocIntelligenceActor = {
  userId: string;
  audit: AuditContext;
};

export class DocumentIntelligenceService {
  private docs: DocumentService;
  private repo: DocumentIntelligenceRepository;

  constructor(private pool: Pool) {
    this.docs = new DocumentService(pool, {
      maxFileSize: DOC_INTELLIGENCE_MAX_BYTES,
      allowedMimeTypes: [
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/tiff',
        'text/csv',
        'text/plain',
        'application/json',
        'application/xml',
        'text/xml',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-excel',
        'application/octet-stream', // signature layer decides real type
      ],
    });
    this.repo = new DocumentIntelligenceRepository(pool);
  }

  async intake(
    file: Express.Multer.File,
    actor: DocIntelligenceActor,
    options?: {
      revisionOfDocumentId?: string;
      notes?: string;
      tenantPoolConfig?: TenantPoolConfig;
    },
  ): Promise<{ document: Document; state: DocIntelligenceState; physicalDuplicate: boolean }> {
    if (!file?.buffer?.length) {
      throw Object.assign(new Error('No file provided'), { statusCode: 400 });
    }
    if (file.size > DOC_INTELLIGENCE_MAX_BYTES || file.buffer.length > DOC_INTELLIGENCE_MAX_BYTES) {
      throw Object.assign(new Error('File exceeds 10MB limit'), { statusCode: 400 });
    }

    const detected = detectFileSignature(file.buffer, file.originalname);
    if (!DOC_INTELLIGENCE_ALLOWED_KINDS.has(detected.kind)) {
      throw Object.assign(
        new Error(`Unsupported or unrecognized file signature (${detected.kind})`),
        { statusCode: 400 },
      );
    }

    // Never trust browser MIME — overwrite with sniffed type.
    const trustedFile: Express.Multer.File = {
      ...file,
      mimetype: detected.mimeType,
    };

    const contentHash = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const physicalMatches = await this.repo.findByContentHash(contentHash);
    const physicalDuplicateOf = physicalMatches[0]?.id ?? null;

    if (options?.revisionOfDocumentId) {
      const prior = await this.repo.findById(options.revisionOfDocumentId);
      if (!prior) {
        throw Object.assign(new Error('revisionOfDocumentId not found'), { statusCode: 404 });
      }
    }

    let state = createInitialDocIntelligenceState({
      contentHash,
      detectedMimeType: detected.mimeType,
      originalFilename: file.originalname,
      revisionOfDocumentId: options?.revisionOfDocumentId ?? null,
      physicalDuplicateOfDocumentId: physicalDuplicateOf,
    });

    const { document } = await this.docs.uploadDocument(trustedFile, actor.userId, {
      entityType: DOC_INTELLIGENCE_ENTITY_TYPE,
      // Self-associate after create
      tags: ['document-intelligence', `kind:${detected.kind}`],
      metadata: {
        notes: options?.notes ?? null,
        clientMimeIgnored: file.mimetype,
        signatureKind: detected.kind,
        [DOC_INTELLIGENCE_METADATA_KEY]: state,
      },
    });

    // Point entity_id at self for staging ownership without inventing a second table.
    await this.docs.associateWithEntity(document.id, DOC_INTELLIGENCE_ENTITY_TYPE, document.id);
    document.entityId = document.id;

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: document.id,
        entityNumber: document.originalName,
        action: 'CREATE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: {
          module: 'document-intelligence',
          status: state.status,
          contentHash,
          physicalDuplicateOf,
          kind: detected.kind,
        },
      },
      actor.audit,
    );

    // Queue extraction (reuse Bull). Fallback to inline if Redis unavailable.
    try {
      state = applyDocIntelligenceStatus(state, 'QUEUED', { by: actor.userId, note: 'enqueued' });
      await this.persistState(document, state);
      const job = await jobQueue.addJob(
        'document_intelligence',
        'extract',
        {
          documentId: document.id,
          userId: actor.userId,
          tenantPoolConfig: options?.tenantPoolConfig,
        },
        { jobId: `docint-extract-${document.id}`, removeOnComplete: true },
      );
      state = { ...state, jobId: String(job.id), updatedAt: new Date().toISOString() };
      await this.persistState(document, state);
      // Images: kick extraction immediately so OCR is not stranded if the worker lags.
      if (detected.kind === 'jpeg' || detected.kind === 'png' || detected.kind === 'tiff') {
        void this.processExtraction(document.id, actor).catch((kickErr) => {
          logger.warn('DocInt image OCR kick failed (worker may still process)', {
            documentId: document.id,
            error: kickErr instanceof Error ? kickErr.message : String(kickErr),
          });
        });
      }
    } catch (err) {
      logger.warn('DocInt enqueue failed; processing inline', {
        documentId: document.id,
        error: err instanceof Error ? err.message : String(err),
      });
      await this.processExtraction(document.id, actor);
      const refreshed = await this.repo.findById(document.id);
      return {
        document: refreshed ?? document,
        state: refreshed ? (readDocIntelligenceState(refreshed) as DocIntelligenceState) : state,
        physicalDuplicate: Boolean(physicalDuplicateOf),
      };
    }

    const latest = await this.repo.findById(document.id);
    return {
      document: latest ?? document,
      state: latest ? (readDocIntelligenceState(latest) as DocIntelligenceState) : state,
      physicalDuplicate: Boolean(physicalDuplicateOf),
    };
  }

  async processExtraction(documentId: string, actor?: DocIntelligenceActor): Promise<Document> {
    return withDocumentLock(documentId, () => this.processExtractionLocked(documentId, actor));
  }

  private async processExtractionLocked(documentId: string, actor?: DocIntelligenceActor): Promise<Document> {
    const doc = await this.repo.findById(documentId);
    if (!doc) {
      throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    }
    let state = readDocIntelligenceState(doc);
    if (!state) {
      throw Object.assign(new Error('Document is not a DocInt staging record'), { statusCode: 400 });
    }
    // First-run extraction is QUEUED/UPLOADED/PROCESSING. User retry uses the same gate.
    // Never block the worker on QUEUED — that left images stuck with Cancel only.
    if (
      state.status !== 'QUEUED' &&
      state.status !== 'UPLOADED' &&
      state.status !== 'PROCESSING'
    ) {
      assertDocIntelligenceAction(state, 'retry');
    } else if (state.linkedBusiness?.purchaseOrderId) {
      throw Object.assign(
        new Error('Cannot reprocess after a purchase order was prepared'),
        { statusCode: 409 },
      );
    }

    state = applyDocIntelligenceStatus(state, 'PROCESSING', {
      by: actor?.userId ?? null,
      note: 'extraction-start',
    });
    await this.persistState(doc, state);

    try {
      const { filePath } = await this.docs.getDocumentFile(documentId);
      // Double-check jail (getDocumentFile already does).
      resolveSafeDocumentPath(this.docs.getUploadDir(), doc.path);
      const buffer = await fs.readFile(filePath);
      const detected = detectFileSignature(buffer, doc.originalName);

      const rawExtraction = await runExtraction({
        buffer,
        detectedMimeType: detected.mimeType,
        originalFilename: doc.originalName,
        kind: detected.kind,
      });
      // SSOT: financial summary / chrome never enter matching or inventory adapters.
      const { extraction } = sanitizeExtractionProductLines(rawExtraction);

      const autoClass =
        extraction.header.documentTypeHint && extraction.header.documentTypeHint !== 'UNKNOWN'
          ? extraction.header.documentTypeHint
          : 'UNKNOWN';

      const priorSupplierId = state.matching?.supplier?.supplierId ?? null;
      const matching = await runDocumentMatching(
        this.pool,
        extraction.header,
        extraction.lines,
        priorSupplierId,
      );

      // Business-document duplicate hints (distinct from physical hash).
      const businessFingerprint = normalizeBusinessDocKey({
        externalDocumentNumber: extraction.header.externalDocumentNumber,
        supplierId: matching.supplier?.supplierId,
        supplierName: extraction.header.supplierName,
        currency: extraction.header.currency,
      });
      const businessHints = [];
      if (businessFingerprint || extraction.header.externalDocumentNumber?.trim()) {
        const matches = await this.repo.findBusinessDuplicateHints(
          {
            fingerprint: businessFingerprint,
            externalDocumentNumber: extraction.header.externalDocumentNumber,
            supplierId: matching.supplier?.supplierId,
            supplierName: extraction.header.supplierName,
            currency: extraction.header.currency,
          },
          documentId,
        );
        for (const m of matches) {
          businessHints.push({
            kind: 'BUSINESS_DOCUMENT' as const,
            otherDocumentId: m.id,
            note: businessDuplicateNote(
              {
                externalDocumentNumber: extraction.header.externalDocumentNumber,
                supplierId: matching.supplier?.supplierId,
                supplierName: extraction.header.supplierName,
                currency: extraction.header.currency,
                isRevision: Boolean(state.revisionOfDocumentId),
              },
              m.id,
            ),
          });
        }
      }

      state = {
        ...state,
        extraction,
        originalExtraction: state.originalExtraction ?? structuredClone(extraction),
        businessFingerprint,
        businessDuplicateHints: businessHints,
        matching,
        failureReason: null,
        classification:
          state.classificationSource === 'HUMAN' ? state.classification : autoClass,
        updatedAt: new Date().toISOString(),
      };

      const needsReview =
        autoClass === 'UNKNOWN' ||
        extraction.warnings.some(isDocIntReviewBlockingWarning) ||
        businessHints.length > 0 ||
        Boolean(state.physicalDuplicateOfDocumentId) ||
        !matching.supplier?.supplierId ||
        matching.lines.some((l) => !isAutoResolvedLineMatch(l.status) && l.status !== 'SKIPPED');

      const nextStatus: DocIntelligenceStatus = needsReview ? 'NEEDS_REVIEW' : 'EXTRACTED';

      state = applyDocIntelligenceStatus(state, nextStatus, {
        by: actor?.userId ?? null,
        note: 'extraction-complete',
      });
      state = applyMatchingToState(state, matching, actor?.userId ?? null);
      await this.persistState(doc, state);

      if (actor) {
        await logAction(
          this.pool,
          {
            entityType: 'SYSTEM',
            entityId: documentId,
            entityNumber: doc.originalName,
            action: 'UPDATE',
            category: 'SYSTEM',
            severity: 'INFO',
            newValues: {
              module: 'document-intelligence',
              status: state.status,
              providerId: extraction.providerId,
              classification: state.classification,
            },
          },
          actor.audit,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state = {
        ...state,
        failureReason: message,
        updatedAt: new Date().toISOString(),
      };
      state = applyDocIntelligenceStatus(state, 'FAILED', {
        by: actor?.userId ?? null,
        note: message,
      });
      await this.persistState(doc, state);
      throw err;
    }

    const latest = await this.repo.findById(documentId);
    if (!latest) throw new Error('Document missing after extraction');
    return latest;
  }

  async list(filters: {
    status?: DocIntelligenceStatus;
    classification?: DocIntelligenceClassification;
    search?: string;
    page: number;
    limit: number;
  }) {
    const offset = (filters.page - 1) * filters.limit;
    const result = await this.repo.list({ ...filters, offset, limit: filters.limit });
    return {
      items: result.documents.map((d) => ({
        document: d,
        state: readDocIntelligenceState(d),
      })),
      total: result.total,
      page: filters.page,
      limit: filters.limit,
      totalPages: Math.ceil(result.total / filters.limit) || 1,
    };
  }

  async get(id: string) {
    const document = await this.repo.findById(id);
    if (!document) {
      throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    }
    let state = readDocIntelligenceState(document);
    if (state?.extraction?.lines?.length) {
      // Product-region SSOT first — drop stale Subtotal/Balance Due false products.
      state = await this.ensureProductRegionCurrent(document, state);
      state = await this.ensureLotFieldsCurrent(document, state);
    }
    if (state?.matching?.lines?.length) {
      state = await this.enrichMatchingTrackExpiry(state);
    }
    return { document, state };
  }

  /**
   * Durable heal: strip financial-summary / chrome rows from staged extraction + matching.
   * Uses DOCINT_PRODUCT_REGION_REVISION so rule changes re-sanitise once; no inventing.
   */
  private async ensureProductRegionCurrent(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    const { state: next, changed } = sanitizeDocIntelligenceProductRegion(state);
    if (changed) {
      await this.persistState(document, next);
    }
    return next;
  }

  /**
   * Repair in-memory extraction: Tally 8-digit codes → expiry; drop supplier-code-as-batch echoes.
   * Does not invent expiry when the code is not a calendar date.
   */
  private enrichExtractionExpiryFromTallyCodes(state: DocIntelligenceState): DocIntelligenceState {
    if (!state.extraction?.lines?.length) return state;
    const lines = attachTallyCodeExpiryLots(state.extraction.lines);
    return {
      ...state,
      extraction: { ...state.extraction, lines },
    };
  }

  /**
   * Durable heal for staging PDFs: always bring Batch/Mfg/Expiry current before review or draft GR.
   * Uses lotEnrichment revision/status so stale pre-hybrid extracts are rescanned once and persisted.
   * Does not invent dates or post stock.
   */
  private async enrichExtractionLotsFromStoredPdf(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<{ state: DocIntelligenceState; enriched: boolean }> {
    if (!state.extraction?.lines?.length) return { state, enriched: false };
    if (!extractionNeedsLotHeal(state.extraction)) return { state, enriched: false };
    try {
      const { filePath } = await this.docs.getDocumentFile(document.id);
      const buffer = await fs.readFile(filePath);
      const detected = detectFileSignature(buffer, document.originalName);
      if (detected.kind !== 'pdf' && detected.mimeType !== 'application/pdf') {
        const next: DocIntelligenceState = {
          ...state,
          extraction: {
            ...state.extraction,
            lotEnrichment: buildLotEnrichmentMeta('SKIPPED_NOT_PDF', 0),
          },
          updatedAt: new Date().toISOString(),
        };
        return { state: next, enriched: true };
      }
      const hybrid = await enrichPdfLinesWithPageOcr({
        pdfBuffer: buffer,
        embeddedText: state.extraction.header?.rawTextPreview || '',
        lines: state.extraction.lines,
        filename: document.originalName,
        pageCount: state.extraction.pageCount ?? undefined,
      });
      const next: DocIntelligenceState = {
        ...state,
        extraction: {
          ...state.extraction,
          lines: hybrid.lines,
          warnings: [...(state.extraction.warnings ?? []), ...hybrid.warnings],
          lotEnrichment: buildLotEnrichmentMeta(hybrid.status, hybrid.ocrPageCount),
        },
        updatedAt: new Date().toISOString(),
      };
      return { state: next, enriched: true };
    } catch (err) {
      logger.warn('DocInt hybrid lot re-enrichment failed — will retry on next get/draft GR', {
        documentId: document.id,
        error: err instanceof Error ? err.message : String(err),
      });
      // Do not mark UNAVAILABLE on thrown errors — leave unmarked so the next call retries.
      return { state, enriched: false };
    }
  }

  /** Single entry: tally codes + hybrid PDF heal, persist when healed. */
  private async ensureLotFieldsCurrent(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    let next = this.enrichExtractionExpiryFromTallyCodes(state);
    const lotFix = await this.enrichExtractionLotsFromStoredPdf(document, next);
    next = lotFix.state;
    if (lotFix.enriched) {
      await this.persistState(document, next);
    }
    return next;
  }

  /** Ensure matched candidates expose catalogue trackExpiry for DocInt lot UI (BR-INV-011). */
  private async enrichMatchingTrackExpiry(state: DocIntelligenceState): Promise<DocIntelligenceState> {
    const lines = [];
    for (const ml of state.matching?.lines ?? []) {
      if (!ml.localProductId) {
        lines.push(ml);
        continue;
      }
      const known = (ml.candidates ?? []).find((c) => c.productId === ml.localProductId);
      if (known && typeof known.trackExpiry === 'boolean') {
        lines.push(ml);
        continue;
      }
      const cat = await docIntCatalogueLookup.byId(this.pool, ml.localProductId);
      if (!cat) {
        lines.push(ml);
        continue;
      }
      const candidates = (ml.candidates?.length
        ? ml.candidates
        : [{ ...cat, matchedOn: (ml.matchedOn ?? 'MANUAL') as never }]
      ).map((c) =>
        c.productId === cat.productId ? { ...c, trackExpiry: Boolean(cat.trackExpiry) } : c,
      );
      lines.push({ ...ml, candidates });
    }
    return {
      ...state,
      matching: state.matching
        ? { ...state.matching, lines }
        : state.matching,
    };
  }

  async getFile(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) {
      throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    }
    // Staging ACL: uploader or purchasing/accounting readers (enforced at route).
    // Extra guard: never serve non-DocInt entity types through this API.
    if (document.entityType !== DOC_INTELLIGENCE_ENTITY_TYPE) {
      throw Object.assign(new Error('Forbidden'), { statusCode: 403 });
    }
    void actor;
    return this.docs.getDocumentFile(id);
  }

  async classify(
    id: string,
    classification: DocIntelligenceClassification,
    actor: DocIntelligenceActor,
    reason?: string,
  ) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    assertDocIntelligenceAction(state, 'correctFields');

    const previous = state.classification;
    state = {
      ...state,
      classification,
      classificationSource: 'HUMAN',
      updatedAt: new Date().toISOString(),
    };
    if (state.status === 'EXTRACTED' || state.status === 'NEEDS_REVIEW' || state.status === 'FAILED') {
      state = applyDocIntelligenceStatus(state, 'NEEDS_REVIEW', {
        by: actor.userId,
        note: reason ?? 'human-classification',
      });
    }
    await this.persistState(document, state);

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'UPDATE',
        category: 'SYSTEM',
        severity: 'INFO',
        oldValues: { classification: previous },
        newValues: { classification, reason: reason ?? null, module: 'document-intelligence' },
      },
      actor.audit,
    );

    return this.get(id);
  }

  async correct(
    id: string,
    pathExpr: string,
    newValue: unknown,
    actor: DocIntelligenceActor,
    reason?: string,
  ) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    if (!state.extraction) {
      throw Object.assign(new Error('No extraction to correct'), { statusCode: 409 });
    }
    assertDocIntelligenceAction(
      state,
      pathExpr.includes('proposedLots') ? 'editLots' : 'correctFields',
    );

    if (!state.originalExtraction) {
      state = { ...state, originalExtraction: structuredClone(state.extraction) };
    }

    const extractionObj = structuredClone(state.extraction) as unknown as Record<string, unknown>;
    const previousValue = getPathValue(extractionObj, pathExpr);
    setPathValue(extractionObj, pathExpr, newValue);

    const correction: DocIntelligenceCorrection = {
      path: pathExpr,
      previousValue,
      newValue,
      correctedBy: actor.userId,
      correctedAt: new Date().toISOString(),
      reason,
    };

    state = {
      ...state,
      extraction: extractionObj as unknown as typeof state.extraction,
      corrections: [...state.corrections, correction],
      updatedAt: new Date().toISOString(),
    };
    state = applyDocIntelligenceStatus(state, 'NEEDS_REVIEW', {
      by: actor.userId,
      note: `correction:${pathExpr}`,
    });
    await this.persistState(document, state);

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'UPDATE',
        category: 'SYSTEM',
        severity: 'INFO',
        oldValues: { path: pathExpr, previousValue },
        newValues: { path: pathExpr, newValue, module: 'document-intelligence' },
      },
      actor.audit,
    );

    return this.get(id);
  }

  async reprocess(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    const state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    if (!canReprocessDocIntelligence(state.status)) {
      throw Object.assign(new Error(`Cannot reprocess from status ${state.status}`), { statusCode: 409 });
    }
    return this.processExtraction(id, actor);
  }

  async cancel(id: string, actor: DocIntelligenceActor, reason?: string) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });

    // Hard stop if goods were already received — cancel never reverses inventory.
    const grId = state.linkedBusiness?.goodsReceiptId;
    if (grId) {
      const grRow = await this.pool.query<{ status: string; receipt_number: string | null }>(
        `SELECT status, receipt_number FROM goods_receipts WHERE id = $1`,
        [grId],
      );
      const grStatus = String(grRow.rows[0]?.status ?? '').toUpperCase();
      const grNumber = grRow.rows[0]?.receipt_number ?? state.linkedBusiness?.goodsReceiptNumber ?? grId;
      if (grStatus === 'COMPLETED') {
        throw Object.assign(
          new Error(
            `Cannot cancel — goods already received on ${grNumber}. Use Goods Receipts to reverse if permitted.`,
          ),
          { statusCode: 409 },
        );
      }
      throw Object.assign(
        new Error(
          `Cannot cancel — goods receipt ${grNumber} is already linked (${grStatus || 'DRAFT'}). Manage it on Goods Receipts.`,
        ),
        { statusCode: 409 },
      );
    }
    if (state.linkedBusiness?.purchaseOrderId) {
      throw Object.assign(
        new Error(
          `Cannot cancel — purchase order ${
            state.linkedBusiness.purchaseOrderNumber ?? state.linkedBusiness.purchaseOrderId
          } is already linked. Cancel does not undo that PO.`,
        ),
        { statusCode: 409 },
      );
    }

    assertDocIntelligenceAction(state, 'cancel');
    state = applyDocIntelligenceStatus(state, 'CANCELLED', {
      by: actor.userId,
      note: reason ?? 'cancelled',
    });
    await this.persistState(document, state);
    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'CANCEL',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: { module: 'document-intelligence', reason: reason ?? null },
      },
      actor.audit,
    );
    return this.get(id);
  }

  /** Re-run catalogue matching without re-extracting (Increment 2). */
  async rematch(id: string, actor: DocIntelligenceActor) {
    return withDocumentLock(id, () => this.rematchLocked(id, actor));
  }

  private async rematchLocked(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state?.extraction) {
      throw Object.assign(new Error('No extraction available to match'), { statusCode: 409 });
    }
    assertDocIntelligenceAction(state, 'rematch');
    // Product-region SSOT before rematch — never re-match summary chrome as products.
    state = await this.ensureProductRegionCurrent(document, state);

    const matching = await runDocumentMatching(
      this.pool,
      state.extraction!.header,
      state.extraction!.lines,
      state.matching?.supplier?.supplierId ?? null,
    );
    state = applyMatchingToState(state, matching, actor.userId);
    await this.persistState(document, state);

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'UPDATE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: {
          module: 'document-intelligence',
          action: 'rematch',
          supplierId: matching.supplier?.supplierId ?? null,
          lineCount: matching.lines.length,
        },
      },
      actor.audit,
    );
    return this.get(id);
  }

  async selectSupplier(id: string, supplierId: string, actor: DocIntelligenceActor, reason?: string) {
    return withDocumentLock(id, () => this.selectSupplierLocked(id, supplierId, actor, reason));
  }

  private async selectSupplierLocked(
    id: string,
    supplierId: string,
    actor: DocIntelligenceActor,
    reason?: string,
  ) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state?.extraction) {
      throw Object.assign(new Error('No extraction available'), { statusCode: 409 });
    }
    assertDocIntelligenceAction(state, 'editSupplier');
    state = await this.ensureProductRegionCurrent(document, state);

    const supplier = await this.pool.query(
      `SELECT "Id" as id, "CompanyName" as name, "SupplierCode" as supplier_number,
              "TaxId" as tax_id, "IsActive" as is_active
       FROM suppliers WHERE "Id" = $1`,
      [supplierId],
    );
    if (!supplier.rows[0]) {
      throw Object.assign(new Error('Supplier not found'), { statusCode: 404 });
    }

    // Re-run line matching under chosen supplier context (mapping lookup).
    const matching = await runDocumentMatching(
      this.pool,
      state.extraction!.header,
      state.extraction!.lines,
      supplierId,
    );
    matching.supplier = {
      status: 'MATCHED_MANUAL',
      supplierId,
      matchedOn: 'MANUAL',
      candidates: [
        {
          supplierId,
          name: String(supplier.rows[0].name),
          supplierNumber:
            supplier.rows[0].supplier_number != null ? String(supplier.rows[0].supplier_number) : null,
          taxId: supplier.rows[0].tax_id != null ? String(supplier.rows[0].tax_id) : null,
          isActive: Boolean(supplier.rows[0].is_active),
          matchedOn: 'MANUAL',
        },
      ],
      reason: reason ?? null,
    };

    state = applyMatchingToState(state, matching, actor.userId);
    await this.persistState(document, state);

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'UPDATE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: { module: 'document-intelligence', action: 'select-supplier', supplierId, reason: reason ?? null },
      },
      actor.audit,
    );
    return this.get(id);
  }

  async selectLineProduct(
    id: string,
    input: {
      sourceLineNumber: number;
      localProductId: string;
      purchaseUomId?: string | null;
      saveMapping?: boolean;
      supplierProductCode?: string | null;
      approvedDescription?: string | null;
      packSize?: string | null;
      reason?: string;
    },
    actor: DocIntelligenceActor,
  ) {
    return withDocumentLock(id, () => this.selectLineProductLocked(id, input, actor));
  }

  private async selectLineProductLocked(
    id: string,
    input: {
      sourceLineNumber: number;
      localProductId: string;
      purchaseUomId?: string | null;
      saveMapping?: boolean;
      supplierProductCode?: string | null;
      approvedDescription?: string | null;
      packSize?: string | null;
      reason?: string;
    },
    actor: DocIntelligenceActor,
  ) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state?.extraction || !state.matching) {
      throw Object.assign(new Error('Matching state missing — run rematch first'), { statusCode: 409 });
    }
    assertDocIntelligenceAction(state, 'editProduct');

    const product = await docIntCatalogueLookup.byId(this.pool, input.localProductId);
    if (!product || !product.isActive) {
      throw Object.assign(new Error('Product not found or inactive'), { statusCode: 404 });
    }

    const lineIdx = state.matching.lines.findIndex(
      (l) => l.sourceLineNumber === input.sourceLineNumber,
    );
    if (lineIdx < 0) {
      throw Object.assign(new Error('Line not found in matching state'), { statusCode: 404 });
    }

    const lines = [...state.matching.lines];
    lines[lineIdx] = {
      ...lines[lineIdx],
      status: 'MATCHED_MANUAL',
      localProductId: product.productId,
      matchedOn: 'MANUAL',
      candidates: [{ ...product, matchedOn: 'MANUAL' }],
      reason: input.reason ?? 'Human selected product',
      uomCompatible: true,
      selectedPurchaseUomId: input.purchaseUomId ?? null,
    };

    const matching = {
      ...state.matching,
      matchedAt: new Date().toISOString(),
      lines,
    };
    const supplierId = matching.supplier?.supplierId ?? null;
    const extractedLine = state.extraction.lines.find(
      (l) => l.sourceLineNumber === input.sourceLineNumber,
    );
    const code =
      input.supplierProductCode?.trim() ||
      extractedLine?.supplierProductCode?.trim() ||
      null;

    state = applyMatchingToState(state, matching, actor.userId);
    await this.persistState(document, state);

    if (input.saveMapping && supplierId && code) {
      await supplierProductMappingRepository.approve(this.pool, {
        supplierId,
        supplierProductCode: code,
        localProductId: product.productId,
        purchaseUomId: input.purchaseUomId,
        approvedDescription: input.approvedDescription ?? extractedLine?.description ?? null,
        packSize: input.packSize ?? extractedLine?.packSize ?? null,
        approvedBy: actor.userId,
        source: 'AUTO_SUGGEST_ACCEPTED',
        notes: input.reason ?? null,
      });
    }

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'UPDATE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: {
          module: 'document-intelligence',
          action: 'select-line-product',
          sourceLineNumber: input.sourceLineNumber,
          localProductId: product.productId,
          saveMapping: Boolean(input.saveMapping && supplierId && code),
        },
      },
      actor.audit,
    );
    return this.get(id);
  }

  async skipLine(id: string, sourceLineNumber: number, actor: DocIntelligenceActor, reason?: string) {
    return withDocumentLock(id, () => this.skipLineLocked(id, sourceLineNumber, actor, reason));
  }

  private async skipLineLocked(
    id: string,
    sourceLineNumber: number,
    actor: DocIntelligenceActor,
    reason?: string,
  ) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state?.matching) {
      throw Object.assign(new Error('Matching state missing'), { statusCode: 409 });
    }
    assertDocIntelligenceAction(state, 'editProduct');
    const lineIdx = state.matching.lines.findIndex((l) => l.sourceLineNumber === sourceLineNumber);
    if (lineIdx < 0) throw Object.assign(new Error('Line not found'), { statusCode: 404 });

    const lines = [...state.matching.lines];
    lines[lineIdx] = {
      ...lines[lineIdx],
      status: 'SKIPPED',
      localProductId: null,
      matchedOn: null,
      reason: reason ?? 'Skipped by reviewer',
      uomCompatible: null,
    };
    state = applyMatchingToState(
      state,
      { ...state.matching, matchedAt: new Date().toISOString(), lines },
      actor.userId,
    );
    await this.persistState(document, state);
    return this.get(id);
  }

  async approveSupplierMapping(
    actor: DocIntelligenceActor,
    input: {
      supplierId: string;
      supplierProductCode: string;
      localProductId: string;
      purchaseUomId?: string | null;
      approvedDescription?: string | null;
      packSize?: string | null;
      notes?: string | null;
    },
  ) {
    const product = await docIntCatalogueLookup.byId(this.pool, input.localProductId);
    if (!product) throw Object.assign(new Error('Product not found'), { statusCode: 404 });

    const mapping = await supplierProductMappingRepository.approve(this.pool, {
      ...input,
      approvedBy: actor.userId,
      source: 'MANUAL_REVIEW',
    });

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: mapping.id,
        entityNumber: `${input.supplierId}:${input.supplierProductCode}`,
        action: 'CREATE',
        category: 'MASTER_DATA',
        severity: 'INFO',
        newValues: {
          module: 'document-intelligence',
          action: 'approve-supplier-product-mapping',
          supplierId: input.supplierId,
          supplierProductCode: input.supplierProductCode,
          localProductId: input.localProductId,
        },
      },
      actor.audit,
    );
    return mapping;
  }

  async listSupplierMappings(supplierId: string, includeInactive = false) {
    return supplierProductMappingRepository.listForSupplier(this.pool, supplierId, includeInactive);
  }

  /** Human confirms review complete → READY_FOR_ADAPTER (no business posting). */
  async markReadyForAdapter(id: string, actor: DocIntelligenceActor) {
    return withDocumentLock(id, () => this.markReadyForAdapterLocked(id, actor));
  }

  private async markReadyForAdapterLocked(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    assertDocIntelligenceAction(state, 'markReady');
    if (!isReadyForAdapter(state)) {
      throw Object.assign(
        new Error(
          'Not ready: require non-UNKNOWN classification, matched supplier, and every non-skipped line matched to a product',
        ),
        { statusCode: 409 },
      );
    }
    state = applyDocIntelligenceStatus(state, 'READY_FOR_ADAPTER', {
      by: actor.userId,
      note: 'review-complete',
    });
    await this.persistState(document, state);
    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'APPROVE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: { module: 'document-intelligence', action: 'ready-for-adapter' },
      },
      actor.audit,
    );
    return this.get(id);
  }

  /**
   * Adapter: create DRAFT PO via existing purchaseOrderService.createPO only.
   * Does not submit, send, receive, or post AP.
   */
  async prepareDraftPurchaseOrder(id: string, actor: DocIntelligenceActor) {
    return withDocumentLock(id, () => this.prepareDraftPurchaseOrderLocked(id, actor));
  }

  private async prepareDraftPurchaseOrderLocked(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });

    if (state.linkedBusiness?.purchaseOrderId) {
      return {
        ...(await this.get(id)),
        alreadyPrepared: true as const,
      };
    }
    // Product-region SSOT before adapter — never seed PO from summary-as-product rows.
    state = await this.ensureProductRegionCurrent(document, state);
    assertDocIntelligenceAction(state, 'draftPo');

    if (state.status !== 'READY_FOR_ADAPTER') {
      if (isReadyForAdapter(state)) {
        state = applyDocIntelligenceStatus(state, 'READY_FOR_ADAPTER', {
          by: actor.userId,
          note: 'auto-ready-before-po-adapter',
        });
        await this.persistState(document, state);
      } else {
        throw Object.assign(
          new Error('Document must be READY_FOR_ADAPTER (complete matching + classification) before draft PO'),
          { statusCode: 409 },
        );
      }
    }

    const supplierId = state.matching?.supplier?.supplierId;
    if (!supplierId) {
      throw Object.assign(new Error('Matched supplier required'), { statusCode: 409 });
    }

    const extractionLines = state.extraction?.lines ?? [];
    const matchedLines = (state.matching?.lines ?? []).filter((l) => {
      if (l.status === 'SKIPPED' || !l.localProductId) return false;
      const ext = extractionLines.find((e) => e.sourceLineNumber === l.sourceLineNumber);
      // Defence-in-depth: never create PO items from financial-summary chrome.
      if (
        ext &&
        isFinancialSummaryProductCandidate({
          description: ext.description,
          quantity: ext.quantity,
          uom: ext.uom,
          unitPrice: ext.unitPrice,
          lineTotal: ext.lineTotal,
        })
      ) {
        return false;
      }
      return true;
    });
    if (!matchedLines.length) {
      throw Object.assign(new Error('No matched product lines to create PO items'), { statusCode: 409 });
    }

    const items = [];
    for (const ml of matchedLines) {
      const ext = extractionLines.find((l) => l.sourceLineNumber === ml.sourceLineNumber);
      const qty = Number(ext?.quantity);
      const unitCost = Number(ext?.unitPrice);
      if (!(qty > 0)) {
        throw Object.assign(
          new Error(`Line ${ml.sourceLineNumber} needs a positive quantity before draft PO`),
          { statusCode: 409 },
        );
      }
      if (!(unitCost >= 0) || Number.isNaN(unitCost)) {
        throw Object.assign(
          new Error(`Line ${ml.sourceLineNumber} needs a non-negative unit price before draft PO`),
          { statusCode: 409 },
        );
      }
      const product = await docIntCatalogueLookup.byId(this.pool, ml.localProductId!);
      items.push({
        productId: ml.localProductId!,
        productName: product?.name || ext?.description || 'Item',
        quantity: qty,
        unitCost,
        uomId: ml.selectedPurchaseUomId ?? null,
      });
    }

    const docRef = state.extraction?.header?.externalDocumentNumber;
    const notes = [
      `DocInt staging ${id}`,
      docRef ? `sourceDoc=${docRef}` : null,
      state.classification ? `class=${state.classification}` : null,
    ]
      .filter(Boolean)
      .join('; ');

    const existingByNotes = await purchaseOrderRepository.findOpenPoByNoteContains(
      this.pool,
      supplierId,
      `DocInt staging ${id}`,
    );
    if (existingByNotes) {
      const bundle = await purchaseOrderRepository.getPOById(this.pool, existingByNotes.id);
      state = {
        ...state,
        linkedBusiness: {
          purchaseOrderId: existingByNotes.id,
          purchaseOrderNumber: existingByNotes.poNumber,
          preparedAt: new Date().toISOString(),
          preparedBy: actor.userId,
        },
        updatedAt: new Date().toISOString(),
      };
      await this.persistState(document, state);
      await logAction(
        this.pool,
        {
          entityType: 'SYSTEM',
          entityId: id,
          entityNumber: document.originalName,
          action: 'CREATE',
          category: 'SYSTEM',
          severity: 'INFO',
          newValues: {
            module: 'document-intelligence',
            action: 'prepare-draft-po-reuse',
            purchaseOrderId: existingByNotes.id,
            purchaseOrderNumber: existingByNotes.poNumber,
          },
        },
        actor.audit,
      );
      return {
        ...(await this.get(id)),
        purchaseOrder: bundle
          ? { po: bundle.po, items: bundle.items }
          : { po: existingByNotes, items: [] },
        alreadyPrepared: true as const,
      };
    }

    const { po, items: poItems } = await purchaseOrderService.createPO(this.pool, {
      supplierId,
      orderDate: getBusinessDate(),
      expectedDate: state.extraction?.header?.dueDate || null,
      notes,
      createdBy: actor.userId,
      items,
    });

    state = {
      ...state,
      linkedBusiness: {
        purchaseOrderId: po.id,
        purchaseOrderNumber: po.poNumber,
        preparedAt: new Date().toISOString(),
        preparedBy: actor.userId,
      },
      updatedAt: new Date().toISOString(),
    };
    // Stay READY_FOR_ADAPTER — COMMITTED reserved for authoritative business commit (Inc 5+).
    await this.persistState(document, state);

    // Soft-link original file metadata only (still DOC_INTELLIGENCE staging owner).
    // Business entity association after full commit remains for later increments.

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'CREATE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: {
          module: 'document-intelligence',
          action: 'prepare-draft-po',
          purchaseOrderId: po.id,
          purchaseOrderNumber: state.linkedBusiness?.purchaseOrderNumber,
          itemCount: poItems.length,
        },
      },
      actor.audit,
    );

    return {
      ...(await this.get(id)),
      purchaseOrder: { po, items: poItems },
      alreadyPrepared: false as const,
    };
  }

  /**
   * Adapter: prepare DRAFT goods receipt against linked PO via existing createGR only.
   * Submits DRAFT PO → PENDING when needed (existing submitPO). Never calls finalizeGR.
   */
  async prepareDraftGoodsReceipt(id: string, actor: DocIntelligenceActor) {
    return withDocumentLock(id, () => this.prepareDraftGoodsReceiptLocked(id, actor));
  }

  private async prepareDraftGoodsReceiptLocked(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    // Product-region SSOT then lot heal — never leave stale summary-as-product or BR-INV-011 gaps.
    state = await this.ensureProductRegionCurrent(document, state);
    state = await this.ensureLotFieldsCurrent(document, state);

    if (state.linkedBusiness?.goodsReceiptId) {
      return {
        ...(await this.get(id)),
        alreadyPrepared: true as const,
      };
    }
    assertDocIntelligenceAction(state, 'draftGr');

    const purchaseOrderId = state.linkedBusiness?.purchaseOrderId;
    if (!purchaseOrderId) {
      throw Object.assign(
        new Error('Prepare a draft purchase order before creating a goods receipt'),
        { statusCode: 409 },
      );
    }

    if (state.status !== 'READY_FOR_ADAPTER' && state.status !== 'COMMITTED') {
      if (isReadyForAdapter(state)) {
        state = applyDocIntelligenceStatus(state, 'READY_FOR_ADAPTER', {
          by: actor.userId,
          note: 'auto-ready-before-gr-adapter',
        });
        await this.persistState(document, state);
      } else {
        throw Object.assign(
          new Error('Document must be READY_FOR_ADAPTER before draft goods receipt'),
          { statusCode: 409 },
        );
      }
    }

    let poBundle = await purchaseOrderRepository.getPOById(this.pool, purchaseOrderId);
    if (!poBundle) {
      throw Object.assign(new Error('Linked purchase order not found'), { statusCode: 404 });
    }

    let poSubmitted = false;
    if (poBundle.po.status === 'DRAFT') {
      await purchaseOrderService.submitPO(this.pool, purchaseOrderId, actor.userId);
      poSubmitted = true;
      poBundle = await purchaseOrderRepository.getPOById(this.pool, purchaseOrderId);
      if (!poBundle) {
        throw Object.assign(new Error('Linked purchase order not found after submit'), {
          statusCode: 404,
        });
      }
    }

    const existingDraft = await goodsReceiptRepository.findDraftGRByPurchaseOrderId(
      this.pool,
      purchaseOrderId,
    );
    if (existingDraft) {
      state = {
        ...state,
        linkedBusiness: {
          ...(state.linkedBusiness ?? {}),
          purchaseOrderId,
          purchaseOrderNumber:
            state.linkedBusiness?.purchaseOrderNumber ?? poBundle.po.poNumber ?? null,
          goodsReceiptId: existingDraft.id,
          goodsReceiptNumber: existingDraft.grNumber ?? null,
          grPreparedAt: new Date().toISOString(),
          grPreparedBy: actor.userId,
        },
        updatedAt: new Date().toISOString(),
      };
      await this.persistState(document, state);
      await logAction(
        this.pool,
        {
          entityType: 'SYSTEM',
          entityId: id,
          entityNumber: document.originalName,
          action: 'CREATE',
          category: 'SYSTEM',
          severity: 'INFO',
          newValues: {
            module: 'document-intelligence',
            action: 'prepare-draft-gr-reuse',
            goodsReceiptId: existingDraft.id,
            purchaseOrderId,
            poSubmitted,
          },
        },
        actor.audit,
      );
      return {
        ...(await this.get(id)),
        goodsReceipt: existingDraft,
        alreadyPrepared: true as const,
        poSubmitted,
      };
    }

    const seedReceived = shouldSeedReceivedQuantityFromDocument(state.classification);

    const qtyByProduct = new Map<string, number>();
    const docUnitByProduct = new Map<string, number>();
    for (const ml of state.matching?.lines ?? []) {
      if (!ml.localProductId || ml.status === 'SKIPPED') continue;
      const ext = state.extraction?.lines?.find(
        (l) => l.sourceLineNumber === ml.sourceLineNumber,
      );
      const q = Number(ext?.quantity);
      if (seedReceived && q > 0) {
        qtyByProduct.set(ml.localProductId, (qtyByProduct.get(ml.localProductId) ?? 0) + q);
      }
      const priced = resolveDocumentUnitCostForDraftGr({
        documentUnitPrice: ext?.unitPrice,
        poUnitCost: null,
      });
      if (priced.source === 'DOCUMENT') {
        docUnitByProduct.set(ml.localProductId, priced.unitCost);
      }
    }

    const items: Array<{
      poItemId: string;
      productId: string;
      productName: string;
      orderedQuantity: number;
      receivedQuantity: number;
      unitCost: number;
      uomId: string | null;
      batchNumber?: string | null;
      expiryDate?: string | null;
    }> = [];

    const usedExtracted = new Set<number>();
    const trackExpiryCache = new Map<string, boolean>();
    for (const poi of poBundle.items) {
      const ordered = Number(poi.quantity);
      const matched = (state.matching?.lines ?? []).filter(
        (ml) => ml.localProductId === poi.productId && ml.status !== 'SKIPPED',
      );
      const extractLines = matched
        .map((ml) =>
          state!.extraction?.lines?.find((l) => l.sourceLineNumber === ml.sourceLineNumber),
        )
        .filter((l): l is NonNullable<typeof l> => !!l && !usedExtracted.has(l.sourceLineNumber));

      let trackExpiry = matched.some((ml) =>
        (ml.candidates ?? []).some(
          (c) => c.productId === poi.productId && Boolean(c.trackExpiry),
        ),
      );
      if (!trackExpiry && poi.productId) {
        if (!trackExpiryCache.has(poi.productId)) {
          const cat = await docIntCatalogueLookup.byId(this.pool, poi.productId);
          trackExpiryCache.set(poi.productId, Boolean(cat?.trackExpiry));
        }
        trackExpiry = trackExpiryCache.get(poi.productId) === true;
      }

      const lots = extractLines.flatMap((l) => {
        usedExtracted.add(l.sourceLineNumber);
        const proposed = l.proposedLots ?? [];
        const autoExpiry = pickDocumentExpiryWhenProductTracksExpiry(l, trackExpiry);
        const lineCost = resolveDocumentUnitCostForDraftGr({
          documentUnitPrice: l.unitPrice,
          poUnitCost: poi.unitCost,
        }).unitCost;
        if (proposed.length === 0) {
          return [
            {
              quantity: Number(l.quantity) || 0,
              batchNumber: null as string | null,
              expiryDate: autoExpiry,
              unitCost: lineCost,
            },
          ];
        }
        return proposed.map((lot) => {
          const usable = proposedLotUsableOnDraftGr(lot);
          return {
            quantity: Number(lot.quantity ?? l.quantity) || 0,
            batchNumber: usable.batchNumber,
            // When product tracks expiry, prefer document DAY expiry so GR does not ask the user again.
            expiryDate: usable.expiryDate ?? (trackExpiry ? autoExpiry : null),
            unitCost: lineCost,
          };
        });
      });

      const fallbackDocCost = resolveDocumentUnitCostForDraftGr({
        documentUnitPrice: docUnitByProduct.get(poi.productId),
        poUnitCost: poi.unitCost,
      }).unitCost;

      if (lots.length <= 1) {
        const extracted = qtyByProduct.get(poi.productId) ?? lots[0]?.quantity ?? 0;
        const receivedQuantity = seedReceived
          ? Math.min(extracted > 0 ? extracted : 0, ordered > 0 ? ordered : extracted)
          : 0;
        items.push({
          poItemId: poi.id,
          productId: poi.productId,
          productName: poi.productName,
          orderedQuantity: ordered,
          receivedQuantity,
          unitCost: lots[0]?.unitCost ?? fallbackDocCost,
          uomId: poi.uomId ?? null,
          batchNumber: lots[0]?.batchNumber ?? null,
          expiryDate: lots[0]?.expiryDate ?? null,
        });
        continue;
      }

      for (const lot of lots) {
        const receivedQuantity = seedReceived ? lot.quantity : 0;
        items.push({
          poItemId: poi.id,
          productId: poi.productId,
          productName: poi.productName,
          orderedQuantity: ordered,
          receivedQuantity,
          unitCost: lot.unitCost,
          uomId: poi.uomId ?? null,
          batchNumber: lot.batchNumber,
          expiryDate: lot.expiryDate,
        });
      }
    }

    if (!items.length) {
      throw Object.assign(new Error('Linked purchase order has no lines for goods receipt'), {
        statusCode: 409,
      });
    }

    const missingExpiry = items.filter(
      (it) =>
        it.receivedQuantity > 0 &&
        !String(it.expiryDate ?? '').trim() &&
        // Re-resolve trackExpiry for each product (items may split across lots).
        true,
    );
    // Only fail BR-INV-011 for products that actually track expiry.
    const expiryBlockers: string[] = [];
    for (const it of missingExpiry) {
      let tracks = trackExpiryCache.get(it.productId);
      if (tracks == null) {
        const cat = await docIntCatalogueLookup.byId(this.pool, it.productId);
        tracks = Boolean(cat?.trackExpiry);
        trackExpiryCache.set(it.productId, tracks);
      }
      if (tracks) expiryBlockers.push(it.productName || it.productId);
    }
    if (expiryBlockers.length) {
      throw Object.assign(
        new Error(
          `BR-INV-011: Expiry date is required for products that track expiry (${[...new Set(expiryBlockers)].join(', ')}). No usable expiry was found on the document after text and visual scan. Attach a clear label photo so the system can pick it (do not invent a date), then prepare draft GR again.`,
        ),
        { statusCode: 409, code: 'BR-INV-011' },
      );
    }

    const notes = [
      `DocInt staging ${id}`,
      state.extraction?.header?.externalDocumentNumber
        ? `sourceDoc=${state.extraction.header.externalDocumentNumber}`
        : null,
      state.classification ? `class=${state.classification}` : null,
    ]
      .filter(Boolean)
      .join('; ');

    const { gr, items: grItems } = await goodsReceiptService.createGR(this.pool, {
      purchaseOrderId,
      receiptDate: getBusinessDate(),
      notes,
      receivedBy: actor.userId,
      items,
    });

    state = {
      ...state,
      linkedBusiness: {
        ...(state.linkedBusiness ?? {}),
        purchaseOrderId,
        purchaseOrderNumber:
          state.linkedBusiness?.purchaseOrderNumber ?? poBundle.po.poNumber ?? null,
        goodsReceiptId: gr.id,
        goodsReceiptNumber: gr.grNumber ?? null,
        grPreparedAt: new Date().toISOString(),
        grPreparedBy: actor.userId,
      },
      updatedAt: new Date().toISOString(),
    };
    // Stay READY_FOR_ADAPTER — finalizeGR is a separate authorized step.
    await this.persistState(document, state);

    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'CREATE',
        category: 'SYSTEM',
        severity: 'INFO',
        newValues: {
          module: 'document-intelligence',
          action: 'prepare-draft-gr',
          goodsReceiptId: gr.id,
          goodsReceiptNumber: state.linkedBusiness?.goodsReceiptNumber,
          purchaseOrderId,
          itemCount: grItems.length,
          poSubmitted,
        },
      },
      actor.audit,
    );

    return {
      ...(await this.get(id)),
      goodsReceipt: { gr, items: grItems },
      alreadyPrepared: false as const,
      poSubmitted,
    };
  }

  /**
   * OCR a product/carton label photo and attach proposed lots to an existing line.
   * Does not receive stock. Ambiguous multi-label photos require confirmation.
   */
  async attachLabelPhoto(
    id: string,
    sourceLineNumber: number,
    buffer: Buffer,
    mimeType: string,
    originalName: string,
    actor: DocIntelligenceActor,
  ) {
    return withDocumentLock(id, async () => {
      const document = await this.repo.findById(id);
      if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
      let state = readDocIntelligenceState(document);
      if (!state?.extraction) {
        throw Object.assign(new Error('Process the document before attaching a label photo'), {
          statusCode: 409,
        });
      }
      assertDocIntelligenceAction(state, 'attachLabel');
      const ocr = await localOcr.recognize(buffer, mimeType);
      const asOf = getBusinessDate();
      const labelLines = ocr.text
        ? extractLabelBlocks(ocr.text, {
            asOfDate: asOf,
            preferDmy: true,
            meanOcrConfidence: ocr.meanConfidence ?? null,
          })
        : [];
      const idx = state.extraction.lines.findIndex((l) => l.sourceLineNumber === sourceLineNumber);
      if (idx < 0) {
        throw Object.assign(new Error(`Line ${sourceLineNumber} not found`), { statusCode: 404 });
      }
      const existing = state.extraction.lines[idx];
      const lots = labelLines.flatMap((l) => l.proposedLots ?? []);
      const ambiguous = labelLines.length > 1;
      const merged = lots.map((lot) => ({
        ...lot,
        labelAssociationNeedsConfirm: ambiguous || lots.length > 1,
        flags: [
          ...lot.flags,
          ...(ambiguous ? (['ASSOCIATION_AMBIGUOUS'] as const) : []),
        ],
        reviewStatus:
          lot.reviewStatus === 'UNREADABLE' ? ('UNREADABLE' as const) : ('NEEDS_CONFIRMATION' as const),
      }));
      const nextLines = [...state.extraction.lines];
      nextLines[idx] = {
        ...existing,
        proposedLots: merged.length ? merged : existing.proposedLots ?? [],
        raw: {
          ...(existing.raw ?? {}),
          labelPhoto: originalName,
          labelOcrPreview: (ocr.text || '').slice(0, 500),
        },
      };
      const warnings = [
        ...(state.extraction.warnings ?? []),
        ...ocr.warnings,
        ...(merged.length === 0
          ? ['Label photo produced no batch/expiry — nothing was invented; enter values in review.']
          : []),
        ...(ambiguous
          ? ['Several labels in the photo — confirm which batch belongs to this product line.']
          : []),
      ];
      state = {
        ...state,
        extraction: { ...state.extraction, lines: nextLines, warnings },
        updatedAt: new Date().toISOString(),
      };
      state = applyDocIntelligenceStatus(state, 'NEEDS_REVIEW', {
        by: actor.userId,
        note: `label-photo:line-${sourceLineNumber}`,
      });
      await this.persistState(document, state);
      await logAction(
        this.pool,
        {
          entityType: 'SYSTEM',
          entityId: id,
          entityNumber: document.originalName,
          action: 'UPDATE',
          category: 'SYSTEM',
          severity: 'INFO',
          newValues: {
            module: 'document-intelligence',
            action: 'attach-label-photo',
            sourceLineNumber,
            originalName,
            lotCount: merged.length,
          },
        },
        actor.audit,
      );
      return this.get(id);
    });
  }

  private async persistState(doc: Document, state: DocIntelligenceState): Promise<void> {
    const metadata = writeStateIntoMetadata(doc, state);
    doc.metadata = metadata;
    await this.docs.updateDocumentMetadata(doc.id, metadata);
  }
}
