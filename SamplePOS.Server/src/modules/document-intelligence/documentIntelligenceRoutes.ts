/**
 * Document Intelligence routes — mounted at /api/document-intelligence.
 * Increment 1–4: intake → match → draft PO → draft GR (no finalizeGR / AP).
 */
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  DocIntelligenceCancelSchema,
  DocIntelligenceClassifySchema,
  DocIntelligenceCorrectionSchema,
  DocIntelligenceDuplicateOverrideSchema,
  DocIntelligenceGovernanceReasonSchema,
  DocIntelligenceIdParamSchema,
  DocIntelligenceListQuerySchema,
  DocIntelligencePurgeRunSchema,
  DocIntelligenceRetentionExtendSchema,
  DocIntelligenceUploadMetaSchema,
} from '../../../../shared/zod/documentIntelligence.js';
import {
  DocIntelligenceApproveMappingSchema,
  DocIntelligenceMatchLineSchema,
  DocIntelligenceMatchSupplierSchema,
  DocIntelligenceSkipLineSchema,
} from '../../../../shared/zod/documentIntelligenceMatching.js';
import { authenticate } from '../../middleware/auth.js';
import { getAuditContext } from '../../middleware/auditContext.js';
import { asyncHandler, ValidationError } from '../../middleware/errorHandler.js';
import { requireAnyPermission, requireAllPermissions, requirePermission } from '../../rbac/middleware.js';
import { pool as globalPool } from '../../db/pool.js';
import { DOC_INTELLIGENCE_MAX_BYTES } from './fileSignature.js';
import {
  DocumentIntelligenceService,
  type DocIntelligenceActor,
} from './documentIntelligenceService.js';
import { listExtractionProviders } from './extraction/providerRegistry.js';
import { isLocalOcrEnabled } from './extraction/ocr/localOcr.js';

const router = Router();
router.use(authenticate);

/** Reuse existing purchasing/accounting attachment permissions — no parallel RBAC catalog. */
const READ_PERMS = ['purchasing.read', 'accounting.read', 'inventory.read'] as const;
const WRITE_PERMS = ['purchasing.update', 'accounting.create', 'inventory.update'] as const;
/** Draft PO adapter reuses purchasing.create (same gate as manual PO create). */
const DRAFT_PO_PERMS = ['purchasing.create'] as const;
/** Lifecycle governance reuses the existing admin catalog (ADMIN holds these; legacy STAFF has admin.read). */
const GOVERNANCE_WRITE = 'admin.update';
const GOVERNANCE_PURGE = 'admin.delete';

function tenantPoolConfigOf(req: Request) {
  return req.tenant
    ? {
        tenantId: req.tenant.id,
        slug: req.tenant.slug,
        databaseName: req.tenant.databaseName,
        databaseHost: req.tenant.databaseHost,
        databasePort: req.tenant.databasePort,
      }
    : undefined;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DOC_INTELLIGENCE_MAX_BYTES, files: 1 },
});

function poolOf(req: Request) {
  return (req.tenantPool as typeof globalPool | undefined) || globalPool;
}

function actorOf(req: Request): DocIntelligenceActor {
  if (!req.user?.id) throw new ValidationError('Authenticated user required');
  return { userId: req.user.id, audit: getAuditContext(req) };
}

function serviceOf(req: Request) {
  return new DocumentIntelligenceService(poolOf(req));
}

/** Governance inputs report every issue as one readable 400 message. */
function parseBody<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: (string | number)[]; message: string }> } } }, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (r.success) return r.data;
  throw new ValidationError(r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; '));
}

function httpError(err: unknown): never {
  const e = err as { statusCode?: number; message?: string };
  if (e?.statusCode) {
    const ex = new Error(e.message || 'Request failed') as Error & { statusCode: number };
    ex.statusCode = e.statusCode;
    throw ex;
  }
  throw err;
}

router.get(
  '/providers',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (_req, res) => {
    res.json({
      success: true,
      data: {
        providers: listExtractionProviders(),
        ocrEnabled: await isLocalOcrEnabled(),
        externalProvidersEnabled: false,
        ocrPolicy:
          'local OCR (tesseract.js or CLI); tenant documents are never sent to cloud OCR; set DOCINT_OCR_ENABLED=0 to disable',
      },
    });
  }),
);

router.get(
  '/',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const query = parseBody(DocIntelligenceListQuerySchema, req.query);
    const data = await serviceOf(req).list(query);
    res.json({ success: true, data });
  }),
);

