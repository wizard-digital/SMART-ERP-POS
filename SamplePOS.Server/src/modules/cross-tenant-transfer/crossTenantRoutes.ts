/**
 * Cross-tenant (partner) transfer routes — mounted at /api/partner-transfers.
 *
 *   identity / keys / partners / policy      system.trading_partners (read: settings.read)
 *   dispatches (sender)                      inventory.transfer.dispatch (read: inventory.read)
 *   imports (receiver)                       inventory.transfer.import / receive / approve
 *   product resolution                       inventory.transfer.resolve_products (+ inventory.create to create)
 *   posting                                  existing POST /api/goods-receipts/:id/finalize (purchasing.post)
 *
 * Controllers only parse, authorize and delegate. All rules live in the services.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  ApproveDiscrepancySchema,
  CancelImportSchema,
  CreateDispatchSchema,
  CreateProductFromLineSchema,
  HoldLineSchema,
  ImportAcknowledgementBodySchema,
  ImportPackageBodySchema,
  MapLineProductSchema,
  PRODUCT_CREATE_POLICIES,
  RegisterTradingPartnerSchema,
  RevokeTradingPartnerSchema,
  RotateTradingPartnerKeySchema,
  SPTX_MAX_PACKAGE_BYTES,
  UpdateTradingPartnerSchema,
  VerifyLineSchema,
  type DispatchStatus,
  type ImportStatus,
  IMPORT_STATUSES,
  DISPATCH_STATUSES,
} from '../../../../shared/cross-tenant-transfer/index.js';
import { WAREHOUSE_TRANSFER_DISPATCH_PERMISSIONS } from '../../../../shared/utils/warehouseRbac.js';
import { authenticate } from '../../middleware/auth.js';
import { getAuditContext } from '../../middleware/auditContext.js';
import { asyncHandler, ValidationError } from '../../middleware/errorHandler.js';
import { getTenantPool } from '../../middleware/tenantMiddleware.js';
import { getAuthorizationService, requireAnyPermission, requirePermission } from '../../rbac/middleware.js';
import { dispatchService } from './dispatchService.js';
import { importService, type ImportActor } from './importService.js';
import { tradingPartnerService, type Actor, type TenantIdentity } from './tradingPartnerService.js';

const router = Router();
router.use(authenticate);

const P = {
  PARTNERS_MANAGE: 'system.trading_partners',
  PARTNERS_READ: ['system.trading_partners', 'settings.read', ...WAREHOUSE_TRANSFER_DISPATCH_PERMISSIONS, 'inventory.transfer.import'],
  // Same gate as the in-house Stock Transfer dispatch: inventory.transfer.dispatch.
  DISPATCH: [...WAREHOUSE_TRANSFER_DISPATCH_PERMISSIONS],
  DISPATCH_READ: ['inventory.read', ...WAREHOUSE_TRANSFER_DISPATCH_PERMISSIONS],
  IMPORT: 'inventory.transfer.import',
  IMPORT_READ: ['inventory.read', 'purchasing.read', 'inventory.transfer.import', 'inventory.transfer.receive', 'inventory.transfer.resolve_products', 'inventory.transfer.approve'],
  RESOLVE: 'inventory.transfer.resolve_products',
  VERIFY: ['inventory.transfer.receive', 'purchasing.update'],
  APPROVE: 'inventory.transfer.approve',
} as const;

const ACTOR_PERMISSION_KEYS = [
  'inventory.transfer.import',
  'inventory.transfer.resolve_products',
  'inventory.transfer.receive',
  'inventory.transfer.approve',
  'inventory.transfer.override',
  'inventory.transfer.dispatch',
  'inventory.create',
  'purchasing.post',
  'system.trading_partners',
] as const;

function tenantIdentity(req: Request): TenantIdentity {
  const t = req.tenant;
  if (!t?.id) {
    throw new ValidationError('Partner transfers require a resolved tenant context (tenant subdomain)');
  }
  return { tenantId: t.id, tenantSlug: t.slug, tenantName: t.name };
}

function actorOf(req: Request): Actor {
  if (!req.user?.id) throw new ValidationError('Authenticated user required');
  return { userId: req.user.id, userRole: req.user.role, audit: getAuditContext(req) };
}

async function importActorOf(req: Request): Promise<ImportActor> {
  const base = actorOf(req);
  const permissions = new Set<string>();
  const authz = getAuthorizationService(req);
  const subject = authz.subjectFromUser(req.user);
  if (subject) {
    for (const key of ACTOR_PERMISSION_KEYS) {
      if (await authz.hasPermission(subject, key)) permissions.add(key);
    }
  }
  return { ...base, permissions };
}

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  return r.data as z.output<S>;
}

function idParam(req: Request, name: string): string {
  const v = req.params[name];
  if (!v || !/^[0-9a-f-]{36}$/i.test(v)) throw new ValidationError(`Invalid ${name}`);
  return v;
}

function assertPackageSize(req: Request): void {
  const len = Number(req.headers['content-length'] ?? 0);
  if (len > SPTX_MAX_PACKAGE_BYTES + 4096) {
    throw new ValidationError(`Package exceeds the ${Math.round(SPTX_MAX_PACKAGE_BYTES / 1024)} KB limit`);
  }
}

// ---------------------------------------------------------------------------
// Identity, keys, policy
// ---------------------------------------------------------------------------

router.get('/identity', requireAnyPermission([...P.PARTNERS_READ]), asyncHandler(async (req: Request, res: Response) => {
  const card = await tradingPartnerService.getIdentityCard(getTenantPool(req), tenantIdentity(req), actorOf(req));
  res.json({ success: true, data: card });
}));

router.get('/signing-keys', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await tradingPartnerService.listSigningKeys(getTenantPool(req)) });
}));

router.post('/signing-keys/rotate', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(1).max(500) }), req.body);
  const key = await tradingPartnerService.rotateSigningKey(getTenantPool(req), tenantIdentity(req), actorOf(req), reason);
  res.status(201).json({ success: true, data: key });
}));

router.get('/policy', requireAnyPermission([...P.PARTNERS_READ, ...P.IMPORT_READ]), asyncHandler(async (req: Request, res: Response) => {
  const policy = await tradingPartnerService.getProductCreatePolicy(getTenantPool(req));
  res.json({ success: true, data: { productCreatePolicy: policy, options: PRODUCT_CREATE_POLICIES } });
}));

router.put('/policy', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  const { productCreatePolicy } = parse(z.object({ productCreatePolicy: z.enum(PRODUCT_CREATE_POLICIES) }), req.body);
  const policy = await tradingPartnerService.setProductCreatePolicy(getTenantPool(req), productCreatePolicy, actorOf(req));
  res.json({ success: true, data: { productCreatePolicy: policy } });
}));

// ---------------------------------------------------------------------------
// Trading partners
// ---------------------------------------------------------------------------

router.get('/partners', requireAnyPermission([...P.PARTNERS_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await tradingPartnerService.list(getTenantPool(req)) });
}));

router.post('/partners', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(RegisterTradingPartnerSchema, req.body);
  const partner = await tradingPartnerService.register(getTenantPool(req), tenantIdentity(req), input, actorOf(req));
  res.status(201).json({ success: true, data: partner });
}));

router.get('/partners/:partnerId', requireAnyPermission([...P.PARTNERS_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await tradingPartnerService.getById(getTenantPool(req), idParam(req, 'partnerId')) });
}));

router.patch('/partners/:partnerId', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  const patch = parse(UpdateTradingPartnerSchema, req.body);
  res.json({ success: true, data: await tradingPartnerService.update(getTenantPool(req), idParam(req, 'partnerId'), patch, actorOf(req)) });
}));

router.post('/partners/:partnerId/rotate-key', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(RotateTradingPartnerKeySchema, req.body);
  res.status(201).json({ success: true, data: await tradingPartnerService.rotateKey(getTenantPool(req), idParam(req, 'partnerId'), input, actorOf(req)) });
}));

router.post('/partners/:partnerId/revoke', requirePermission(P.PARTNERS_MANAGE), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(RevokeTradingPartnerSchema, req.body);
  res.json({ success: true, data: await tradingPartnerService.revoke(getTenantPool(req), idParam(req, 'partnerId'), reason, actorOf(req)) });
}));

// Mappings are shown both in Settings → Trading partners (PARTNERS_READ) and in the receiving workspace (IMPORT_READ).
router.get('/partners/:partnerId/product-mappings', requireAnyPermission([...P.IMPORT_READ, ...P.PARTNERS_READ]), asyncHandler(async (req: Request, res: Response) => {
  const partner = await tradingPartnerService.getById(getTenantPool(req), idParam(req, 'partnerId'));
  res.json({ success: true, data: await importService.listMappings(getTenantPool(req), partner.partnerTenantId) });
}));

// Deactivating a remembered mapping is partner configuration (PARTNERS_MANAGE) or product resolution (RESOLVE).
router.delete('/product-mappings/:mappingId', requireAnyPermission([P.RESOLVE, P.PARTNERS_MANAGE]), asyncHandler(async (req: Request, res: Response) => {
  await importService.deactivateMapping(getTenantPool(req), idParam(req, 'mappingId'), await importActorOf(req));
  res.json({ success: true, data: { deactivated: true } });
}));

// ---------------------------------------------------------------------------
// Sender: dispatches
// ---------------------------------------------------------------------------

router.get('/dispatches', requireAnyPermission([...P.DISPATCH_READ]), asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' && (DISPATCH_STATUSES as readonly string[]).includes(req.query.status) ? (req.query.status as DispatchStatus) : undefined;
  res.json({ success: true, data: await dispatchService.list(getTenantPool(req), { status }) });
}));

router.post('/dispatches', requireAnyPermission([...P.DISPATCH]), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(CreateDispatchSchema, req.body);
  res.status(201).json({ success: true, data: await dispatchService.createDraft(getTenantPool(req), input, actorOf(req)) });
}));

router.get('/dispatches/:dispatchId', requireAnyPermission([...P.DISPATCH_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await dispatchService.getById(getTenantPool(req), idParam(req, 'dispatchId')) });
}));

router.put('/dispatches/:dispatchId', requireAnyPermission([...P.DISPATCH]), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(CreateDispatchSchema, req.body);
  res.json({ success: true, data: await dispatchService.updateDraft(getTenantPool(req), idParam(req, 'dispatchId'), input, actorOf(req)) });
}));

router.post('/dispatches/:dispatchId/dispatch', requireAnyPermission([...P.DISPATCH]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await dispatchService.dispatch(getTenantPool(req), tenantIdentity(req), idParam(req, 'dispatchId'), actorOf(req)) });
}));

router.post('/dispatches/:dispatchId/cancel', requireAnyPermission([...P.DISPATCH, P.APPROVE]), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(CancelImportSchema, req.body);
  res.json({ success: true, data: await dispatchService.cancel(getTenantPool(req), idParam(req, 'dispatchId'), reason, actorOf(req)) });
}));

router.get('/dispatches/:dispatchId/export', requireAnyPermission([...P.DISPATCH]), asyncHandler(async (req: Request, res: Response) => {
  const { fileName, pkg } = await dispatchService.exportPackage(getTenantPool(req), idParam(req, 'dispatchId'), actorOf(req));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('X-Sptx-Filename', fileName);
  res.status(200).send(JSON.stringify(pkg));
}));

router.post('/dispatches/acknowledgements/import', requireAnyPermission([...P.DISPATCH]), asyncHandler(async (req: Request, res: Response) => {
  assertPackageSize(req);
  const { package: pkg } = parse(ImportAcknowledgementBodySchema, req.body);
  res.json({ success: true, data: await dispatchService.importAcknowledgement(getTenantPool(req), tenantIdentity(req), pkg, actorOf(req)) });
}));

// ---------------------------------------------------------------------------
// Receiver: imports
// ---------------------------------------------------------------------------

router.post('/imports/validate', requireAnyPermission([P.IMPORT, ...P.VERIFY]), asyncHandler(async (req: Request, res: Response) => {
  assertPackageSize(req);
  const { package: pkg } = parse(ImportPackageBodySchema, req.body);
  res.json({ success: true, data: await importService.validate(getTenantPool(req), tenantIdentity(req), pkg) });
}));

router.post('/imports', requirePermission(P.IMPORT), asyncHandler(async (req: Request, res: Response) => {
  assertPackageSize(req);
  const body = parse(ImportPackageBodySchema, req.body);
  const result = await importService.importPackage(getTenantPool(req), tenantIdentity(req), body.package, { destinationStoreId: body.destinationStoreId ?? null, fileName: body.fileName ?? null }, await importActorOf(req));
  res.status(result.created ? 201 : 200).json({ success: true, data: result.doc, meta: { created: result.created } });
}));

router.get('/imports', requireAnyPermission([...P.IMPORT_READ]), asyncHandler(async (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' && (IMPORT_STATUSES as readonly string[]).includes(req.query.status) ? (req.query.status as ImportStatus) : undefined;
  res.json({ success: true, data: await importService.list(getTenantPool(req), { status }) });
}));

router.get('/imports/by-goods-receipt/:goodsReceiptId', requireAnyPermission([...P.IMPORT_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await importService.getByGoodsReceiptId(getTenantPool(req), idParam(req, 'goodsReceiptId')) });
}));

router.get('/imports/:importId', requireAnyPermission([...P.IMPORT_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await importService.getById(getTenantPool(req), idParam(req, 'importId')) });
}));

router.get('/imports/:importId/events', requireAnyPermission([...P.IMPORT_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await importService.events(getTenantPool(req), idParam(req, 'importId')) });
}));

router.get('/imports/:importId/reconciliation', requireAnyPermission([...P.IMPORT_READ]), asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: await importService.reconciliation(getTenantPool(req), idParam(req, 'importId')) });
}));

router.post('/imports/:importId/lines/:lineId/map', requirePermission(P.RESOLVE), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(MapLineProductSchema, req.body);
  res.json({ success: true, data: await importService.mapLine(getTenantPool(req), idParam(req, 'importId'), idParam(req, 'lineId'), input, await importActorOf(req)) });
}));

router.post('/imports/:importId/lines/:lineId/create-product', requirePermission(P.RESOLVE), asyncHandler(async (req: Request, res: Response) => {
  const overrides = parse(CreateProductFromLineSchema, req.body ?? {});
  res.status(201).json({ success: true, data: await importService.createProductForLine(getTenantPool(req), idParam(req, 'importId'), idParam(req, 'lineId'), overrides, await importActorOf(req)) });
}));

router.post('/imports/:importId/lines/:lineId/hold', requirePermission(P.RESOLVE), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(HoldLineSchema, req.body);
  res.json({ success: true, data: await importService.holdLine(getTenantPool(req), idParam(req, 'importId'), idParam(req, 'lineId'), reason, await importActorOf(req)) });
}));

router.post('/imports/:importId/lines/:lineId/reject', requirePermission(P.APPROVE), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(HoldLineSchema, req.body);
  res.json({ success: true, data: await importService.rejectLine(getTenantPool(req), idParam(req, 'importId'), idParam(req, 'lineId'), reason, await importActorOf(req)) });
}));

router.post('/imports/:importId/lines/:lineId/verify', requireAnyPermission([...P.VERIFY]), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(VerifyLineSchema, req.body);
  res.json({ success: true, data: await importService.verifyLine(getTenantPool(req), idParam(req, 'importId'), idParam(req, 'lineId'), input, await importActorOf(req)) });
}));

router.post('/imports/:importId/discrepancies/:discrepancyId/decide', requirePermission(P.APPROVE), asyncHandler(async (req: Request, res: Response) => {
  const input = parse(ApproveDiscrepancySchema, req.body);
  res.json({ success: true, data: await importService.decideDiscrepancy(getTenantPool(req), idParam(req, 'importId'), idParam(req, 'discrepancyId'), input, await importActorOf(req)) });
}));

router.post('/imports/:importId/cancel', requirePermission(P.APPROVE), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(CancelImportSchema, req.body);
  res.json({ success: true, data: await importService.cancel(getTenantPool(req), idParam(req, 'importId'), reason, await importActorOf(req), false) });
}));

router.post('/imports/:importId/reject', requirePermission(P.APPROVE), asyncHandler(async (req: Request, res: Response) => {
  const { reason } = parse(CancelImportSchema, req.body);
  res.json({ success: true, data: await importService.cancel(getTenantPool(req), idParam(req, 'importId'), reason, await importActorOf(req), true) });
}));

router.get('/imports/:importId/acknowledgement', requireAnyPermission([...P.VERIFY, P.IMPORT]), asyncHandler(async (req: Request, res: Response) => {
  const { fileName, pkg } = await importService.buildAcknowledgement(getTenantPool(req), tenantIdentity(req), idParam(req, 'importId'), await importActorOf(req));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('X-Sptx-Filename', fileName);
  res.status(200).send(JSON.stringify(pkg));
}));

export default router;
