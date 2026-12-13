/**
 * Document Intelligence routes — mounted at /api/document-intelligence.
 * Increment 1–4: intake → match → draft PO → draft GR (no finalizeGR / AP).
 */
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  DocIntelligenceClassifySchema,
  DocIntelligenceCorrectionSchema,
  DocIntelligenceIdParamSchema,
  DocIntelligenceListQuerySchema,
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
import { requireAnyPermission, requireAllPermissions } from '../../rbac/middleware.js';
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
    const query = DocIntelligenceListQuerySchema.parse(req.query);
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
      const tenantPoolConfig = req.tenant
        ? {
            tenantId: req.tenant.id,
            slug: req.tenant.slug,
            databaseName: req.tenant.databaseName,
            databaseHost: req.tenant.databaseHost,
            databasePort: req.tenant.databasePort,
          }
        : undefined;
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

router.post(
  '/:id/process',
  requireAnyPermission([...WRITE_PERMS]),
  asyncHandler(async (req, res) => {
    const { id } = DocIntelligenceIdParamSchema.parse(req.params);
    try {
      await serviceOf(req).reprocess(id, actorOf(req));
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
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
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

export default router;
