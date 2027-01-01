import crypto from 'crypto';
import fs from 'fs/promises';
import { rasterizePdfPages, readPdfPageTextPositions } from './extraction/pdfPageRaster.js';
import { PDF_TABLE_RENDER_SCALE } from './extraction/ocr/table/pdfPhotoTable.js';
import { isDeepStrictEqual } from 'util';
import { Pool } from 'pg';
import {
  DOC_INTELLIGENCE_ENTITY_TYPE,
  DOC_INTELLIGENCE_METADATA_KEY,
  applyDocIntelligenceStatus,
  canReprocessDocIntelligence,
  canTransitionDocIntelligenceStatus,
  createInitialDocIntelligenceState,
  docIntDocumentInUse,
  docIntReviewBlocker,
  docIntAutomaticProductConflict,
  isDocIntReviewBlockingWarning,
  isReadyForAdapter,
  isTerminalDocIntelligenceStatus,
  normalizeBusinessDocKey,
  resolveDocIntCorrection,
  type DocIntCorrectionTarget,
  type DocIntelligenceClassification,
  type DocIntelligenceCorrection,
  type DocIntelligenceReuseBlock,
  type DocIntelligenceState,
  type DocIntelligenceStatus,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import {
  docIntLotFieldEntered,
  docIntLotFieldKey,
  docIntPhotoData,
  docIntFieldReviews,
  docIntReviewContext,
  docIntVerificationKeysForCorrection,
  type DocIntFieldVerification,
} from '../../../../shared/domain/documentIntelligenceFieldReview.js';
import { docIntAllRequiredFieldsVerified } from '../../../../shared/domain/documentIntelligenceSsot.js';
import { businessDuplicateNote } from '../../../../shared/domain/documentIntelligenceBusinessDuplicate.js';
import {
  normalizeProposedLots,
  normalizeStateProposedLots,
  pickDocumentExpiryWhenProductTracksExpiry,
  proposedLotQuantityAllocation,
  proposedLotUsableOnDraftGr,
  uniqueSourceLineNumbers,
} from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import {
  resolveDocumentUnitCostForDraftGr,
  shouldSeedReceivedQuantityFromDocument,
} from '../../../../shared/domain/documentIntelligenceCommercialSsot.js';
import { assertDocIntelligenceAction } from '../../../../shared/domain/documentIntelligenceWorkflowSsot.js';
import {
  classifyDocIntDuplicate,
  docIntActiveArchive,
  docIntGovernanceGates,
  docIntDocumentNumberKey,
  docIntDuplicateLabel,
  docIntInvoiceIdentity,
  docIntLifecycleStage,
  docIntPurgeBlockers,
  docIntRetentionStatus,
  resolveDocIntRetentionPolicy,
  type DocIntDuplicateMatch,
  type DocIntLifecycleEvent,
  type DocIntLifecycleFilter,
  type DocIntLifecycleState,
  type DocIntPurgeRecord,
} from '../../../../shared/domain/documentIntelligenceLifecycleSsot.js';
import { extractLabelBlocks } from '../../../../shared/domain/documentIntelligenceLotExtract.js';
import {
  docIntCorrectLotField,
  docIntCorrectLots,
  docIntLotCurrentValue,
  docIntParseOperatorDate,
  docIntRestoreLotCorrections,
  type DocIntLotFieldCorrection,
  type DocIntSentLot,
} from '../../../../shared/domain/documentIntelligenceLotCorrection.js';
import { localOcr } from './extraction/ocr/localOcr.js';
import { BUSINESS_TIMEZONE, getBusinessDate } from '../../utils/dateRange.js';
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
import { pdfEmbeddedTextProvider } from './extraction/pdfEmbeddedTextProvider.js';
import { isAppInvoiceLines } from './extraction/appInvoicePdfParser.js';
import { resolveAppInvoiceUom } from './appInvoiceUom.js';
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
import {
  docIntCanRepairStored,
  docIntClearUnsupportedMoney,
  docIntStoredRepairPlan,
} from './documentIntelligenceStoredRepair.js';
import {
  docIntCodeIsBatchNumber,
  productDescriptionConflicts,
  productSuggestionScore,
  rankProductSuggestions,
} from '../../../../shared/domain/documentIntelligenceProductSuggestions.js';
import { supplierProductMappingRepository } from './supplierProductMappingRepository.js';
import { isAutoResolvedLineMatch } from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import {
  isFinancialSummaryProductCandidate,
  sanitizeDocIntelligenceProductRegion,
  sanitizeExtractionProductLines,
} from '../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { withDocumentLock } from './documentIntelligenceLocks.js';
import { ExtractionCancelledError, withExtractionContext } from './extraction/extractionContext.js';
import { imageOcrProvider } from './extraction/imageOcrProvider.js';

/** Page OCR is CPU-bound: every PDF lot scan in this process runs one at a time. */
const PAGE_OCR_LOCK_KEY = 'docint:page-ocr';
const lotHealsInFlight = new Map<string, Promise<void>>();
const lotHealFailedAt = new Map<string, number>();
/** Extraction calls running or waiting for the document lock, per document. */
const extractionsInFlight = new Map<string, number>();
const queueRecoveryChecks = new Set<string>();
const LIGHTWEIGHT_EXTRACTION_MIMES = new Set([
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/json',
  'application/xml',
]);
const LOT_HEAL_RETRY_MS = 10 * 60 * 1000;
/** PROCESSING this long with no extraction in this process means a restart killed it. */
const ORPHANED_EXTRACTION_MS = 60 * 1000;

/** No lot scan for closed uploads, nor while an extraction is pending (it replaces the lines). */
function lotScanSkippedFor(status: DocIntelligenceStatus): boolean {
  return (
    isTerminalDocIntelligenceStatus(status) || status === 'UPLOADED' || status === 'QUEUED' || status === 'PROCESSING'
  );
}

function businessDuplicateInput(state: DocIntelligenceState): Parameters<typeof businessDuplicateNote>[0] {
  const header = state.extraction?.header;
  return {
    externalDocumentNumber: header?.externalDocumentNumber,
    supplierId: state.matching?.supplier?.supplierId,
    supplierName: header?.supplierName,
    currency: header?.currency,
    isRevision: Boolean(state.revisionOfDocumentId),
  };
}

/** Invoice-level (not exact-file) duplicate matches, as review hints. */
function businessHintsFromMatches(
  matches: DocIntDuplicateMatch[],
  input: Parameters<typeof businessDuplicateNote>[0],
): DocIntelligenceState['businessDuplicateHints'] {
  return matches
    .filter((m) => m.kind !== 'EXACT_FILE')
    .map((m) => ({
      kind: 'BUSINESS_DOCUMENT' as const,
      otherDocumentId: m.otherDocumentId,
      note: `${docIntDuplicateLabel(m)}: ${businessDuplicateNote(input, m.otherFilename ?? m.otherDocumentId)}`,
    }));
}

/** Compare as stored (JSONB drops undefined keys). */
function jsonRoundTrip(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

type ExtractedLines = NonNullable<DocIntelligenceState['extraction']>['lines'];

/** Same row key as the scan's own OCR-row pairing (normalized, first 40 chars). */
const descKey = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 40);

/**
 * A lot scan contributes batch/expiry only. Rows, numbering, quantities and prices stay as
 * extracted (matching, PO and GR are keyed by them); scanned rows that match no existing row
 * by number + description (or a unique description) are counted, never added.
 */
function lotsOnlyFromScan(
  existing: ExtractedLines,
  scanned: ExtractedLines,
): { lines: ExtractedLines; extraRows: number } {
  const used = new Set<number>();
  const lines = existing.map((line) => {
    const key = descKey(line.description);
    let idx = scanned.findIndex(
      (s, i) => !used.has(i) && s.sourceLineNumber === line.sourceLineNumber && descKey(s.description) === key,
    );
    if (idx < 0 && key) {
      const byDesc = scanned.flatMap((s, i) => (!used.has(i) && descKey(s.description) === key ? [i] : []));
      if (byDesc.length === 1) idx = byDesc[0]!;
    }
    if (idx < 0) return line;
    used.add(idx);
    return { ...line, proposedLots: scanned[idx]!.proposedLots ?? line.proposedLots };
  });
  return { lines, extraRows: scanned.length - used.size };
}

/**
 * Apply a lot heal computed from `base` onto the lines stored now. A line edited since `base`
 * keeps the edit; unchanged lines take the healed version. Null when rows were added, removed,
 * or renumbered meanwhile (the heal no longer lines up and is dropped).
 */
function mergeHealedLines(base: unknown, fresh: ExtractedLines, healed: ExtractedLines): ExtractedLines | null {
  if (isDeepStrictEqual(jsonRoundTrip(fresh), base)) return healed;
  if (!Array.isArray(base) || base.length !== fresh.length || healed.length !== fresh.length) return null;
  const out: ExtractedLines = [];
  for (let i = 0; i < fresh.length; i++) {
    const f = fresh[i]!;
    if (f.sourceLineNumber !== healed[i]!.sourceLineNumber) return null;
    out.push(isDeepStrictEqual(jsonRoundTrip(f), base[i]) ? healed[i]! : f);
  }
  return out;
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** Open documents whose batch and expiry can still be edited. */
function canRestoreLotCorrections(state: DocIntelligenceState): boolean {
  return (
    ['EXTRACTED', 'NEEDS_REVIEW', 'READY_FOR_ADAPTER', 'REVIEWED'].includes(state.status) &&
    !state.linkedBusiness?.goodsReceiptId &&
    !state.lifecycle?.purge &&
    !state.lifecycle?.legalHold &&
    !docIntActiveArchive(state) &&
    Boolean(state.extraction)
  );
}

function operatorEditedLots(state: DocIntelligenceState, index: number): boolean {
  const line = state.extraction?.lines?.[index];
  if (!line) return false;
  if (line.operatorLotsEdited) return true;
  return (state.corrections ?? []).some((c, ci) => {
    if (ci < (line.lotCorrectionOffset ?? 0) || c.reason === 'lot-auto') return false;
    return (
      c.path === `lineNo.${line.sourceLineNumber}.proposedLots` ||
      c.path === `lines.${index}.proposedLots`
    );
  });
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

export type DocIntelligenceActor = {
  userId: string;
  audit: AuditContext;
};

export type DocIntPurgeOutcome = {
  documentId: string;
  filename: string | null;
  outcome: 'ELIGIBLE' | 'PURGED' | 'BLOCKED' | 'SKIPPED' | 'FAILED';
  blockers: string[];
  fileWouldBeRemoved?: boolean;
  fileRemoved?: boolean;
  fileSharedWith?: string[];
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
      // Save the deterministic job id before publishing: the worker may finish immediately,
      // and a later write of this initial state would overwrite its result or a cancellation.
      const jobId = `docint-extract-${document.id}`;
      state = {
        ...applyDocIntelligenceStatus(state, 'QUEUED', { by: actor.userId, note: 'enqueued' }),
        jobId,
      };
      await this.persistState(document, state);
      await jobQueue.addJob(
        'document_intelligence',
        'extract',
        {
          documentId: document.id,
          userId: actor.userId,
          tenantPoolConfig: options?.tenantPoolConfig,
        },
        { jobId, removeOnComplete: true },
      );
      // Images: kick extraction immediately so OCR is not stranded if the worker lags.
      // Files that need no OCR also start immediately instead of waiting behind queued scans.
      const reusableUpload =
        Boolean(physicalDuplicateOf) &&
        Boolean(await this.reusableDuplicateExtraction(document, state, false));
      if (
        detected.kind === 'jpeg' ||
        detected.kind === 'png' ||
        detected.kind === 'tiff' ||
        LIGHTWEIGHT_EXTRACTION_MIMES.has(detected.mimeType) ||
        reusableUpload
      ) {
        void this.processExtraction(document.id, actor, { firstRunOnly: true }).catch((kickErr) => {
          logger.warn('DocInt immediate extraction kick failed (worker may still process)', {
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
      await this.processExtraction(document.id, actor, { firstRunOnly: true });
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

  /**
   * `firstRunOnly`: the upload's queued job and its inline image kick both call this; whichever
   * runs second finds the extraction done and does nothing (no second OCR, no re-match).
   */
  async processExtraction(
    documentId: string,
    actor?: DocIntelligenceActor,
    opts?: { firstRunOnly?: boolean },
  ): Promise<Document> {
    extractionsInFlight.set(documentId, (extractionsInFlight.get(documentId) ?? 0) + 1);
    try {
      // OCR is CPU-bound. Uploads, retries and recovered jobs share one queue so documents
      // do not compete with each other or slow the API.
      return await withDocumentLock(documentId, async () => {
        const current = await this.repo.findById(documentId);
        const currentState = current ? readDocIntelligenceState(current) : null;
        const status = currentState?.status;
        // A duplicate queue delivery for a finished document must not wait behind other OCR.
        if (opts?.firstRunOnly) {
          if (current && status && status !== 'QUEUED' && status !== 'UPLOADED' && status !== 'PROCESSING') {
            return current;
          }
        }
        // Spreadsheets and reusable copies need no OCR; they should not wait behind a scanned invoice.
        if (current && currentState) {
          const lightweight = LIGHTWEIGHT_EXTRACTION_MIMES.has(currentState.detectedMimeType);
          const reusable =
            !lightweight &&
            opts?.firstRunOnly &&
            !currentState.extraction &&
            Boolean(currentState.physicalDuplicateOfDocumentId) &&
            Boolean(await this.reusableDuplicateExtraction(current, currentState, false));
          if (lightweight || reusable) {
            return withDocumentLock('docint:lightweight-extractions', () =>
              this.processExtractionLocked(documentId, actor, opts),
            );
          }
        }
        return withDocumentLock('docint:extractions', () => this.processExtractionLocked(documentId, actor, opts));
      });
    } finally {
      const left = (extractionsInFlight.get(documentId) ?? 1) - 1;
      if (left > 0) extractionsInFlight.set(documentId, left);
      else extractionsInFlight.delete(documentId);
    }
  }

  private async processExtractionLocked(
    documentId: string,
    actor?: DocIntelligenceActor,
    opts?: { firstRunOnly?: boolean },
  ): Promise<Document> {
    const doc = await this.repo.findById(documentId);
    if (!doc) {
      throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    }
    let state = readDocIntelligenceState(doc);
    if (!state) {
      throw Object.assign(new Error('Document is not a DocInt staging record'), { statusCode: 400 });
    }
    if (
      opts?.firstRunOnly &&
      state.status !== 'QUEUED' &&
      state.status !== 'UPLOADED' &&
      state.status !== 'PROCESSING'
    ) {
      logger.info('DocInt extraction already done — skipped', { documentId, status: state.status });
      return doc;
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
    if (!(await this.persistExtraction(doc, state))) return this.extractionDropped(documentId);

    try {
      const { filePath } = await this.docs.getDocumentFile(documentId);
      // Double-check jail (getDocumentFile already does).
      resolveSafeDocumentPath(this.docs.getUploadDir(), doc.path);
      const buffer = await fs.readFile(filePath);
      const detected = detectFileSignature(buffer, doc.originalName);

      const reusedExtraction =
        opts?.firstRunOnly && !state.extraction
          ? await this.reusableDuplicateExtraction(doc, state)
          : null;
      const rawExtraction =
        reusedExtraction ??
        (await withExtractionContext(
          async () => {
            const current = await this.repo.findById(documentId);
            return !current || readDocIntelligenceState(current)?.status === 'CANCELLED';
          },
          () =>
            runExtraction({
              buffer,
              detectedMimeType: detected.mimeType,
              originalFilename: doc.originalName,
              kind: detected.kind,
            }),
        ));
      // SSOT: financial summary / chrome never enter matching or inventory adapters.
      // Line numbers are made unique first — removal and matching are keyed by them.
      const { extraction } = sanitizeExtractionProductLines({
        ...rawExtraction,
        lines: uniqueSourceLineNumbers(rawExtraction.lines ?? []).lines,
      });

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

      // Fingerprint from the paper only (never the matched supplier id) so it is stable per invoice.
      const businessFingerprint = normalizeBusinessDocKey({
        externalDocumentNumber: extraction.header.externalDocumentNumber,
        supplierId: null,
        supplierName: extraction.header.supplierName,
        currency: extraction.header.currency,
      });
      // Business duplicate hints come from the same classifier as the reuse block (one rule).
      const { matches: duplicateMatches } = await this.evaluateDuplicates(doc, {
        ...state,
        extraction,
        matching,
      });
      const businessHints = businessHintsFromMatches(duplicateMatches, {
        externalDocumentNumber: extraction.header.externalDocumentNumber,
        supplierId: matching.supplier?.supplierId,
        supplierName: extraction.header.supplierName,
        currency: extraction.header.currency,
        isRevision: Boolean(state.revisionOfDocumentId),
      });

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
      if (!(await this.persistExtraction(doc, state))) return this.extractionDropped(documentId);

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
      if (err instanceof ExtractionCancelledError) return this.extractionDropped(documentId);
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
      if (!(await this.persistExtraction(doc, state))) return this.extractionDropped(documentId);
      throw err;
    }

    const latest = await this.repo.findById(documentId);
    if (!latest) throw new Error('Document missing after extraction');
    return latest;
  }

  /**
   * An identical file already read by the current extractor. Only the original machine extraction
   * is reused; corrections, matching and business links of the earlier upload stay with that upload.
   * Manual retries always read the file again.
   */
  private async reusableDuplicateExtraction(
    doc: Document,
    state: DocIntelligenceState,
    log = true,
  ): Promise<DocIntelligenceState['extraction'] | null> {
    if (!state.contentHash) return null;
    const ocrOff = ['0', 'false', 'no', 'off'].includes(String(process.env.DOCINT_OCR_ENABLED || '').toLowerCase());
    if (ocrOff) return null;
    try {
      const candidates = await this.repo.findByContentHash(state.contentHash, doc.id);
      for (const candidate of candidates) {
        const other = readDocIntelligenceState(candidate);
        if (!other || other.contentHash !== state.contentHash || other.lifecycle?.purge) continue;
        // File names participate in document classification.
        if (candidate.originalName !== doc.originalName) continue;
        if (['UPLOADED', 'QUEUED', 'PROCESSING', 'FAILED'].includes(other.status)) continue;
        const original = other.originalExtraction;
        if (!original?.lines?.length) continue;
        const provider =
          original.providerId === pdfEmbeddedTextProvider.id
            ? pdfEmbeddedTextProvider
            : original.providerId === imageOcrProvider.id
              ? imageOcrProvider
              : null;
        if (!provider || original.providerVersion !== provider.version) continue;
        if (extractionNeedsLotHeal(original)) continue;
        if (original.lotEnrichment?.status === 'UNAVAILABLE') continue;
        if (log) {
          logger.info('DocInt reused extraction of an identical file', {
            documentId: doc.id,
            sourceDocumentId: candidate.id,
          });
        }
        return { ...structuredClone(original), extractedAt: new Date().toISOString() };
      }
    } catch (err) {
      logger.warn('DocInt could not reuse an earlier extraction; reading the file', {
        documentId: doc.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return null;
  }

  async list(filters: {
    status?: DocIntelligenceStatus;
    classification?: DocIntelligenceClassification;
    lifecycle?: DocIntLifecycleFilter;
    search?: string;
    page: number;
    limit: number;
  }) {
    const offset = (filters.page - 1) * filters.limit;
    const result = await this.repo.list({ ...filters, offset, limit: filters.limit });
    const items: Array<{ document: Document; state: DocIntelligenceState | null }> = new Array(result.documents.length);
    let nextIndex = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, result.documents.length) }, async () => {
        while (nextIndex < result.documents.length) {
          const index = nextIndex++;
          const d = result.documents[index]!;
          const stored = readDocIntelligenceState(d);
          if (stored && !docIntActiveArchive(stored) && !stored.lifecycle?.purge) {
            if (stored.status === 'PROCESSING') this.resumeOrphanedExtraction(d.id, stored);
            else if (stored.status === 'QUEUED' || stored.status === 'UPLOADED') this.resumeStrandedQueue(d.id, stored);
          }
          items[index] = { document: d, state: stored ? await this.ensureUsageCurrent(d, stored) : stored };
        }
      }),
    );
    return {
      items,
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
    const evidenceOnly = Boolean(state && (docIntActiveArchive(state) || state.lifecycle?.purge));
    if (state?.status === 'PROCESSING' && !evidenceOnly) this.resumeOrphanedExtraction(document.id, state);
    if ((state?.status === 'QUEUED' || state?.status === 'UPLOADED') && !evidenceOnly) {
      this.resumeStrandedQueue(document.id, state);
    }
    let lotScanPending = false;
    // Live link before the product region: a cancelled PO unfreezes the extraction in this read.
    if (state && !evidenceOnly) state = await this.ensureLinkCurrent(document, state);
    if (state && !evidenceOnly) state = await this.repairAppInvoiceExtraction(document, state);
    if (state && !evidenceOnly) state = await this.repairStoredReviewData(document, state);
    if (state && !evidenceOnly && canRestoreLotCorrections(state)) {
      const restored = docIntRestoreLotCorrections(state);
      if (restored !== state) {
        state = await this.persistHeal(document, (fresh) => {
          if (!canRestoreLotCorrections(fresh)) return null;
          const repaired = docIntRestoreLotCorrections(fresh);
          if (repaired === fresh) return null;
          let next: DocIntelligenceState = { ...repaired, updatedAt: new Date().toISOString() };
          if (next.status === 'READY_FOR_ADAPTER' && !isReadyForAdapter(next)) {
            next = applyDocIntelligenceStatus(next, 'NEEDS_REVIEW', {
              by: null,
              note: 'stored-lot-corrections-restored',
            });
          }
          return next;
        });
      }
    }
    if (state?.extraction?.lines?.length && !evidenceOnly) {
      // Product-region SSOT first — drop stale Subtotal/Balance Due false products.
      state = await this.ensureProductRegionCurrent(document, state);
      // Reads never run page OCR (minutes of CPU): the PDF lot scan runs in the background.
      state = (await this.ensureLotFieldsCurrent(document, state, { pageOcr: false })).state;
    }
    if (state) {
      state = await this.ensureUsageCurrent(document, state);
    }
    // A copy blocked from reuse can only be cancelled: scanning its lots is wasted OCR.
    if (
      state?.extraction?.lines?.length &&
      !evidenceOnly &&
      !state.reuseBlock &&
      extractionNeedsLotHeal(state.extraction) &&
      !lotScanSkippedFor(state.status)
    ) {
      lotScanPending = this.scheduleLotHeal(document.id);
    }
    if (state?.matching?.lines?.length) {
      state = await this.enrichMatchingTrackExpiry(state);
      if (state.extraction && !evidenceOnly) {
        state = await this.enrichProductSuggestions(state);
      }
    }
    // Historical documents keep their stored evidence; show the operator decisions recorded in history.
    if (
      state &&
      !evidenceOnly &&
      !canRestoreLotCorrections(state) &&
      !['UPLOADED', 'QUEUED', 'PROCESSING'].includes(state.status)
    ) {
      state = docIntRestoreLotCorrections(state);
    }
    const governance = state ? await this.governanceView(document, state) : null;
    return { document, state, governance, lotScanPending };
  }

  /**
   * The worker and every retry run in this process, so PROCESSING with nothing in flight here
   * means a restart or crash killed the extraction. Without this the screen polls forever.
   */
  private resumeOrphanedExtraction(documentId: string, state: DocIntelligenceState): boolean {
    if (extractionsInFlight.has(documentId)) return false;
    const started = [...state.statusHistory].reverse().find((h) => h.to === 'PROCESSING')?.at ?? state.updatedAt;
    if (started && Date.now() - Date.parse(started) < ORPHANED_EXTRACTION_MS) return false;
    logger.warn('DocInt extraction was interrupted (no run in this process) — resuming', { documentId, started });
    void this.processExtraction(documentId, undefined, { firstRunOnly: true }).catch((err) => {
      logger.error('DocInt resumed extraction failed', {
        documentId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return true;
  }

  /** Recover an upload whose queue job disappeared or failed before extraction started. */
  private resumeStrandedQueue(documentId: string, state: DocIntelligenceState): void {
    if (extractionsInFlight.has(documentId) || queueRecoveryChecks.has(documentId)) return;
    const updated = Date.parse(state.updatedAt);
    if (!Number.isFinite(updated) || Date.now() - updated < ORPHANED_EXTRACTION_MS) return;
    queueRecoveryChecks.add(documentId);
    void (async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        let status: string | null = null;
        try {
          const job = await Promise.race([
            jobQueue.getJobStatus('document_intelligence', state.jobId || `docint-extract-${documentId}`),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('Queue status timed out')), 3000);
            }),
          ]);
          status = job?.state ?? null;
        } catch {
          // Redis unavailable: recover locally only after a longer wait.
          if (Date.now() - updated < 5 * 60 * 1000) return;
        }
        if (status && !['failed', 'completed', 'unknown'].includes(status)) return;
        if (extractionsInFlight.has(documentId)) return;
        logger.warn('DocInt queued document has no active queue job — resuming', { documentId, status });
        await this.processExtraction(documentId, undefined, { firstRunOnly: true });
      } catch (err) {
        logger.error('DocInt queued extraction recovery failed', {
          documentId,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (timer) clearTimeout(timer);
        queueRecoveryChecks.delete(documentId);
      }
    })();
  }

  /**
   * Start the background PDF lot scan for a document unless one is running or recently failed.
   * Returns true while a scan is (now) in flight.
   */
  private scheduleLotHeal(documentId: string): boolean {
    if (lotHealsInFlight.has(documentId)) return true;
    const failedAt = lotHealFailedAt.get(documentId);
    if (failedAt !== undefined && Date.now() - failedAt < LOT_HEAL_RETRY_MS) return false;
    const run = this.runLotHeal(documentId)
      .then(() => {
        lotHealFailedAt.delete(documentId);
      })
      .catch((err) => {
        lotHealFailedAt.set(documentId, Date.now());
        logger.warn('DocInt background lot scan failed — retried on a later open', {
          documentId,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => lotHealsInFlight.delete(documentId));
    lotHealsInFlight.set(documentId, run);
    return true;
  }

  /**
   * Background PDF lot scan. Runs without the document lock (it can take minutes) and saves only
   * through persistHeal, so edits made meanwhile are never overwritten.
   */
  async runLotHeal(documentId: string): Promise<void> {
    const document = await this.repo.findById(documentId);
    const state = document ? readDocIntelligenceState(document) : null;
    if (!document || !state?.extraction?.lines?.length) return;
    if (docIntActiveArchive(state) || state.lifecycle?.purge || lotScanSkippedFor(state.status)) return;
    if (state.reuseBlock || !extractionNeedsLotHeal(state.extraction)) return;
    const { scanFailed } = await this.ensureLotFieldsCurrent(document, state, { pageOcr: true });
    if (scanFailed) throw new Error('PDF lot scan failed');
  }

  // -------------------------------------------------------------------------
  // Lifecycle governance: archive / restore / legal hold / retention / override
  // -------------------------------------------------------------------------

  private async loadForGovernance(id: string) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    const state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    return { document, state };
  }

  private lifecycleEvent(
    state: DocIntelligenceState,
    next: DocIntelligenceState,
    action: DocIntLifecycleEvent['action'],
    by: string,
    reason: string | null,
    at: string,
    detail?: Record<string, unknown>,
  ): DocIntLifecycleEvent {
    return {
      at,
      by,
      action,
      reason,
      fromStage: docIntLifecycleStage(state),
      toStage: docIntLifecycleStage(next),
      ...(detail ? { detail } : {}),
    };
  }

  /** Apply a lifecycle change + event, written only while no purge is claimed. */
  private async commitGovernance(
    document: Document,
    state: DocIntelligenceState,
    lifecycle: DocIntLifecycleState,
    action: DocIntLifecycleEvent['action'],
    actor: DocIntelligenceActor,
    reason: string | null,
    at: string,
    extra: Partial<DocIntelligenceState> = {},
    detail?: Record<string, unknown>,
  ): Promise<DocIntelligenceState> {
    const draft: DocIntelligenceState = { ...state, ...extra, lifecycle, updatedAt: at };
    const event = this.lifecycleEvent(state, draft, action, actor.userId, reason, at, detail);
    const next: DocIntelligenceState = {
      ...draft,
      lifecycle: { ...lifecycle, events: [...(lifecycle.events ?? []), event] },
    };
    const metadata = writeStateIntoMetadata(document, normalizeStateProposedLots(next).state);
    if (!(await this.repo.updateMetadataUnlessPurging(document.id, metadata))) {
      throw Object.assign(new Error('A retention purge has claimed or destroyed this document — no change made.'), {
        statusCode: 409,
      });
    }
    document.metadata = metadata;
    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: document.id,
        entityNumber: document.originalName,
        action: action === 'ARCHIVE' ? 'ARCHIVE' : action === 'RESTORE' ? 'RESTORE' : action === 'CANCEL' ? 'CANCEL' : 'UPDATE',
        category: 'SYSTEM',
        severity: 'INFO',
        oldValues: { stage: event.fromStage, status: state.status },
        newValues: {
          module: 'document-intelligence',
          lifecycleAction: action,
          stage: event.toStage,
          status: next.status,
          reason,
          ...(detail ?? {}),
        },
      },
      actor.audit,
    );
    return next;
  }

  async archive(id: string, actor: DocIntelligenceActor, reason: string) {
    return withDocumentLock(id, async () => {
      const { document, state } = await this.loadForGovernance(id);
      const dependencies = await this.repo.findBusinessDependencies(id, state.linkedBusiness ?? {});
      const gate = docIntGovernanceGates(state, dependencies).archive;
      if (!gate.allowed) throw Object.assign(new Error(gate.reason), { statusCode: 409 });
      const at = new Date().toISOString();
      const lc = state.lifecycle ?? {};
      await this.commitGovernance(
        document,
        state,
        { ...lc, archive: { archivedAt: at, archivedBy: actor.userId, reason, previousStatus: state.status } },
        'ARCHIVE',
        actor,
        reason,
        at,
      );
      return this.get(id);
    });
  }

  /** Restore returns the recorded previous status (Cancelled / Failed) — never Active. */
  async restore(id: string, actor: DocIntelligenceActor, reason: string) {
    return withDocumentLock(id, async () => {
      const { document, state } = await this.loadForGovernance(id);
      const gate = docIntGovernanceGates(state).restore;
      if (!gate.allowed) throw Object.assign(new Error(gate.reason), { statusCode: 409 });
      const lc = state.lifecycle ?? {};
      const archive = docIntActiveArchive(state)!;
      if (archive.previousStatus !== state.status) {
        throw Object.assign(
          new Error(`Archive record says ${archive.previousStatus} but the document is ${state.status} — not restored.`),
          { statusCode: 409 },
        );
      }
      const at = new Date().toISOString();
      await this.commitGovernance(
        document,
        state,
        {
          ...lc,
          archive: null,
          archiveHistory: [
            ...(lc.archiveHistory ?? []),
            { ...archive, restoredAt: at, restoredBy: actor.userId, restoreReason: reason },
          ],
        },
        'RESTORE',
        actor,
        reason,
        at,
        {},
        { restoredTo: state.status },
      );
      return this.get(id);
    });
  }

  async placeLegalHold(id: string, actor: DocIntelligenceActor, reason: string) {
    return withDocumentLock(id, async () => {
      const { document, state } = await this.loadForGovernance(id);
      const gate = docIntGovernanceGates(state).placeHold;
      if (!gate.allowed) throw Object.assign(new Error(gate.reason), { statusCode: 409 });
      const at = new Date().toISOString();
      const lc = state.lifecycle ?? {};
      await this.commitGovernance(
        document,
        state,
        { ...lc, legalHold: { placedAt: at, placedBy: actor.userId, reason } },
        'LEGAL_HOLD_PLACED',
        actor,
        reason,
        at,
      );
      return this.get(id);
    });
  }

  async releaseLegalHold(id: string, actor: DocIntelligenceActor, reason: string) {
    return withDocumentLock(id, async () => {
      const { document, state } = await this.loadForGovernance(id);
      const gate = docIntGovernanceGates(state).releaseHold;
      if (!gate.allowed) throw Object.assign(new Error(gate.reason), { statusCode: 409 });
      const at = new Date().toISOString();
      const lc = state.lifecycle ?? {};
      await this.commitGovernance(
        document,
        state,
        {
          ...lc,
          legalHold: null,
          legalHoldHistory: [
            ...(lc.legalHoldHistory ?? []),
            { ...lc.legalHold!, releasedAt: at, releasedBy: actor.userId, releaseReason: reason },
          ],
        },
        'LEGAL_HOLD_RELEASED',
        actor,
        reason,
        at,
      );
      return this.get(id);
    });
  }

  /** Extensions only lengthen retention; a date at or before the current expiry is refused. */
  async extendRetention(id: string, actor: DocIntelligenceActor, until: string, reason: string) {
    return withDocumentLock(id, async () => {
      const { document, state } = await this.loadForGovernance(id);
      const gate = docIntGovernanceGates(state).extendRetention;
      if (!gate.allowed) throw Object.assign(new Error(gate.reason), { statusCode: 409 });
      const { retention } = await this.governanceView(document, state);
      if (retention.expiresOn && until <= retention.expiresOn) {
        throw Object.assign(
          new Error(`Retention already runs until ${retention.expiresOn}; an extension must be later.`),
          { statusCode: 409 },
        );
      }
      const at = new Date().toISOString();
      const lc = state.lifecycle ?? {};
      await this.commitGovernance(
        document,
        state,
        { ...lc, retentionExtensions: [...(lc.retentionExtensions ?? []), { until, at, by: actor.userId, reason }] },
        'RETENTION_EXTENDED',
        actor,
        reason,
        at,
        {},
        { until, previousExpiry: retention.expiresOn },
      );
      return this.get(id);
    });
  }

  /**
   * Administrator confirms this upload is a different invoice from a PROBABLE duplicate in use.
   * Exact-file and confirmed-invoice duplicates can never be overridden.
   */
  async overrideProbableDuplicate(id: string, actor: DocIntelligenceActor, otherDocumentId: string, reason: string) {
    return withDocumentLock(id, async () => {
      const loaded = await this.loadForGovernance(id);
      const state = await this.ensureUsageCurrent(loaded.document, loaded.state);
      const block = state.reuseBlock;
      if (!block || block.otherDocumentId !== otherDocumentId) {
        throw Object.assign(new Error('That upload is not currently blocking this one.'), { statusCode: 409 });
      }
      if (block.match !== 'PROBABLE_INVOICE') {
        throw Object.assign(
          new Error('Exact-file and confirmed same-invoice duplicates cannot be overridden.'),
          { statusCode: 409 },
        );
      }
      const at = new Date().toISOString();
      const next = await this.commitGovernance(
        loaded.document,
        state,
        state.lifecycle ?? {},
        'DUPLICATE_OVERRIDE',
        actor,
        reason,
        at,
        { duplicateOverride: { otherDocumentId, at, by: actor.userId, reason } },
        { otherDocumentId, differences: block.differences ?? [] },
      );
      await this.ensureUsageCurrent(loaded.document, next);
      return this.get(id);
    });
  }

  // -------------------------------------------------------------------------
  // Retention purge (Bull job; dry-run by default)
  // -------------------------------------------------------------------------

  async retentionPolicyView() {
    return this.retentionPolicy();
  }

  /** Real (destructive) purge runs only in the Bull worker; refuses when the queue is unreachable. */
  async enqueueRetentionPurge(actor: DocIntelligenceActor, limit: number, tenantPoolConfig?: TenantPoolConfig) {
    const tenantKey = tenantPoolConfig?.tenantId ?? 'default';
    try {
      const job = await jobQueue.addJob(
        'document_intelligence',
        'retention-purge',
        { kind: 'retention-purge', userId: actor.userId, limit, tenantPoolConfig },
        { jobId: `docint-purge-${tenantKey}-${Date.now()}`, timeout: 600000, removeOnComplete: 50 },
      );
      return { jobId: String(job.id) };
    } catch (err) {
      throw Object.assign(
        new Error(
          `Background queue unavailable — purge not started (${err instanceof Error ? err.message : String(err)}).`,
        ),
        { statusCode: 503 },
      );
    }
  }

  async retentionPurgeJob(jobId: string, tenantPoolConfig?: TenantPoolConfig) {
    const status = await jobQueue.getJobStatus('document_intelligence', jobId);
    const payload = (status?.data as { payload?: { kind?: string; tenantPoolConfig?: TenantPoolConfig } } | undefined)
      ?.payload;
    if (
      !status ||
      payload?.kind !== 'retention-purge' ||
      (payload.tenantPoolConfig?.tenantId ?? null) !== (tenantPoolConfig?.tenantId ?? null)
    ) {
      throw Object.assign(new Error('Purge job not found'), { statusCode: 404 });
    }
    return {
      jobId,
      state: status.state,
      attemptsMade: status.attemptsMade,
      failedReason: status.failedReason ?? null,
      finishedOn: status.finishedOn ?? null,
      report: status.returnvalue ?? null,
    };
  }

  async runRetentionPurge(opts: { dryRun: boolean; limit: number; by: string; audit?: AuditContext | null }) {
    const candidates = await this.repo.findArchivedNotPurged(opts.limit);
    const items: DocIntPurgeOutcome[] = [];
    for (const doc of candidates) {
      try {
        items.push(await withDocumentLock(doc.id, () => this.purgeOneLocked(doc.id, opts)));
      } catch (err) {
        logger.error('DocInt retention purge failed for document', {
          documentId: doc.id,
          error: err instanceof Error ? err.message : String(err),
        });
        items.push({
          documentId: doc.id,
          filename: doc.originalName,
          outcome: 'FAILED',
          blockers: [err instanceof Error ? err.message : String(err)],
        });
      }
    }
    const count = (o: DocIntPurgeOutcome['outcome']) => items.filter((i) => i.outcome === o).length;
    return {
      dryRun: opts.dryRun,
      examined: items.length,
      eligible: count('ELIGIBLE'),
      purged: count('PURGED'),
      blocked: count('BLOCKED'),
      skipped: count('SKIPPED'),
      failed: count('FAILED'),
      items,
    };
  }

  private async purgeOneLocked(
    id: string,
    opts: { dryRun: boolean; by: string; audit?: AuditContext | null },
  ): Promise<DocIntPurgeOutcome> {
    const document = await this.repo.findById(id);
    const state = document ? readDocIntelligenceState(document) : null;
    if (!document || !state) {
      return { documentId: id, filename: null, outcome: 'SKIPPED', blockers: ['Not a document of this tenant.'] };
    }
    const base = { documentId: id, filename: document.originalName };
    if (state.lifecycle?.purge?.status === 'COMPLETED') return { ...base, outcome: 'SKIPPED', blockers: ['Already purged.'] };

    const view = await this.governanceView(document, state);
    const blockers = docIntPurgeBlockers(state, { retention: view.retention, dependencies: view.dependencies });
    let filePath: string | null = null;
    try {
      filePath = resolveSafeDocumentPath(this.docs.getUploadDir(), document.path);
    } catch {
      blockers.push('Stored file path failed the storage jail check — not deleted.');
    }
    const sharedWith = await this.repo.findOtherFileReferences(document.path, id);
    if (blockers.length) return { ...base, outcome: 'BLOCKED', blockers };
    if (opts.dryRun) {
      return { ...base, outcome: 'ELIGIBLE', blockers: [], fileWouldBeRemoved: sharedWith.length === 0, fileSharedWith: sharedWith };
    }

    const claimId =
      state.lifecycle?.purge?.status === 'IN_PROGRESS' ? state.lifecycle.purge.claimId : crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const evidence: DocIntPurgeRecord['evidence'] = {
      contentHash: state.contentHash,
      originalFilename: state.originalFilename,
      mimeType: document.mimeType,
      size: document.size,
      classification: state.classification,
      identity: docIntInvoiceIdentity(state),
      retentionCategory: view.retention.category,
      retentionExpiredOn: view.retention.expiresOn,
    };
    const claim: DocIntPurgeRecord = {
      status: 'IN_PROGRESS',
      claimId,
      startedAt,
      by: opts.by,
      fileRemoved: false,
      fileSharedWith: sharedWith,
      evidence,
    };
    if (!(await this.repo.claimPurge(id, claim as unknown as Record<string, unknown>, claimId))) {
      return { ...base, outcome: 'SKIPPED', blockers: ['State changed before purge (restored, held, or purged by another run).'] };
    }

    let fileRemoved = false;
    if (sharedWith.length === 0 && filePath) {
      try {
        await fs.unlink(filePath);
        fileRemoved = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err; // claim stays; retry resumes it
        fileRemoved = true;
      }
    }

    const completedAt = new Date().toISOString();
    const lc = state.lifecycle ?? {};
    const purge: DocIntPurgeRecord = { ...claim, status: 'COMPLETED', completedAt, fileRemoved };
    const purgedState: DocIntelligenceState = {
      ...state,
      extraction: null,
      originalExtraction: null,
      matching: null,
      corrections: [],
      businessDuplicateHints: [],
      duplicateMatches: [],
      reuseBlock: null,
      failureReason: null,
      updatedAt: completedAt,
      lifecycle: {
        ...lc,
        purge,
        events: [
          ...(lc.events ?? []),
          {
            at: completedAt,
            by: opts.by,
            action: 'PURGED',
            reason: view.retention.explanation,
            fromStage: 'ARCHIVED',
            toStage: 'PURGED',
            detail: { fileRemoved, fileSharedWith: sharedWith, retentionExpiredOn: view.retention.expiresOn },
          },
        ],
      },
    };
    const meta = asObject(document.metadata);
    const metadata = {
      signatureKind: meta.signatureKind ?? null,
      uploadTimestamp: meta.uploadTimestamp ?? null,
      [DOC_INTELLIGENCE_METADATA_KEY]: purgedState,
    };
    if (!(await this.repo.completePurge(id, metadata, claimId))) {
      throw new Error('Purge claim was lost before completion — evidence not written; retry will resume.');
    }
    await logAction(
      this.pool,
      {
        entityType: 'SYSTEM',
        entityId: id,
        entityNumber: document.originalName,
        action: 'DELETE',
        category: 'SYSTEM',
        severity: 'WARNING',
        oldValues: { stage: 'ARCHIVED', status: state.status },
        newValues: {
          module: 'document-intelligence',
          lifecycleAction: 'PURGED',
          stage: 'PURGED',
          fileRemoved,
          fileSharedWith: sharedWith,
          contentHash: evidence.contentHash,
          retentionCategory: evidence.retentionCategory,
          retentionExpiredOn: evidence.retentionExpiredOn,
        },
      },
      opts.audit ?? { userId: opts.by },
    );
    return { ...base, outcome: 'PURGED', blockers: [], fileRemoved, fileSharedWith: sharedWith };
  }

  /**
   * Received / reuse SSOT, recomputed from live rows (never trusted from storage):
   * - linked GR finalized → this upload is COMMITTED (terminal, read-only);
   * - another upload of the same file or same supplier invoice is in use → reuseBlock
   *   (this upload can only be cancelled).
   */
  private async ensureUsageCurrent(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    // Archived / purged uploads are read-only evidence — never rewritten by heals.
    if (docIntActiveArchive(state) || state.lifecycle?.purge) return state;
    const next = await this.ensureLinkCurrent(document, state);
    const { reuseBlock, matches } = await this.evaluateDuplicates(document, next);
    const hintsFor = (s: DocIntelligenceState) => businessHintsFromMatches(matches, businessDuplicateInput(s));
    const differs = (s: DocIntelligenceState) =>
      !isDeepStrictEqual(jsonRoundTrip(reuseBlock), jsonRoundTrip(s.reuseBlock ?? null)) ||
      !isDeepStrictEqual(jsonRoundTrip(matches), jsonRoundTrip(s.duplicateMatches ?? [])) ||
      !isDeepStrictEqual(jsonRoundTrip(hintsFor(s)), jsonRoundTrip(s.businessDuplicateHints ?? []));
    if (!differs(next)) return next;
    return this.persistHeal(document, (fresh) =>
      differs(fresh)
        ? { ...fresh, reuseBlock, duplicateMatches: matches, businessDuplicateHints: hintsFor(fresh) }
        : null,
    );
  }

  /**
   * Linked business rows read live (never trusted from storage):
   * - linked GR finalized → COMMITTED;
   * - linked PO cancelled (goods never received) → the link is released and the upload returns
   *   to review, so it neither blocks its copies nor stays stuck on a dead PO.
   */
  private async ensureLinkCurrent(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    if (isTerminalDocIntelligenceStatus(state.status) || docIntActiveArchive(state)) return state;
    const grId = state.linkedBusiness?.goodsReceiptId;
    if (grId) {
      const gr = await this.repo.findGoodsReceiptStatus(grId);
      if (gr?.status === 'CANCELLED') {
        // A cancelled draft receipt received nothing: drop it so a new draft can be prepared on the PO.
        state = await this.persistHeal(document, (fresh) => {
          if (fresh.linkedBusiness?.goodsReceiptId !== grId) return null;
          const {
            goodsReceiptId: _id,
            goodsReceiptNumber: _no,
            grPreparedAt: _at,
            grPreparedBy: _by,
            ...rest
          } = fresh.linkedBusiness;
          return {
            ...fresh,
            linkedBusiness: rest,
            updatedAt: new Date().toISOString(),
          };
        });
        logger.info('DocInt link released: draft goods receipt was cancelled', {
          documentId: document.id,
          goodsReceiptId: grId,
        });
      }
      if (gr?.status === 'COMPLETED') {
        if (!canTransitionDocIntelligenceStatus(state.status, 'COMMITTED')) {
          logger.warn('DocInt linked GR is completed but status cannot move to COMMITTED', {
            documentId: document.id,
            status: state.status,
            goodsReceiptId: grId,
          });
          return state;
        }
        return this.persistHeal(document, (fresh) => {
          if (fresh.linkedBusiness?.goodsReceiptId !== grId) return null;
          if (!canTransitionDocIntelligenceStatus(fresh.status, 'COMMITTED') || fresh.status === 'COMMITTED') {
            return null;
          }
          return applyDocIntelligenceStatus(
            {
              ...fresh,
              linkedBusiness: { ...fresh.linkedBusiness, goodsReceivedAt: new Date().toISOString() },
            },
            'COMMITTED',
            { by: null, note: `goods-received:${gr.receiptNumber ?? grId}` },
          );
        });
      }
    }
    const poId = state.linkedBusiness?.purchaseOrderId;
    if (!poId) return state;
    const po = await this.repo.findPurchaseOrderStatus(poId);
    if (po?.status !== 'CANCELLED') return state;
    const poLabel = po.orderNumber ?? state.linkedBusiness?.purchaseOrderNumber ?? poId;
    const released = await this.persistHeal(document, (fresh) => {
      if (fresh.linkedBusiness?.purchaseOrderId !== poId) return null;
      if (!canTransitionDocIntelligenceStatus(fresh.status, 'NEEDS_REVIEW')) return null;
      return applyDocIntelligenceStatus({ ...fresh, linkedBusiness: null }, 'NEEDS_REVIEW', {
        by: null,
        note: `purchase-order-cancelled:${poLabel}`,
      });
    });
    if (!released.linkedBusiness?.purchaseOrderId) {
      logger.info('DocInt link released: purchase order was cancelled', {
        documentId: document.id,
        purchaseOrderId: poId,
      });
    }
    return released;
  }

  /**
   * Exact-file and invoice duplicates across every lifecycle stage (active, cancelled, archived,
   * purged evidence), and the reuse block: an EXACT_FILE / CONFIRMED_INVOICE copy of an upload in
   * use is never usable; a PROBABLE_INVOICE copy is blocked until an administrator overrides it.
   */
  private async evaluateDuplicates(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<{ reuseBlock: DocIntelligenceReuseBlock | null; matches: DocIntDuplicateMatch[] }> {
    const self = { contentHash: state.contentHash, identity: docIntInvoiceIdentity(state) };
    const others = new Map<string, Document>();
    if (state.contentHash) {
      for (const doc of await this.repo.findByContentHash(state.contentHash, document.id)) others.set(doc.id, doc);
    }
    if (self.identity.documentNumber) {
      for (const doc of await this.repo.findSameDocumentNumber(self.identity.documentNumber, document.id)) {
        others.set(doc.id, doc);
      }
    }

    const matches: DocIntDuplicateMatch[] = [];
    const blocks: DocIntelligenceReuseBlock[] = [];
    for (const doc of others.values()) {
      const stored = readDocIntelligenceState(doc);
      if (!stored) continue;
      const other = await this.ensureLinkCurrent(doc, stored);
      const cls = classifyDocIntDuplicate(self, {
        contentHash: other.contentHash,
        identity: docIntInvoiceIdentity(other),
      });
      if (!cls) continue;
      const inUse = docIntDocumentInUse(other);
      matches.push({
        otherDocumentId: doc.id,
        otherFilename: doc.originalName ?? null,
        kind: cls.kind,
        otherStage: docIntLifecycleStage(other),
        otherInUse: inUse,
        differences: cls.differences,
      });
      if (!inUse) continue;
      if (cls.kind === 'PROBABLE_INVOICE' && state.duplicateOverride?.otherDocumentId === doc.id) continue;
      blocks.push({
        otherDocumentId: doc.id,
        otherFilename: doc.originalName ?? null,
        match: cls.kind === 'EXACT_FILE' ? 'SAME_FILE' : cls.kind === 'CONFIRMED_INVOICE' ? 'SAME_INVOICE' : 'PROBABLE_INVOICE',
        otherReceived: other.status === 'COMMITTED',
        purchaseOrderNumber: other.linkedBusiness?.purchaseOrderNumber ?? null,
        goodsReceiptNumber: other.linkedBusiness?.goodsReceiptNumber ?? null,
        ...(cls.kind === 'PROBABLE_INVOICE' ? { differences: cls.differences } : {}),
      });
    }

    let reuseBlock: DocIntelligenceReuseBlock | null;
    if (state.linkedBusiness?.purchaseOrderId || state.linkedBusiness?.goodsReceiptId) {
      // The upload that owns the PO/GR is the one in use — never blocked by its copies.
      reuseBlock = null;
    } else if (isTerminalDocIntelligenceStatus(state.status)) {
      reuseBlock = state.reuseBlock ?? null;
    } else {
      reuseBlock = blocks.find((b) => b.match !== 'PROBABLE_INVOICE') ?? blocks[0] ?? null;
    }
    return { reuseBlock, matches };
  }

  /** Governance view for the screen: stage, gates, retention, dependencies, purge blockers. */
  private async governanceView(document: Document, state: DocIntelligenceState) {
    const stage = docIntLifecycleStage(state);
    const { policy, warnings, source } = await this.retentionPolicy();
    const needsDeps = stage === 'CANCELLED' || stage === 'ARCHIVED' || state.status === 'FAILED';
    const dependencies =
      needsDeps && stage !== 'PURGED'
        ? await this.repo.findBusinessDependencies(document.id, state.linkedBusiness ?? {})
        : [];
    const retention = docIntRetentionStatus(state, {
      policy,
      uploadedAt: document.uploadedAt,
      identicalOriginalRetained: await this.identicalOriginalRetained(state),
      today: getBusinessDate(BUSINESS_TIMEZONE),
      timeZone: BUSINESS_TIMEZONE,
    });
    return {
      stage,
      gates: docIntGovernanceGates(state, dependencies),
      dependencies,
      retention,
      purgeBlockers: stage === 'ARCHIVED' ? docIntPurgeBlockers(state, { retention, dependencies }) : null,
      policy: { ...policy, source, warnings },
    };
  }

  private async identicalOriginalRetained(state: DocIntelligenceState): Promise<boolean> {
    const originalId = state.physicalDuplicateOfDocumentId;
    if (!originalId) return false;
    const original = await this.repo.findById(originalId);
    const s = original ? readDocIntelligenceState(original) : null;
    return Boolean(s && s.lifecycle?.purge?.status !== 'COMPLETED');
  }

  private async retentionPolicy() {
    const override = await this.repo.findRetentionPolicyOverride();
    const { policy, warnings } = resolveDocIntRetentionPolicy(override);
    return { policy, warnings, source: override ? ('TENANT' as const) : ('JURISDICTION_DEFAULT' as const) };
  }

  /**
   * Re-read untouched staging uploads of this ERP's invoice template that an older parser
   * extracted incorrectly. Manual review decisions and linked business documents are preserved.
   */
  private async repairAppInvoiceExtraction(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    const eligible = (s: DocIntelligenceState): boolean => {
      const e = s.extraction;
      if (!e || e.providerId !== 'pdf-embedded-text') return false;
      if (s.status !== 'NEEDS_REVIEW' && s.status !== 'EXTRACTED') return false;
      if (s.linkedBusiness?.purchaseOrderId || s.linkedBusiness?.goodsReceiptId) return false;
      if (docIntActiveArchive(s) || s.lifecycle?.purge || s.lifecycle?.legalHold) return false;
      if (s.corrections?.length || s.classificationSource === 'HUMAN') return false;
      if (s.matching?.supplier?.status === 'MATCHED_MANUAL') return false;
      if (s.matching?.lines?.some((l) => l.status === 'MATCHED_MANUAL' || l.status === 'SKIPPED' || l.localProductId)) return false;
      if (e.lines.some((l) => l.reviewConfirmed || l.proposedLots?.some((p) => p.reviewStatus === 'CONFIRMED'))) return false;
      if (isAppInvoiceLines(e.lines)) return false;
      const preview = (e.header?.rawTextPreview ?? '').split('--- visual lot OCR')[0]!;
      return /BILL\s*TO/i.test(preview) &&
        /Issue\s*Date/i.test(preview) &&
        /#\s*DESCRIPTION\s*QTY(?:\s*BATCH\s*EXPIRY)?\s*UNIT\s*PRICE\s*TOTAL/i.test(preview);
    };
    if (!eligible(state)) return state;

    try {
      const current = await this.repo.findById(document.id);
      const currentState = current ? readDocIntelligenceState(current) : null;
      if (!current || !currentState) return state;
      if (!eligible(currentState)) {
        document.metadata = current.metadata;
        return currentState;
      }
      const { filePath } = await this.docs.getDocumentFile(document.id);
      resolveSafeDocumentPath(this.docs.getUploadDir(), current.path);
      const buffer = await fs.readFile(filePath);
      const detected = detectFileSignature(buffer, current.originalName);
      if (detected.kind !== 'pdf') return state;
      // Reading a document must not start a long OCR pass.
      if (/\/Subtype\s*\/Image\b|\/ObjStm\b/.test(buffer.toString('latin1'))) return state;

      const raw = await pdfEmbeddedTextProvider.extract({
        buffer,
        detectedMimeType: detected.mimeType,
        originalFilename: current.originalName,
        kind: detected.kind,
      });
      if (!isAppInvoiceLines(raw.lines)) return state;
      const { extraction } = sanitizeExtractionProductLines({
        ...raw,
        lines: uniqueSourceLineNumbers(raw.lines).lines,
      });
      const matching = await runDocumentMatching(this.pool, extraction.header, extraction.lines, null);
      const { matches } = await this.evaluateDuplicates(current, { ...currentState, extraction, matching });
      const businessDuplicateHints = businessHintsFromMatches(matches, {
        externalDocumentNumber: extraction.header.externalDocumentNumber,
        supplierId: matching.supplier?.supplierId,
        supplierName: extraction.header.supplierName,
        currency: extraction.header.currency,
        isRevision: Boolean(currentState.revisionOfDocumentId),
      });
      const autoClass = extraction.header.documentTypeHint || 'UNKNOWN';
      const needsReview =
        autoClass === 'UNKNOWN' ||
        extraction.warnings.some(isDocIntReviewBlockingWarning) ||
        businessDuplicateHints.length > 0 ||
        Boolean(currentState.physicalDuplicateOfDocumentId) ||
        !matching.supplier?.supplierId ||
        matching.lines.some((l) => !isAutoResolvedLineMatch(l.status) && l.status !== 'SKIPPED');
      const desired: DocIntelligenceStatus = needsReview ? 'NEEDS_REVIEW' : 'EXTRACTED';
      let next: DocIntelligenceState = {
        ...currentState,
        extraction,
        originalExtraction: currentState.originalExtraction ?? structuredClone(currentState.extraction!),
        matching,
        businessDuplicateHints,
        businessFingerprint: normalizeBusinessDocKey({
          externalDocumentNumber: extraction.header.externalDocumentNumber,
          supplierId: null,
          supplierName: extraction.header.supplierName,
          currency: extraction.header.currency,
        }),
        classification: autoClass,
        updatedAt: new Date().toISOString(),
      };
      if (canTransitionDocIntelligenceStatus(next.status, desired)) {
        next = applyDocIntelligenceStatus(next, desired, {
          by: null,
          note: 'extraction-repaired:app-invoice',
        });
      }
      const metadata = writeStateIntoMetadata(current, normalizeStateProposedLots(next).state);
      if (await this.repo.updateMetadataIfUnchanged(current.id, asObject(current.metadata), metadata)) {
        document.metadata = metadata;
        return readDocIntelligenceState(document) as DocIntelligenceState;
      }
      const latest = await this.repo.findById(document.id);
      if (latest) {
        document.metadata = latest.metadata;
        return readDocIntelligenceState(latest) ?? state;
      }
      return state;
    } catch (err) {
      logger.warn('DocInt invoice extraction repair failed', {
        documentId: document.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return state;
    }
  }

  /**
   * Durable heal: strip financial-summary / chrome rows from staged extraction + matching.
   * Uses DOCINT_PRODUCT_REGION_REVISION so rule changes re-sanitise once; no inventing.
   */
  private async ensureProductRegionCurrent(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    // Once a PO exists (or the upload is closed) the extraction is the evidence behind it — a rule
    // change must not rewrite it.
    const frozen = (s: DocIntelligenceState) =>
      isTerminalDocIntelligenceStatus(s.status) || Boolean(s.linkedBusiness?.purchaseOrderId);
    if (frozen(state) || !sanitizeDocIntelligenceProductRegion(state).changed) return state;
    return this.persistHeal(document, (fresh) => {
      if (frozen(fresh)) return null;
      const r = sanitizeDocIntelligenceProductRegion(fresh);
      return r.changed ? r.state : null;
    });
  }

  /**
   * Repair in-memory extraction: Tally 8-digit codes → expiry; drop supplier-code-as-batch echoes.
   * Does not invent expiry when the code is not a calendar date.
   */
  private enrichExtractionExpiryFromTallyCodes(state: DocIntelligenceState): DocIntelligenceState {
    if (!state.extraction?.lines?.length) return state;
    const lines = attachTallyCodeExpiryLots(state.extraction.lines).map((line, i) =>
      operatorEditedLots(state, i) ? state.extraction!.lines[i]! : line,
    );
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
  ): Promise<{ state: DocIntelligenceState; enriched: boolean; scanFailed: boolean }> {
    if (!state.extraction?.lines?.length) return { state, enriched: false, scanFailed: false };
    if (!extractionNeedsLotHeal(state.extraction)) return { state, enriched: false, scanFailed: false };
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
        return { state: next, enriched: true, scanFailed: false };
      }
      const extraction = state.extraction;
      const hybrid = await withDocumentLock(PAGE_OCR_LOCK_KEY, () =>
        enrichPdfLinesWithPageOcr({
          pdfBuffer: buffer,
          embeddedText: extraction.header?.rawTextPreview || '',
          lines: extraction.lines,
          filename: document.originalName,
          pageCount: extraction.pageCount ?? undefined,
        }),
      );
      const scanned = lotsOnlyFromScan(state.extraction.lines, hybrid.lines);
      const extraRows = scanned.extraRows;
      const lines = scanned.lines.map((line, i) =>
        operatorEditedLots(state, i) ? state.extraction!.lines[i]! : line,
      );
      const scanWarnings = [...hybrid.warnings];
      if (extraRows > 0) {
        scanWarnings.push(
          `The page scan found ${extraRows} product row(s) not in this extraction. Rows were not added; reprocess the document to include them.`,
        );
      }
      const next: DocIntelligenceState = {
        ...state,
        extraction: {
          ...state.extraction,
          lines,
          warnings: [...(state.extraction.warnings ?? []), ...scanWarnings],
          lotEnrichment: buildLotEnrichmentMeta(hybrid.status, hybrid.ocrPageCount),
        },
        updatedAt: new Date().toISOString(),
      };
      return { state: next, enriched: true, scanFailed: false };
    } catch (err) {
      logger.warn('DocInt hybrid lot re-enrichment failed', {
        documentId: document.id,
        error: err instanceof Error ? err.message : String(err),
      });
      // Do not mark UNAVAILABLE on thrown errors — leave unmarked so a later scan retries.
      return { state, enriched: false, scanFailed: true };
    }
  }

  /**
   * Single entry: tally codes + hybrid PDF heal + lot normalization.
   * Persists whenever the healed lots differ from storage, so stale/duplicated lots
   * written before the normalizer existed are repaired once, then reads are stable.
   */
  private async ensureLotFieldsCurrent(
    document: Document,
    state: DocIntelligenceState,
    opts: { pageOcr: boolean },
  ): Promise<{ state: DocIntelligenceState; scanFailed: boolean }> {
    let next = this.enrichExtractionExpiryFromTallyCodes(state);
    const lotFix = opts.pageOcr
      ? await this.enrichExtractionLotsFromStoredPdf(document, next)
      : { state: next, enriched: false, scanFailed: false };
    next = normalizeStateProposedLots(lotFix.state).state;
    const baseLines = jsonRoundTrip(state.extraction?.lines);
    const linesChanged = !isDeepStrictEqual(jsonRoundTrip(next.extraction?.lines), baseLines);
    if (!lotFix.enriched && !linesChanged) return { state: next, scanFailed: lotFix.scanFailed };
    if (linesChanged && !lotFix.enriched) {
      logger.info('DocInt proposed lots healed on open', { documentId: document.id });
    }
    const healed = next.extraction;
    const saved = await this.persistHeal(document, (fresh) => {
      if (!healed || !fresh.extraction) return null;
      const lines = mergeHealedLines(baseLines, fresh.extraction.lines ?? [], healed.lines ?? []);
      if (!lines) return null;
      return {
        ...fresh,
        extraction: {
          ...fresh.extraction,
          lines,
          warnings: healed.warnings,
          lotEnrichment: healed.lotEnrichment,
        },
        updatedAt: next.updatedAt,
      };
    });
    return { state: saved, scanFailed: lotFix.scanFailed };
  }

  /** Bring open staging documents up to current rules without changing operator decisions or history. */
  private async repairStoredReviewData(
    document: Document,
    state: DocIntelligenceState,
  ): Promise<DocIntelligenceState> {
    const plan = docIntStoredRepairPlan(state);
    if (!plan.money.length && !plan.matches.length && !plan.supplierName) return state;
    try {
      const extraction = state.extraction!;
      const header = plan.supplierName
        ? { ...extraction.header, supplierName: plan.supplierName }
        : extraction.header;
      const affected = extraction.lines.filter((l) => plan.matches.includes(l.sourceLineNumber));
      const rematched =
        plan.supplierName || affected.length
          ? await runDocumentMatching(
              this.pool,
              header,
              affected,
              state.matching?.supplier?.supplierId ?? null,
            )
          : null;

      return await this.persistHeal(document, (fresh) => {
        // Do not apply a repair computed from a document that changed meanwhile.
        if (
          JSON.stringify(fresh.extraction) !== JSON.stringify(state.extraction) ||
          JSON.stringify(fresh.matching) !== JSON.stringify(state.matching) ||
          JSON.stringify(fresh.corrections) !== JSON.stringify(state.corrections) ||
          !docIntCanRepairStored(fresh)
        ) {
          return null;
        }
        let next = structuredClone(fresh);
        const ext = next.extraction!;
        for (const index of plan.money) {
          ext.lines[index] = docIntClearUnsupportedMoney(ext.lines[index]!);
        }
        if (plan.supplierName) {
          ext.header = { ...ext.header, supplierName: plan.supplierName };
          next.businessFingerprint = normalizeBusinessDocKey({
            externalDocumentNumber: ext.header.externalDocumentNumber,
            supplierId: null,
            supplierName: plan.supplierName,
            currency: ext.header.currency,
          });
          if (next.matching && rematched && !next.matching.supplier?.supplierId) {
            next.matching.supplier = rematched.supplier;
          }
        }
        if (next.matching && rematched) {
          next.matching.lines = next.matching.lines.map((m) => {
            if (!plan.matches.includes(m.sourceLineNumber)) return m;
            const replacement = rematched.lines.find((r) => r.sourceLineNumber === m.sourceLineNumber);
            const line = ext.lines.find((l) => l.sourceLineNumber === m.sourceLineNumber);
            const product = replacement?.candidates?.find((c) => c.productId === replacement.localProductId);
            if (
              replacement &&
              (!replacement.localProductId ||
                (product && line && !productDescriptionConflicts(line.description, product.name).length))
            ) {
              return replacement;
            }
            return {
              ...m,
              status: 'MISSING',
              localProductId: null,
              matchedOn: null,
              candidates: [],
              uomCompatible: null,
              selectedPurchaseUomId: null,
              reason: 'The previous automatic match differs from the invoice. Select the correct product.',
            };
          });
        }
        next.updatedAt = new Date().toISOString();
        if (next.status === 'READY_FOR_ADAPTER' && !isReadyForAdapter(next)) {
          next = applyDocIntelligenceStatus(next, 'NEEDS_REVIEW', {
            by: null,
            note: 'stored-review-data-repaired',
          });
        }
        return next;
      });
    } catch (err) {
      logger.warn('DocInt stored review data repair failed', { documentId: document.id, error: err });
      return state;
    }
  }

  /** Ensure matched candidates expose catalogue trackExpiry for DocInt lot UI (BR-INV-011). */
  /** Refresh review suggestions from the current catalogue without saving or changing selected products. */
  private async enrichProductSuggestions(state: DocIntelligenceState): Promise<DocIntelligenceState> {
    if (!state.matching || !state.extraction) return state;
    const needsSuggestions = state.matching.lines.some((l) =>
      l.status !== 'SKIPPED' && (!l.localProductId || l.status !== 'MATCHED_MANUAL'));
    if (!needsSuggestions) return state;
    const catalogue = await docIntCatalogueLookup.activeCatalogue(this.pool);
    const extracted = new Map(state.extraction.lines.map((l) => [Number(l.sourceLineNumber), l]));
    const byId = new Map(catalogue.map((c) => [c.productId, c]));
    const lines = state.matching.lines.map((l) => {
      if (l.status === 'SKIPPED') return l;
      const ext = extracted.get(Number(l.sourceLineNumber));
      if (!ext) return l;
      if (l.localProductId) {
        if (l.status === 'MATCHED_MANUAL') return l;
        const selected = byId.get(l.localProductId) ?? l.candidates?.find((c) => c.productId === l.localProductId);
        const batchConflict =
          !!selected &&
          (l.matchedOn === 'MAPPING' || l.matchedOn === 'SUPPLIER_CODE') &&
          docIntCodeIsBatchNumber(ext) &&
          productSuggestionScore(ext.description, selected.name) < 0.8;
        if (!selected || (!batchConflict && !productDescriptionConflicts(ext.description, selected.name).length)) return l;
      }
      const suggestions = rankProductSuggestions(ext.description, catalogue)
        .map((c) => ({ ...c, matchedOn: 'DESCRIPTION' as const }));
      if (
        !l.localProductId &&
        docIntCodeIsBatchNumber(ext) &&
        l.matchedOn === 'SUPPLIER_CODE' &&
        l.reason?.startsWith('The product code refers to "')
      ) {
        return {
          ...l,
          matchedOn: null,
          reason: suggestions.length
            ? 'Description similarity produced candidates only — no automatic selection'
            : 'No catalogue match — map existing product or create via product service later',
          suggestions,
        };
      }
      return { ...l, suggestions };
    });
    return { ...state, matching: { ...state.matching, lines } };
  }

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
    if (readDocIntelligenceState(document)?.lifecycle?.purge?.status === 'COMPLETED') {
      throw Object.assign(new Error('The original file was destroyed under the retention policy.'), {
        statusCode: 410,
      });
    }
    return this.docs.getDocumentFile(id);
  }

  /**
   * One page of a stored PDF as the image the table reader drew its regions on (same render scale),
   * so the review screen can show where a value was read.
   */
  async renderPdfPage(id: string, page: number, actor: DocIntelligenceActor): Promise<Buffer> {
    const { document, filePath } = await this.getFile(id, actor);
    if (!String(document.mimeType).includes('pdf')) {
      throw Object.assign(new Error('Page images exist only for PDF documents'), { statusCode: 400 });
    }
    const [raster] = await rasterizePdfPages(await fs.readFile(filePath), { scale: PDF_TABLE_RENDER_SCALE, pageNumbers: [page] });
    if (!raster) throw Object.assign(new Error(`The document has no page ${page}`), { statusCode: 404 });
    return raster.png;
  }

  async getPdfPageText(id: string, page: number, actor: DocIntelligenceActor) {
    const { document, filePath } = await this.getFile(id, actor);
    if (!String(document.mimeType).includes('pdf')) {
      throw Object.assign(new Error('Page text exists only for PDF documents'), { statusCode: 400 });
    }
    const result = await readPdfPageTextPositions(await fs.readFile(filePath), page, PDF_TABLE_RENDER_SCALE);
    if (!result) throw Object.assign(new Error(`The document has no page ${page}`), { statusCode: 404 });
    return result;
  }

  async classify(
    id: string,
    classification: DocIntelligenceClassification,
    actor: DocIntelligenceActor,
    reason?: string,
  ) {
    return withDocumentLock(id, () => this.classifyLocked(id, classification, actor, reason));
  }

  private async classifyLocked(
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
    return withDocumentLock(id, () => this.correctLocked(id, pathExpr, newValue, actor, reason));
  }

  private async correctLocked(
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
    if (canRestoreLotCorrections(state)) state = docIntRestoreLotCorrections(state);
    if (!state.extraction) {
      throw Object.assign(new Error('No extraction to correct'), { statusCode: 409 });
    }
    let target: DocIntCorrectionTarget;
    try {
      target = resolveDocIntCorrection(pathExpr, newValue, state.extraction.lines ?? []);
    } catch (err) {
      throw Object.assign(new Error(err instanceof Error ? err.message : String(err)), { statusCode: 400 });
    }
    const verificationRequest =
      target.kind === 'line' && target.field === 'fieldVerification'
        ? (target.value as { field: string; value: string; decision: 'verified' | 'left_blank' })
        : null;
    const verifiesLot = Boolean(verificationRequest && /^(batch|expiry)(:|$)/.test(verificationRequest.field));
    assertDocIntelligenceAction(
      state,
      target.field === 'proposedLots' || target.field === 'lotFieldCorrection' || verifiesLot
        ? 'editLots'
        : 'correctFields',
    );

    const extraction = structuredClone(state.extraction);
    let previousValue: unknown;
    if (target.kind === 'line' && verificationRequest) {
      const line = extraction.lines[target.index]!;
      const ctx = docIntReviewContext(state, line.sourceLineNumber);
      const field = docIntFieldReviews(line, ctx).find((f) => f.key === verificationRequest.field);
      if (!field) {
        throw Object.assign(new Error('This field is not present on the line'), { statusCode: 400 });
      }
      if (field.snapshot !== verificationRequest.value) {
        throw Object.assign(
          new Error(`${field.label} changed since it was displayed. Check the current value and confirm again.`),
          { statusCode: 409 },
        );
      }
      if (verificationRequest.decision === 'left_blank') {
        if (!field.canLeaveBlank) {
          throw Object.assign(new Error(`${field.label} cannot be left blank`), { statusCode: 409 });
        }
      } else if (!field.canVerify) {
        throw Object.assign(
          new Error(`Enter a valid ${field.label.toLowerCase()} before confirming this field`),
          { statusCode: 409 },
        );
      }
      if (
        (verificationRequest.decision === 'verified' && field.verified) ||
        (verificationRequest.decision === 'left_blank' && field.leftBlank)
      ) {
        return this.get(id);
      }
      previousValue = line.fieldVerifications?.[field.key] ?? null;
      const record: DocIntFieldVerification = {
        value: field.snapshot,
        verifiedBy: actor.userId,
        verifiedAt: new Date().toISOString(),
        basis: field.basis,
        decision: verificationRequest.decision,
      };
      line.fieldVerifications = { ...(line.fieldVerifications ?? {}), [field.key]: record };
      line.reviewConfirmed = docIntAllRequiredFieldsVerified(line, state);
      newValue = record;
    } else if (target.kind === 'line' && target.field === 'reviewConfirmed' && target.value === true) {
      throw Object.assign(
        new Error('Confirm each field individually. A line cannot be confirmed with a single action.'),
        { statusCode: 409 },
      );
    }
    if (!verificationRequest) {
    let resolvesHeaderDate = false;
    if (target.kind === 'header') {
      const header = (extraction.header ?? {}) as Record<string, unknown>;
      previousValue = header[target.field] ?? null;
      if (target.field === 'documentDate' || target.field === 'dueDate') {
        const isDocument = target.field === 'documentDate';
        let parsed: string | null;
        try {
          parsed = docIntParseOperatorDate(
            target.value == null ? null : String(target.value),
            isDocument ? 'Document date' : 'Due date',
          ).value;
        } catch (err) {
          throw Object.assign(new Error(err instanceof Error ? err.message : String(err)), { statusCode: 400 });
        }
        const correctedKey = isDocument ? 'documentDateCorrected' : 'dueDateCorrected';
        const ambiguousKey = isDocument ? 'documentDateAmbiguous' : 'dueDateAmbiguous';
        const originalKey = isDocument ? 'originalDocumentDateText' : 'originalDueDateText';
        resolvesHeaderDate =
          !header[correctedKey] &&
          Boolean(header[ambiguousKey] || (header[originalKey] && header[originalKey] !== parsed));
        target.value = parsed;
        header[target.field] = parsed;
        header[correctedKey] = true;
        header[ambiguousKey] = false;
      } else {
        header[target.field] = target.value;
      }
      extraction.header = header as typeof extraction.header;
    } else {
      const line = extraction.lines[target.index]! as unknown as Record<string, unknown>;
      const lotCorrection = target.field === 'proposedLots' || target.field === 'lotFieldCorrection';
      const storedField = lotCorrection ? 'proposedLots' : target.field;
      previousValue = line[storedField] ?? null;
      let value = target.value;
      if (lotCorrection) {
        const typed = extraction.lines[target.index]!;
        const stored = jsonRoundTrip(normalizeProposedLots(typed.proposedLots ?? [], typed));
        const asOf = getBusinessDate();
        try {
          if (target.field === 'lotFieldCorrection') {
            const request = value as DocIntLotFieldCorrection;
            if (request.expected !== undefined) {
              const key = docIntLotFieldKey(request.field, request.lotIndex);
              const field = docIntFieldReviews(typed, docIntReviewContext(state, typed.sourceLineNumber))
                .find((f) => f.key === key);
              if (!field || field.snapshot !== request.expected) {
                throw Object.assign(
                  new Error('This batch or expiry changed since it was displayed. Check the current value and try again.'),
                  { statusCode: 409 },
                );
              }
            }
            const existing = typed.proposedLots?.[request.lotIndex];
            const requested =
              request.field === 'batch'
                ? (request.value ?? '').trim() || null
                : docIntParseOperatorDate(request.value, 'Expiry', true).value;
            if (
              existing &&
              existing.operatorValues?.[request.field] !== undefined &&
              existing.operatorValues[request.field] === requested &&
              docIntLotCurrentValue(existing, request.field) === requested
            ) {
              return this.get(id);
            }
            value = docIntCorrectLotField(typed, request, asOf);
          } else {
            const sent = (value ?? []) as DocIntSentLot[];
            const automatic = reason === 'lot-auto';
            const explicit = sent.some((l) => l && typeof l === 'object' && l.lotEdits && Object.keys(l.lotEdits).length > 0);
            // Same lots as stored → no correction row, no write (stops repeated auto-saves piling up).
            if (
              !explicit &&
              sent.every((l) => l && typeof l === 'object' && !Array.isArray(l)) &&
              isDeepStrictEqual(jsonRoundTrip(normalizeProposedLots(sent, typed)), stored)
            ) {
              return this.get(id);
            }
            value = docIntCorrectLots(typed, sent, asOf, automatic);
          }
        } catch (err) {
          const statusCode = (err as { statusCode?: number }).statusCode ?? 400;
          throw Object.assign(new Error(err instanceof Error ? err.message : String(err)), { statusCode });
        }
        if (isDeepStrictEqual(jsonRoundTrip(value), stored)) return this.get(id);
        if (reason !== 'lot-auto') typed.operatorLotsEdited = true;
      }
      line[storedField] = value;
      newValue = value;
    }
    if (target.kind === 'header') newValue = target.value;
    if (!resolvesHeaderDate && isDeepStrictEqual(jsonRoundTrip(previousValue), jsonRoundTrip(newValue))) {
      return this.get(id);
    }

    if (target.kind === 'line' && target.field !== 'reviewConfirmed') {
      const line = extraction.lines[target.index]!;
      const before = state.extraction.lines[target.index]!;
      const invalidated = new Set(docIntVerificationKeysForCorrection(target.field));
      if (['quantity', 'unitPrice', 'lineTotal', 'discount', 'taxRate', 'taxAmount'].includes(target.field)) {
        const photo = docIntPhotoData(line);
        for (const f of ['quantity', 'unitPrice', 'lineTotal'] as const) {
          if (photo?.[f]?.basis === 'derived' || photo?.[f]?.basis === 'computed') invalidated.add(f);
        }
      }
      const lotCorrection = target.field === 'proposedLots' || target.field === 'lotFieldCorrection';
      if (lotCorrection) {
        const oldLots = before.proposedLots ?? [];
        const newLots = line.proposedLots ?? [];
        const count = Math.max(oldLots.length, newLots.length);
        for (let i = 0; i < count; i++) {
          const o = oldLots[i];
          const n = newLots[i];
          for (const f of ['batch', 'expiry'] as const) {
            if (
              docIntLotCurrentValue(o, f) !== docIntLotCurrentValue(n, f) ||
              o?.operatorValues?.[f] !== n?.operatorValues?.[f]
            ) {
              invalidated.add(docIntLotFieldKey(f, i));
            }
          }
          if (
            (o?.batchNumber ?? null) !== (n?.batchNumber ?? null) &&
            (oldLots.length > 1 || newLots.length > 1)
          ) {
            invalidated.add(docIntLotFieldKey('expiry', i));
          }
        }
      }
      if (invalidated.size) {
        const next = { ...(line.fieldVerifications ?? {}) };
        for (const key of invalidated) delete next[key];
        if (line.fieldVerifications) line.fieldVerifications = next;
        const edited = new Set(line.editedReviewFields ?? []);
        for (const key of invalidated) {
          // Lot decisions are stored on the lot itself, so they follow the lot if rows move.
          if (/^(batch|expiry)/.test(key)) {
            edited.delete(key);
            continue;
          }
          edited.add(key);
        }
        line.editedReviewFields = [...edited];
        const direct = docIntVerificationKeysForCorrection(target.field);
        if (direct.length) {
          line.directReviewFields = [...new Set([...(line.directReviewFields ?? []), ...direct])];
        }
        line.reviewConfirmed = false;
      }
      if (lotCorrection && reason !== 'lot-auto') {
        const ctx = docIntReviewContext(state, line.sourceLineNumber);
        const reviews = docIntFieldReviews(line, ctx);
        const next = { ...(line.fieldVerifications ?? {}) };
        for (const f of reviews) {
          if (!invalidated.has(f.key) || (f.field !== 'batch' && f.field !== 'expiry') || f.lotIndex == null) continue;
          const lot = line.proposedLots?.[f.lotIndex];
          if (!lot || !docIntLotFieldEntered(lot, f.field)) continue;
          if (f.verified || f.leftBlank) {
            next[f.key] = {
              value: f.snapshot,
              verifiedBy: actor.userId,
              verifiedAt: new Date().toISOString(),
              basis: f.basis,
              decision: f.verified ? 'verified' : 'left_blank',
            };
          }
        }
        if (Object.keys(next).length || line.fieldVerifications) line.fieldVerifications = next;
        line.reviewConfirmed = docIntAllRequiredFieldsVerified(line, state);
      }
    }
    }

    if (!state.originalExtraction) {
      state = { ...state, originalExtraction: structuredClone(state.extraction) };
    }
    const extractionObj = extraction;
    pathExpr = target.path;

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

  /**
   * Operator retry: validated and marked PROCESSING now; extraction (minutes for scanned PDFs,
   * longer than the proxy timeout) runs in the background and the screen polls the status.
   */
  async reprocess(id: string, actor: DocIntelligenceActor): Promise<void> {
    // Already extracting in this process: that run finishes the job (never wait minutes on its lock).
    if (extractionsInFlight.has(id)) return;
    await withDocumentLock(id, async () => {
      const document = await this.repo.findById(id);
      if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
      let state = readDocIntelligenceState(document);
      if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
      if (!canReprocessDocIntelligence(state.status)) {
        throw Object.assign(new Error(`Cannot reprocess from status ${state.status}`), { statusCode: 409 });
      }
      assertDocIntelligenceAction(state, 'retry');
      if (state.status !== 'PROCESSING') {
        state = applyDocIntelligenceStatus(state, 'PROCESSING', { by: actor.userId, note: 'reprocess-requested' });
        await this.persistState(document, state);
      }
    });
    void this.processExtraction(id, actor, { firstRunOnly: true }).catch((err) => {
      logger.warn('DocInt reprocess failed', {
        documentId: id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * Cancel never waits behind a running extraction (minutes of OCR, longer than the request
   * timeout): the extraction sees the cancel and drops its result. Cancels run one at a time,
   * so a repeat is refused by the read-only gate and records nothing.
   */
  async cancel(id: string, actor: DocIntelligenceActor, reason?: string) {
    return withDocumentLock(`cancel:${id}`, () =>
      extractionsInFlight.has(id)
        ? this.cancelLocked(id, actor, reason)
        : withDocumentLock(id, () => this.cancelLocked(id, actor, reason)),
    );
  }

  private async cancelLocked(id: string, actor: DocIntelligenceActor, reason?: string) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });

    // Cancel never reverses a linked PO/GR — the workbench gate refuses any linked or closed document.
    assertDocIntelligenceAction(state, 'cancel');
    const cleanReason = reason?.trim() ? reason.trim() : null;
    const cancelled = applyDocIntelligenceStatus(state, 'CANCELLED', {
      by: actor.userId,
      note: cleanReason ?? 'cancelled',
    });
    const at = cancelled.updatedAt;
    await this.commitGovernance(
      document,
      state,
      { ...(state.lifecycle ?? {}), cancellation: { at, by: actor.userId, reason: cleanReason } },
      'CANCEL',
      actor,
      cleanReason,
      at,
      { status: cancelled.status, statusHistory: cancelled.statusHistory },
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
      (docIntCodeIsBatchNumber(extractedLine) ? null : extractedLine?.supplierProductCode?.trim()) ||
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
    state = await this.ensureUsageCurrent(document, state);
    assertDocIntelligenceAction(state, 'markReady');
    if (!isReadyForAdapter(state)) {
      throw Object.assign(
        new Error(
          docIntReviewBlocker(state) ?? docIntAutomaticProductConflict(state) ??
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
    return withDocumentLock(id, async () => {
      // Serialize uploads of the same file / supplier invoice so two copies cannot both get a PO.
      const document = await this.repo.findById(id);
      const state = document ? readDocIntelligenceState(document) : null;
      // Keyed by document number alone: copies matched to different suppliers still serialize.
      const docNo = docIntDocumentNumberKey(state?.extraction?.header?.externalDocumentNumber);
      const keys = [
        state?.contentHash ? `docint-file:${state.contentHash}` : null,
        docNo ? `docint-invoice:${docNo}` : null,
      ]
        .filter((k): k is string => Boolean(k))
        .sort();
      const run = keys.reduceRight<() => Promise<unknown>>(
        (inner, key) => () => withDocumentLock(key, inner),
        () => this.prepareDraftPurchaseOrderLocked(id, actor),
      );
      return run() as ReturnType<DocumentIntelligenceService['prepareDraftPurchaseOrderLocked']>;
    });
  }

  private async prepareDraftPurchaseOrderLocked(id: string, actor: DocIntelligenceActor) {
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });

    // Live link first: a cancelled PO releases the upload instead of reporting "already prepared".
    state = await this.ensureUsageCurrent(document, state);
    if (state.linkedBusiness?.purchaseOrderId) {
      return {
        ...(await this.get(id)),
        alreadyPrepared: true as const,
      };
    }
    // Product-region SSOT before adapter — never seed PO from summary-as-product rows.
    state = await this.ensureProductRegionCurrent(document, state);
    assertDocIntelligenceAction(state, 'draftPo');

    // Checked even when stored READY: a stored status can predate rows added to the extraction.
    if (!isReadyForAdapter(state)) {
      throw Object.assign(
        new Error(
          docIntReviewBlocker(state) ?? docIntAutomaticProductConflict(state) ??
            'Document must be READY_FOR_ADAPTER (complete matching + classification) before draft PO',
        ),
        { statusCode: 409 },
      );
    }
    if (state.status !== 'READY_FOR_ADAPTER') {
      state = applyDocIntelligenceStatus(state, 'READY_FOR_ADAPTER', {
        by: actor.userId,
        note: 'auto-ready-before-po-adapter',
      });
      await this.persistState(document, state);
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
        uomId: ml.selectedPurchaseUomId ??
          (ext?.raw?.layout === 'app-invoice'
            ? await resolveAppInvoiceUom(this.pool, ml.localProductId!, ext.uom, ml.sourceLineNumber)
            : null),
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
    // Stay READY_FOR_ADAPTER — COMMITTED is set only once the linked GR is finalized.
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
    // A background lot scan in flight finishes first, so this request never runs a second one.
    await lotHealsInFlight.get(id);
    const document = await this.repo.findById(id);
    if (!document) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    let state = readDocIntelligenceState(document);
    if (!state) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
    // Product-region SSOT then lot heal — never leave stale summary-as-product or BR-INV-011 gaps.
    state = await this.ensureProductRegionCurrent(document, state);
    state = (await this.ensureLotFieldsCurrent(document, state, { pageOcr: true })).state;
    state = await this.ensureUsageCurrent(document, state);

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

    const docUnitByProduct = new Map<string, number>();
    for (const ml of state.matching?.lines ?? []) {
      if (!ml.localProductId || ml.status === 'SKIPPED') continue;
      const ext = state.extraction?.lines?.find(
        (l) => l.sourceLineNumber === ml.sourceLineNumber,
      );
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
    const lotQtyBlockers: string[] = [];
    // The draft PO has one item per matched document line. Pair each PO item with exactly one
    // line of its product (equal quantity first), so two lines of one product never both feed
    // the first item while the second falls back to the product total.
    const extractionByNumber = new Map(
      (state.extraction?.lines ?? []).map((l) => [Number(l.sourceLineNumber), l] as const),
    );
    const linesForProduct = (productId: string) =>
      (state!.matching?.lines ?? [])
        .filter((ml) => ml.localProductId === productId && ml.status !== 'SKIPPED')
        .map((ml) => extractionByNumber.get(Number(ml.sourceLineNumber)))
        .filter((l): l is NonNullable<typeof l> => !!l && !usedExtracted.has(Number(l.sourceLineNumber)));
    const pairedLine = new Map<string, NonNullable<ReturnType<typeof extractionByNumber.get>>>();
    for (const exact of [true, false]) {
      for (const poi of poBundle.items) {
        if (pairedLine.has(poi.id)) continue;
        const pick = linesForProduct(poi.productId).find(
          (l) => !exact || Number(l.quantity) === Number(poi.quantity),
        );
        if (pick) {
          pairedLine.set(poi.id, pick);
          usedExtracted.add(Number(pick.sourceLineNumber));
        }
      }
    }
    for (const poi of poBundle.items) {
      const ordered = Number(poi.quantity);
      const matched = (state.matching?.lines ?? []).filter(
        (ml) => ml.localProductId === poi.productId && ml.status !== 'SKIPPED',
      );
      const paired = pairedLine.get(poi.id);
      const extractLines = paired ? [paired] : [];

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

      type DraftLot = {
        quantity: number;
        batchNumber: string | null;
        expiryDate: string | null;
        unitCost: number;
      };
      const rawLots: DraftLot[] = extractLines.flatMap((l): DraftLot[] => {
        const proposed = l.proposedLots ?? [];
        const allocation = proposedLotQuantityAllocation(l.quantity, proposed);
        if (seedReceived && !allocation.balanced) {
          lotQtyBlockers.push(
            `${l.description || poi.productName || poi.productId} (line ${l.sourceLineNumber}: lots ${
              allocation.lotTotal ?? 'without quantity'
            } vs line ${allocation.lineQuantity ?? '?'})`,
          );
        }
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
            // Several lots never inherit the whole line quantity each (that over-receives).
            quantity: Number(proposed.length === 1 ? (lot.quantity ?? l.quantity) : lot.quantity) || 0,
            batchNumber: usable.batchNumber,
            // When product tracks expiry, prefer document DAY expiry so GR does not ask the user again.
            expiryDate: usable.expiryDate ?? (trackExpiry ? autoExpiry : null),
            unitCost: lineCost,
          };
        });
      });
      // One GR item per distinct lot identity — identical lots from several lines are summed.
      const lots: DraftLot[] = [];
      for (const lot of rawLots) {
        const same = lots.find(
          (x) =>
            (x.batchNumber ?? '').trim().toLowerCase() === (lot.batchNumber ?? '').trim().toLowerCase() &&
            (x.expiryDate ?? '') === (lot.expiryDate ?? '') &&
            x.unitCost === lot.unitCost,
        );
        if (same) same.quantity = Math.round((same.quantity + lot.quantity) * 1_000_000) / 1_000_000;
        else lots.push({ ...lot });
      }

      const fallbackDocCost = resolveDocumentUnitCostForDraftGr({
        documentUnitPrice: docUnitByProduct.get(poi.productId),
        poUnitCost: poi.unitCost,
      }).unitCost;

      if (lots.length <= 1) {
        const extracted = paired ? Number(paired.quantity) || 0 : 0;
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

    if (lotQtyBlockers.length) {
      throw Object.assign(
        new Error(
          `Batch quantities do not add up to the document line quantity for: ${lotQtyBlockers.join(
            '; ',
          )}. Enter the quantity for each batch in review (they must sum to the line), then prepare draft GR again.`,
        ),
        { statusCode: 409, code: 'DOCINT_LOT_QTY_UNCONFIRMED' },
      );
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
        ...(merged.length
          ? {
              operatorLotsEdited: true,
              lotCorrectionOffset: (state.corrections ?? []).length,
              editedReviewFields: (existing.editedReviewFields ?? []).filter((k) => !/^(batch|expiry)(:|$)/.test(k)),
              ...(existing.fieldVerifications
                ? {
                    fieldVerifications: Object.fromEntries(
                      Object.entries(existing.fieldVerifications).filter(([k]) => !/^(batch|expiry)(:|$)/.test(k)),
                    ),
                  }
                : {}),
              reviewConfirmed: false,
            }
          : {}),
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

  /**
   * Heal write without a lost update: `patch` is applied to the latest stored state and written
   * only if the row is unchanged since it was read (retried on conflict). Returns the stored state.
   */
  private async persistHeal(
    doc: Document,
    patch: (fresh: DocIntelligenceState) => DocIntelligenceState | null,
  ): Promise<DocIntelligenceState> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = readDocIntelligenceState(doc);
      if (!current) throw Object.assign(new Error('Invalid staging document'), { statusCode: 400 });
      const next = patch(current);
      if (!next) return current;
      const expected = asObject(doc.metadata);
      const metadata = writeStateIntoMetadata(doc, normalizeStateProposedLots(next).state);
      if (await this.repo.updateMetadataIfUnchanged(doc.id, expected, metadata)) {
        doc.metadata = metadata;
        return readDocIntelligenceState(doc) as DocIntelligenceState;
      }
      const fresh = await this.repo.findById(doc.id);
      if (!fresh) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
      doc.metadata = fresh.metadata;
    }
    return readDocIntelligenceState(doc) as DocIntelligenceState;
  }

  /**
   * Extraction writes never revive a cancelled upload and never drop governance (lifecycle)
   * written while the extraction ran — cancel does not wait for the document lock.
   * False when the document was cancelled meanwhile; the result is then discarded.
   */
  private async persistExtraction(doc: Document, state: DocIntelligenceState): Promise<boolean> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const fresh = await this.repo.findById(doc.id);
      if (!fresh) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
      const freshState = readDocIntelligenceState(fresh);
      if (freshState?.status === 'CANCELLED') return false;
      const next = { ...state, lifecycle: freshState?.lifecycle ?? state.lifecycle };
      const expected = asObject(fresh.metadata);
      const metadata = writeStateIntoMetadata(fresh, normalizeStateProposedLots(next).state);
      if (await this.repo.updateMetadataIfUnchanged(doc.id, expected, metadata)) {
        doc.metadata = metadata;
        return true;
      }
    }
    throw Object.assign(new Error('The document kept changing during extraction — retry processing.'), {
      statusCode: 409,
    });
  }

  private async extractionDropped(documentId: string): Promise<Document> {
    logger.info('DocInt extraction result dropped — the document was cancelled while it ran', { documentId });
    const latest = await this.repo.findById(documentId);
    if (!latest) throw Object.assign(new Error('Document not found'), { statusCode: 404 });
    return latest;
  }

  private async persistState(doc: Document, state: DocIntelligenceState): Promise<void> {
    // Single write chokepoint: stored proposed lots are always normalized (no duplicate rows,
    // no inflated quantities), whichever path produced them.
    const metadata = writeStateIntoMetadata(doc, normalizeStateProposedLots(state).state);
    doc.metadata = metadata;
    await this.docs.updateDocumentMetadata(doc.id, metadata);
  }
}