router.get(
  '/mappings',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const q = z
      .object({
        supplierId: z.string().uuid({ message: 'Choose a supplier from the list' }),
        includeInactive: z
          .union([z.literal('true'), z.literal('false'), z.boolean()])
          .optional()
          .transform((v) => v === true || v === 'true'),
      })
      .parse(req.query);
    const data = await serviceOf(req).listSupplierMappings(q.supplierId, q.includeInactive);
    res.json({ success: true, data });
  }),
);

router.post(
  '/mappings',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const body = DocIntelligenceApproveMappingSchema.parse(req.body);
    try {
      const data = await serviceOf(req).approveSupplierMapping(actorOf(req), body);
      res.status(201).json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/upload',
  requireAnyPermission([...WRITE_PERMS]),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new ValidationError('No file provided');
    let meta: { revisionOfDocumentId?: string; notes?: string } = {};
    if (req.body?.data) {
      try {
        meta = DocIntelligenceUploadMetaSchema.parse(
          typeof req.body.data === 'string' ? JSON.parse(req.body.data) : req.body.data,
        );
      } catch (err) {
        throw new ValidationError(
          err instanceof Error ? err.message : 'Invalid upload metadata',
        );
      }
    } else if (req.body?.revisionOfDocumentId || req.body?.notes) {
      meta = DocIntelligenceUploadMetaSchema.parse(req.body);
    }

    try {
      const tenantPoolConfig = tenantPoolConfigOf(req);
      const result = await serviceOf(req).intake(req.file, actorOf(req), {
        ...meta,
        tenantPoolConfig,
      });
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      httpError(err);
    }
  }),
);

// --- Retention governance (admin) — registered before '/:id' ---

router.get(
  '/retention/policy',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const data = await serviceOf(req).retentionPolicyView();
    res.json({ success: true, data });
  }),
);

/** Dry run: lists what a purge would do; never deletes. */
router.get(
  '/retention/report',
  requirePermission(GOVERNANCE_WRITE),
  asyncHandler(async (req, res) => {
    const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit ?? undefined);
    const data = await serviceOf(req).runRetentionPurge({
      dryRun: true,
      limit,
      by: actorOf(req).userId,
    });
    res.json({ success: true, data });
  }),
);

router.post(
  '/retention/purge',
  requirePermission(GOVERNANCE_PURGE),
  asyncHandler(async (req, res) => {
    const body = parseBody(DocIntelligencePurgeRunSchema, req.body);
    const actor = actorOf(req);
    try {
      if (body.dryRun) {
        const data = await serviceOf(req).runRetentionPurge({ dryRun: true, limit: body.limit, by: actor.userId });
        res.json({ success: true, data });
        return;
      }
      const data = await serviceOf(req).enqueueRetentionPurge(actor, body.limit, tenantPoolConfigOf(req));
      res.status(202).json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.get(
  '/retention/purge/:jobId',
  requirePermission(GOVERNANCE_PURGE),
  asyncHandler(async (req, res) => {
    const jobId = z.string().min(1).max(200).parse(req.params.jobId);
    try {
      const data = await serviceOf(req).retentionPurgeJob(jobId, tenantPoolConfigOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.get(
  '/:id',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      const data = await serviceOf(req).get(id);
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.get(
  '/:id/file',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      const { document, filePath } = await serviceOf(req).getFile(id, actorOf(req));
      res.setHeader('Content-Type', document.mimeType);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${encodeURIComponent(document.originalName)}"`,
      );
      res.sendFile(filePath);
    } catch (err) {
      httpError(err);
    }
  }),
);

const PdfPageParamSchema = z.object({ page: z.coerce.number().int().min(1).max(40) });

/** A PDF page rendered as the table reader saw it, for drawing source regions on. */
router.get(
  '/:id/page/:page',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const { page } = PdfPageParamSchema.parse(req.params);
    try {
      const png = await serviceOf(req).renderPdfPage(id, page, actorOf(req));
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(png);
    } catch (err) {
      httpError(err);
    }
  }),
);

router.get(
  '/:id/page/:page/text',
  requireAnyPermission([...READ_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const { page } = PdfPageParamSchema.parse(req.params);
    try {
      const data = await serviceOf(req).getPdfPageText(id, page, actorOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/process',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      await serviceOf(req).reprocess(id, actorOf(req));
      // Extraction continues in the background; the screen polls while status is PROCESSING.
      const data = await serviceOf(req).get(id);
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/classify',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const body = DocIntelligenceClassifySchema.parse(req.body);
    try {
      const data = await serviceOf(req).classify(id, body.classification, actorOf(req), body.reason);
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/correct',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const body = DocIntelligenceCorrectionSchema.parse(req.body);
    try {
      const data = await serviceOf(req).correct(
        id,
        body.path,
        body.newValue,
        actorOf(req),
        body.reason,
      );
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/cancel',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const { reason } = parseBody(DocIntelligenceCancelSchema, req.body);
    try {
      const data = await serviceOf(req).cancel(id, actorOf(req), reason);
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/rematch',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      const data = await serviceOf(req).rematch(id, actorOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/match-supplier',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const body = DocIntelligenceMatchSupplierSchema.parse(req.body);
    try {
      const data = await serviceOf(req).selectSupplier(id, body.supplierId, actorOf(req), body.reason);
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/match-line',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const body = DocIntelligenceMatchLineSchema.parse(req.body);
    try {
      const data = await serviceOf(req).selectLineProduct(id, body, actorOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/skip-line',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const body = DocIntelligenceSkipLineSchema.parse(req.body);
    try {
      const data = await serviceOf(req).skipLine(id, body.sourceLineNumber, actorOf(req), body.reason);
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/ready-for-adapter',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      const data = await serviceOf(req).markReadyForAdapter(id, actorOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/prepare-draft-po',
  requireAnyPermission([...DRAFT_PO_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      const data = await serviceOf(req).prepareDraftPurchaseOrder(id, actorOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

router.post(
  '/:id/attach-label',
  requireAnyPermission([...WRITE_PERMS]),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    const sourceLineNumber = z.coerce.number().int().min(1).parse(req.body?.sourceLineNumber);
    if (!req.file?.buffer) {
      throw new ValidationError('Label photograph is required');
    }
    try {
      const data = await serviceOf(req).attachLabelPhoto(
        id,
        sourceLineNumber,
        req.file.buffer,
        req.file.mimetype || 'image/jpeg',
        req.file.originalname || 'label.jpg',
        actorOf(req),
      );
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

/** Draft GR: createGR only. May submit linked DRAFT PO → PENDING. Never finalizeGR. */
router.post(
  '/:id/prepare-draft-gr',
  requireAllPermissions(['purchasing.create', 'purchasing.approve']),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      const data = await serviceOf(req).prepareDraftGoodsReceipt(id, actorOf(req));
      res.json({ success: true, data });
    } catch (err) {
      httpError(err);
    }
  }),
);

// --- Lifecycle governance per document (admin.update) ---

function governanceRoute<T>(
  path: string,
  schema: Parameters<typeof parseBody<T>>[0],
  run: (service: DocumentIntelligenceService, id: string, actor: DocIntelligenceActor, body: T) => Promise<unknown>,
) {
  router.post(
    `/:id/${path}`,
    requirePermission(GOVERNANCE_WRITE),
    asyncHandler(async (req, res) => {
      const { id } = DocIntelligenceIdParamSchema.parse(req.params);
      const body = parseBody(schema, req.body);
      try {
        const data = await run(serviceOf(req), id, actorOf(req), body);
        res.json({ success: true, data });
      } catch (err) {
        httpError(err);
      }
    }),
  );
}

governanceRoute('archive', DocIntelligenceGovernanceReasonSchema, (s, id, actor, b) => s.archive(id, actor, b.reason));
governanceRoute('restore', DocIntelligenceGovernanceReasonSchema, (s, id, actor, b) => s.restore(id, actor, b.reason));
governanceRoute('legal-hold', DocIntelligenceGovernanceReasonSchema, (s, id, actor, b) =>
  s.placeLegalHold(id, actor, b.reason),
);
governanceRoute('legal-hold/release', DocIntelligenceGovernanceReasonSchema, (s, id, actor, b) =>
  s.releaseLegalHold(id, actor, b.reason),
);
governanceRoute('retention/extend', DocIntelligenceRetentionExtendSchema, (s, id, actor, b) =>
  s.extendRetention(id, actor, b.until, b.reason),
);
governanceRoute('duplicate-override', DocIntelligenceDuplicateOverrideSchema, (s, id, actor, b) =>
  s.overrideProbableDuplicate(id, actor, b.otherDocumentId, b.reason),
);

export default router;
