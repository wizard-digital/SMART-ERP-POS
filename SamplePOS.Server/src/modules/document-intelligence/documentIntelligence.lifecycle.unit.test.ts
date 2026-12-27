/**
 * Document Intelligence lifecycle & retention governance:
 * ACTIVE → CANCELLED → ARCHIVED → (restore → CANCELLED) → PURGED, legal hold, retention,
 * duplicates across stages, and purge safety (claims, shared files, retries, races).
 *
 * The in-memory repository mirrors the conditional SQL in documentIntelligenceRepository
 * (claimPurge / updateMetadataUnlessPurging / completePurge) — the real SQL is proven in
 * documentIntelligence.lifecycle.pg.test.ts.
 */
import { docIntFieldReviews } from '../../../../shared/domain/documentIntelligenceFieldReview.js';
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

const logAction = jest.fn(async () => undefined);
let today = '2026-12-18';

type StoredDoc = {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  path: string;
  uploadedAt: string;
  entityType: string;
  metadata: Record<string, unknown>;
};
const store = new Map<string, StoredDoc>();
const deps = new Map<string, string[]>();
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docint-lifecycle-'));
let policyOverride: Record<string, unknown> | null = null;

const updateDocumentMetadata = jest.fn(async (id: string, metadata: Record<string, unknown>) => {
  const doc = store.get(id);
  if (doc) store.set(id, { ...doc, metadata: structuredClone(metadata) });
});

jest.unstable_mockModule('../documents/documentService.js', () => ({
  DocumentService: class {
    updateDocumentMetadata = updateDocumentMetadata;
    getUploadDir = () => uploadDir;
  },
}));
jest.unstable_mockModule('../audit/auditService.js', () => ({ logAction }));
// Governance never creates purchasing records; the adapters are stubbed so any call would show.
const createPO = jest.fn();
const createGR = jest.fn();
jest.unstable_mockModule('../purchase-orders/purchaseOrderService.js', () => ({
  purchaseOrderService: { createPO, submitPO: jest.fn() },
}));
jest.unstable_mockModule('../purchase-orders/purchaseOrderRepository.js', () => ({
  purchaseOrderRepository: { getPOById: jest.fn(async () => null), findOpenPoByNoteContains: jest.fn(async () => null) },
}));
jest.unstable_mockModule('../goods-receipts/goodsReceiptService.js', () => ({
  goodsReceiptService: { createGR },
}));
jest.unstable_mockModule('../goods-receipts/goodsReceiptRepository.js', () => ({
  goodsReceiptRepository: { findDraftGRByPurchaseOrderId: jest.fn(async () => null) },
}));
jest.unstable_mockModule('../../utils/dateRange.js', () => ({
  BUSINESS_TIMEZONE: 'Africa/Kampala',
  getBusinessDate: () => today,
  getBusinessYear: () => Number(today.slice(0, 4)),
  getBusinessMonth: () => Number(today.slice(5, 7)),
  getBusinessDay: () => Number(today.slice(8, 10)),
}));

const { DocumentIntelligenceService } = await import('./documentIntelligenceService.js');
const { createInitialDocIntelligenceState } = await import('../../../../shared/domain/documentIntelligenceSsot.js');
const { docIntelligenceWorkbench } = await import('../../../../shared/domain/documentIntelligenceWorkflowSsot.js');
const lifecycle = await import('../../../../shared/domain/documentIntelligenceLifecycleSsot.js');
const zod = await import('../../../../shared/zod/documentIntelligence.js');

const ADMIN = '11111111-1111-1111-1111-111111111111';
const actor = { userId: ADMIN, audit: { userId: ADMIN } };

const di = (d: StoredDoc) => (d.metadata as { docIntelligence: Record<string, any> }).docIntelligence;
const stateOf = (id: string) => di(store.get(id)!);
const lc = (id: string) => (stateOf(id).lifecycle ?? {}) as Record<string, any>;

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    ...createInitialDocIntelligenceState({
      contentHash: 'hash-a',
      detectedMimeType: 'application/pdf',
      originalFilename: 'invoice.pdf',
    }),
    status: 'NEEDS_REVIEW',
    classification: 'SUPPLIER_TAX_INVOICE',
    extraction: {
      providerId: 't',
      extractedAt: '2026-03-10T00:00:00.000Z',
      warnings: [],
      header: {
        externalDocumentNumber: 'INV-100',
        supplierName: 'Pharma Ltd',
        documentDate: '2026-03-10',
        currency: 'UGX',
        total: 13500,
      },
      lines: [],
    },
    matching: {
      matchedAt: '2026-03-10T00:00:00.000Z',
      supplier: { status: 'MATCHED_MANUAL', supplierId: 'sup-1', matchedOn: 'MANUAL', reason: null, candidates: [] },
      lines: [],
    },
    linkedBusiness: null,
    ...overrides,
  };
}

function put(id: string, state: Record<string, unknown>, opts: { file?: string; uploadedAt?: string } = {}) {
  const rel = opts.file ?? `${id}.pdf`;
  const abs = path.join(uploadDir, rel);
  if (!fs.existsSync(abs)) fs.writeFileSync(abs, `file ${rel}`);
  store.set(id, {
    id,
    originalName: `${id}.pdf`,
    mimeType: 'application/pdf',
    size: 10,
    path: rel,
    uploadedAt: opts.uploadedAt ?? '2026-03-10T08:00:00.000Z',
    entityType: 'DOC_INTELLIGENCE',
    metadata: { docIntelligence: structuredClone(state) },
  });
}

const purgeObj = (d: StoredDoc) => di(d).lifecycle?.purge;
const isObj = (v: unknown) => v != null && typeof v === 'object';

function makeService() {
  return makeHarnessService();
}

function makeHarnessService() {
  const svc = new DocumentIntelligenceService({} as never);
  const docNoKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  (svc as unknown as { repo: unknown }).repo = {
    findById: async (id: string) => structuredClone(store.get(id) ?? null),
    findByContentHash: async (hash: string, excludeId?: string) =>
      [...store.values()].filter((d) => d.id !== excludeId && di(d).contentHash === hash).map((d) => structuredClone(d)),
    findSameDocumentNumber: async (docNo: string, excludeId: string) =>
      [...store.values()]
        .filter((d) => {
          const n = di(d).extraction?.header?.externalDocumentNumber ?? purgeObj(d)?.evidence?.identity?.documentNumber;
          return d.id !== excludeId && n && docNoKey(String(n)) === docNoKey(docNo);
        })
        .map((d) => structuredClone(d)),
    findGoodsReceiptStatus: async () => null,
    findPurchaseOrderStatus: async () => null,
    updateMetadataIfUnchanged: async (id: string, expected: Record<string, unknown>, metadata: Record<string, unknown>) => {
      const doc = store.get(id);
      if (!doc || JSON.stringify(doc.metadata) !== JSON.stringify(expected)) return false;
      store.set(id, { ...doc, metadata: structuredClone(metadata) });
      return true;
    },
    findRetentionPolicyOverride: async () => policyOverride,
    findBusinessDependencies: async (id: string) => deps.get(id) ?? [],
    findOtherFileReferences: async (p: string, excludeId: string) =>
      [...store.values()].filter((d) => d.path === p && d.id !== excludeId).map((d) => d.id),
    findArchivedNotPurged: async (limit: number) =>
      [...store.values()]
        .filter((d) => isObj(di(d).lifecycle?.archive) && purgeObj(d)?.status !== 'COMPLETED')
        .slice(0, limit)
        .map((d) => structuredClone(d)),
    // --- conditional writes: same predicates as the SQL ---
    claimPurge: async (id: string, claim: Record<string, unknown>, claimId: string) => {
      const d = store.get(id);
      if (!d) return false;
      const l = di(d).lifecycle ?? {};
      const p = l.purge;
      const ok =
        isObj(l.archive) &&
        !isObj(l.legalHold) &&
        (!isObj(p) || (p.status === 'IN_PROGRESS' && p.claimId === claimId));
      if (!ok) return false;
      di(d).lifecycle = { ...l, purge: structuredClone(claim) };
      return true;
    },
    updateMetadataUnlessPurging: async (id: string, metadata: Record<string, unknown>) => {
      const d = store.get(id);
      if (!d || isObj(di(d).lifecycle?.purge)) return false;
      store.set(id, { ...d, metadata: structuredClone(metadata) });
      return true;
    },
    completePurge: async (id: string, metadata: Record<string, unknown>, claimId: string) => {
      const d = store.get(id);
      const p = d ? purgeObj(d) : null;
      if (!d || p?.status !== 'IN_PROGRESS' || p.claimId !== claimId) return false;
      store.set(id, { ...d, metadata: structuredClone(metadata) });
      return true;
    },
  };
  return svc;
}

beforeEach(() => {
  store.clear();
  deps.clear();
  policyOverride = null;
  today = '2026-12-18';
  logAction.mockClear();
  updateDocumentMetadata.mockClear();
});

afterEach(() => {
  expect(createPO).not.toHaveBeenCalled();
  expect(createGR).not.toHaveBeenCalled();
});

afterAll(() => fs.rmSync(uploadDir, { recursive: true, force: true }));

describe('lifecycle: cancel → archive → restore', () => {
  it('cancel records the reason, an event and the CANCELLED stage; cancelled is closed for editing', async () => {
    put('d1', makeState());
    const svc = makeService();
    const res = await svc.cancel('d1', actor as never, '  Wrong supplier file  ');
    expect(res.state?.status).toBe('CANCELLED');
    expect(lc('d1').cancellation).toMatchObject({ by: ADMIN, reason: 'Wrong supplier file' });
    expect(lc('d1').events).toHaveLength(1);
    expect(lc('d1').events[0]).toMatchObject({ action: 'CANCEL', fromStage: 'ACTIVE', toStage: 'CANCELLED' });
    expect(res.governance?.stage).toBe('CANCELLED');
    const wb = docIntelligenceWorkbench(res.state as never);
    for (const gate of Object.values(wb.actions)) {
      expect(gate.allowed).toBe(false);
      expect(gate.reason).toBe('Cancelled — the document is read-only.');
    }
    await expect(svc.correct('d1', 'header.total', 1, actor as never)).rejects.toMatchObject({
      statusCode: 409,
      message: 'Cancelled — the document is read-only.',
    });
    await expect(svc.cancel('d1', actor as never, 'again please')).rejects.toMatchObject({ statusCode: 409 });
    expect(lc('d1').events).toHaveLength(1);
  });

  it('archive keeps the status, records previous status, and makes the document read-only', async () => {
    put('d1', makeState());
    const svc = makeService();
    await svc.cancel('d1', actor as never, 'not needed');
    const res = await svc.archive('d1', actor as never, 'Clean up cancelled uploads');
    expect(stateOf('d1').status).toBe('CANCELLED');
    expect(lc('d1').archive).toMatchObject({ previousStatus: 'CANCELLED', reason: 'Clean up cancelled uploads', archivedBy: ADMIN });
    expect(res.governance?.stage).toBe('ARCHIVED');
    expect(res.governance?.gates.restore.allowed).toBe(true);
    expect(res.governance?.gates.archive.allowed).toBe(false);
    const wb = docIntelligenceWorkbench(res.state as never);
    for (const gate of Object.values(wb.actions)) {
      expect(gate.allowed).toBe(false);
      expect(gate.reason).toMatch(/Archived — read-only/);
    }
    await expect(svc.correct('d1', 'header.total', 1, actor as never)).rejects.toMatchObject({ statusCode: 409 });
    await expect(svc.cancel('d1', actor as never, 'cancel archived')).rejects.toMatchObject({ statusCode: 409 });
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'ARCHIVE', newValues: expect.objectContaining({ lifecycleAction: 'ARCHIVE' }) }),
      expect.anything(),
    );
  });

  it('restore returns to CANCELLED (never ACTIVE), keeps the cancellation reason, and cycles stay stable', async () => {
    put('d1', makeState());
    const svc = makeService();
    await svc.cancel('d1', actor as never, 'duplicate scan');
    for (let i = 0; i < 2; i++) {
      await svc.archive('d1', actor as never, `archive round ${i}`);
      const res = await svc.restore('d1', actor as never, `restore round ${i}`);
      expect(res.state?.status).toBe('CANCELLED');
      expect(res.governance?.stage).toBe('CANCELLED');
      expect(lc('d1').archive).toBeNull();
    }
    expect(lc('d1').cancellation.reason).toBe('duplicate scan');
    expect(lc('d1').archiveHistory).toHaveLength(2);
    expect(lc('d1').archiveHistory[1]).toMatchObject({ restoreReason: 'restore round 1', previousStatus: 'CANCELLED' });
    expect(lc('d1').events.map((e: { action: string }) => e.action)).toEqual([
      'CANCEL',
      'ARCHIVE',
      'RESTORE',
      'ARCHIVE',
      'RESTORE',
    ]);
    expect(stateOf('d1').statusHistory.filter((h: { to: string }) => h.to === 'CANCELLED')).toHaveLength(1);
    await expect(svc.restore('d1', actor as never, 'restore not archived')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('a failed upload archives and restores back to FAILED', async () => {
    put('d1', makeState({ status: 'FAILED', extraction: null, failureReason: 'unreadable' }));
    const svc = makeService();
    await svc.archive('d1', actor as never, 'Unreadable photo');
    expect((await svc.restore('d1', actor as never, 'Restore for review')).state?.status).toBe('FAILED');
  });

  it('archive is refused for active, received, linked or dependent documents — with the reason', async () => {
    const svc = makeService();
    put('active', makeState());
    await expect(svc.archive('active', actor as never, 'tidy up')).rejects.toThrow(/Only cancelled or failed/);
    put('received', makeState({ status: 'COMMITTED', linkedBusiness: { purchaseOrderId: 'po', goodsReceiptId: 'gr' } }));
    await expect(svc.archive('received', actor as never, 'tidy up')).rejects.toThrow(/Goods were received/);
    put('dep', makeState({ status: 'CANCELLED' }));
    deps.set('dep', ['Linked to purchase order PO-2026-0009 (DRAFT).']);
    await expect(svc.archive('dep', actor as never, 'tidy up')).rejects.toThrow(/PO-2026-0009/);
    expect(lc('dep').archive ?? null).toBeNull();
  });

  it('reasons are mandatory at the API boundary (cancel, archive, restore, hold, override, extend)', () => {
    expect(() => zod.DocIntelligenceCancelSchema.parse({})).toThrow();
    expect(() => zod.DocIntelligenceGovernanceReasonSchema.parse({ reason: '   ok  ' })).toThrow();
    expect(zod.DocIntelligenceGovernanceReasonSchema.parse({ reason: '  valid reason ' }).reason).toBe('valid reason');
    expect(() => zod.DocIntelligenceRetentionExtendSchema.parse({ reason: 'keep longer', until: '31/12/2030' })).toThrow();
    expect(() => zod.DocIntelligenceDuplicateOverrideSchema.parse({ reason: 'different', otherDocumentId: 'x' })).toThrow();
    expect(zod.DocIntelligencePurgeRunSchema.parse({})).toEqual({ dryRun: true, limit: 100 });
  });
});

describe('retention policy (Uganda baseline, tenant may only lengthen)', () => {
  const policy = lifecycle.resolveDocIntRetentionPolicy(null).policy;
  const base = {
    policy,
    uploadedAt: '2026-03-10T08:00:00Z',
    identicalOriginalRetained: false,
    today: '2026-12-18',
    timeZone: 'Africa/Kampala',
  };

  it('tax period edges: June 30 closes a year, July 1 opens the next (5 full years after period end)', () => {
    const cases: Array<[string, string]> = [
      ['2026-06-30', '2031-06-30'],
      ['2026-07-01', '2032-06-30'],
      ['2025-12-31', '2031-06-30'],
      ['2026-01-01', '2031-06-30'],
      ['2028-02-29', '2033-06-30'],
    ];
    for (const [documentDate, expected] of cases) {
      const s = makeState({ status: 'CANCELLED' });
      (s.extraction as any).header.documentDate = documentDate;
      expect([documentDate, lifecycle.docIntRetentionStatus(s as never, base).expiresOn]).toEqual([documentDate, expected]);
    }
  });

  it('expiry day itself is still retained; eligible only from the next business day', () => {
    const failedOn = (at: string) =>
      makeState({ status: 'FAILED', extraction: null, statusHistory: [{ from: 'PROCESSING', to: 'FAILED', at, by: null }] });
    const s = failedOn('2026-09-01T09:00:00Z');
    expect(lifecycle.docIntRetentionStatus(s as never, { ...base, today: '2026-11-29' }).expired).toBe(false);
    expect(lifecycle.docIntRetentionStatus(s as never, { ...base, today: '2026-11-30' })).toMatchObject({ expiresOn: '2026-11-30', expired: false });
    expect(lifecycle.docIntRetentionStatus(s as never, { ...base, today: '2026-12-01' }).expired).toBe(true);
    // 90 days across a leap February: 2027-12-15 + 90 = 2028-03-14.
    expect(lifecycle.docIntRetentionStatus(failedOn('2027-12-15T09:00:00Z') as never, base).expiresOn).toBe('2028-03-14');
  });

  it('never purgeable before a full 90 days, whatever hour the failure happened (business time zone)', () => {
    const DAY = 86_400_000;
    for (let h = 0; h < 48; h++) {
      const failedAt = new Date(Date.UTC(2026, 8, 1, h, 30)).toISOString();
      const s = makeState({ status: 'FAILED', extraction: null, statusHistory: [{ from: 'PROCESSING', to: 'FAILED', at: failedAt, by: null }] });
      const { expiresOn } = lifecycle.docIntRetentionStatus(s as never, base);
      // Purge becomes possible when the Kampala business date first passes expiresOn (UTC+3, no DST).
      const next = new Date(`${expiresOn}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const eligibleAt = Date.parse(`${next.toISOString().slice(0, 10)}T00:00:00+03:00`);
      const elapsed = eligibleAt - Date.parse(failedAt);
      expect({ failedAt, ok: elapsed >= 90 * DAY && elapsed <= 91 * DAY }).toEqual({ failedAt, ok: true });
    }
  });

  it('tax records: 5 years after the July–June tax period ends', () => {
    const march = lifecycle.docIntRetentionStatus(makeState({ status: 'CANCELLED' }) as never, base);
    expect(march).toMatchObject({ category: 'TAX_RECORD', expiresOn: '2031-06-30', expired: false });
    const aug = makeState({ status: 'CANCELLED' });
    (aug.extraction as any).header.documentDate = '2026-08-01';
    expect(lifecycle.docIntRetentionStatus(aug as never, base).expiresOn).toBe('2032-06-30');
  });

  it('failed non-business uploads: 90 days after failure; accidental duplicates: 90 days after cancel', () => {
    const failed = makeState({
      status: 'FAILED',
      extraction: null,
      statusHistory: [{ from: 'PROCESSING', to: 'FAILED', at: '2026-09-01T00:00:00Z', by: null }],
    });
    expect(lifecycle.docIntRetentionStatus(failed as never, base)).toMatchObject({
      category: 'FAILED_NON_BUSINESS',
      expiresOn: '2026-11-30',
      expired: true,
    });
    const dup = makeState({
      status: 'CANCELLED',
      physicalDuplicateOfDocumentId: 'orig',
      lifecycle: { cancellation: { at: '2026-10-01T00:00:00Z', by: ADMIN, reason: 'dup' } },
    });
    expect(lifecycle.docIntRetentionStatus(dup as never, { ...base, identicalOriginalRetained: true })).toMatchObject({
      category: 'ACCIDENTAL_DUPLICATE',
      expiresOn: '2026-12-30',
    });
    // Original no longer retained → this copy is the record: tax retention applies.
    expect(lifecycle.docIntRetentionStatus(dup as never, base).category).toBe('TAX_RECORD');
  });

  it('tenant override shorter than the baseline is ignored with a warning; longer is applied', () => {
    const r = lifecycle.resolveDocIntRetentionPolicy({ failedNonBusinessDays: 30, taxRecordYearsAfterPeriod: 7 });
    expect(r.policy.failedNonBusinessDays).toBe(90);
    expect(r.policy.taxRecordYearsAfterPeriod).toBe(7);
    expect(r.warnings.join(' ')).toMatch(/shorter than the UG minimum 90/);
  });

  it('linked business records never expire from Document Intelligence', () => {
    const linked = makeState({ status: 'CANCELLED', linkedBusiness: { purchaseOrderId: 'po' } });
    expect(lifecycle.docIntRetentionStatus(linked as never, base)).toMatchObject({
      category: 'LINKED_BUSINESS',
      expiresOn: null,
      expired: false,
    });
  });

  it('retention extension only lengthens', async () => {
    put('d1', makeState({ status: 'CANCELLED' }));
    const svc = makeService();
    await expect(svc.extendRetention('d1', actor as never, '2030-01-01', 'audit request')).rejects.toThrow(
      /already runs until 2031-06-30/,
    );
    const res = await svc.extendRetention('d1', actor as never, '2035-06-30', 'URA audit');
    expect(res.governance?.retention.expiresOn).toBe('2035-06-30');
    expect(lc('d1').events.at(-1)).toMatchObject({ action: 'RETENTION_EXTENDED', detail: { until: '2035-06-30', previousExpiry: '2031-06-30' } });
  });
});

describe('legal hold and purge', () => {
  async function archivedCancelled(svc: InstanceType<typeof DocumentIntelligenceService>, id: string, file?: string) {
    put(id, makeState({ status: 'CANCELLED', contentHash: `hash-${id}` }), { file });
    await svc.archive(id, actor as never, 'archive for retention');
  }

  it('dry run never changes anything; purge before expiry is blocked with the date', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    const before = structuredClone(store.get('d1'));
    const dry = await svc.runRetentionPurge({ dryRun: true, limit: 10, by: ADMIN });
    expect(dry.items[0]).toMatchObject({ outcome: 'BLOCKED', blockers: ['Retention runs until 2031-06-30.'] });
    const real = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(real.purged).toBe(0);
    expect(store.get('d1')).toEqual(before);
    expect(fs.existsSync(path.join(uploadDir, 'd1.pdf'))).toBe(true);
  });

  it('after expiry: file destroyed, content stripped, evidence + history kept; re-run is idempotent', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    today = '2031-07-01';
    const dry = await svc.runRetentionPurge({ dryRun: true, limit: 10, by: ADMIN });
    expect(dry.items[0]).toMatchObject({ outcome: 'ELIGIBLE', fileWouldBeRemoved: true });
    expect(fs.existsSync(path.join(uploadDir, 'd1.pdf'))).toBe(true);

    const run = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(run).toMatchObject({ purged: 1, failed: 0 });
    expect(fs.existsSync(path.join(uploadDir, 'd1.pdf'))).toBe(false);
    const s = stateOf('d1');
    expect(s.extraction).toBeNull();
    expect(s.matching).toBeNull();
    expect(s.status).toBe('CANCELLED');
    expect(s.statusHistory.length).toBeGreaterThan(0);
    expect(s.lifecycle.purge).toMatchObject({
      status: 'COMPLETED',
      fileRemoved: true,
      evidence: {
        contentHash: 'hash-d1',
        retentionCategory: 'TAX_RECORD',
        retentionExpiredOn: '2031-06-30',
        identity: { supplierId: 'sup-1', documentNumber: 'INV-100', total: 13500 },
      },
    });
    expect(s.lifecycle.events.map((e: { action: string }) => e.action)).toEqual(['ARCHIVE', 'PURGED']);
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'DELETE', newValues: expect.objectContaining({ lifecycleAction: 'PURGED', contentHash: 'hash-d1' }) }),
      expect.anything(),
    );

    const snapshot = structuredClone(store.get('d1'));
    const again = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(again.examined).toBe(0);
    expect(store.get('d1')).toEqual(snapshot);

    const view = await svc.get('d1');
    expect(view.governance?.stage).toBe('PURGED');
    expect(view.governance?.gates.restore.allowed).toBe(false);
    await expect(svc.getFile('d1', actor as never)).rejects.toMatchObject({ statusCode: 410 });
    await expect(svc.restore('d1', actor as never, 'bring it back')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('legal hold blocks purge until released (with reasons recorded)', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    await svc.placeLegalHold('d1', actor as never, 'Supplier dispute 2031-14');
    today = '2032-01-01';
    const blocked = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(blocked.items[0]?.outcome).toBe('BLOCKED');
    expect(blocked.items[0]?.blockers.join(' ')).toMatch(/Legal hold since .*Supplier dispute/);
    expect(fs.existsSync(path.join(uploadDir, 'd1.pdf'))).toBe(true);
    await svc.releaseLegalHold('d1', actor as never, 'Dispute settled');
    expect(lc('d1').legalHoldHistory[0]).toMatchObject({ reason: 'Supplier dispute 2031-14', releaseReason: 'Dispute settled' });
    expect((await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN })).purged).toBe(1);
  });

  it('a live dependency found at purge time blocks it', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    today = '2032-01-01';
    deps.set('d1', ['Accounting journal JE-9 (GOODS_RECEIPT) references the linked purchase order or goods receipt.']);
    const res = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(res.items[0]).toMatchObject({ outcome: 'BLOCKED' });
    expect(res.items[0]?.blockers.join(' ')).toMatch(/JE-9/);
  });

  it('a file shared with another record is kept; the purge records who still uses it', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1', 'shared.pdf');
    put('other', makeState({ contentHash: 'hash-other' }), { file: 'shared.pdf' });
    today = '2032-01-01';
    const res = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(res.items[0]).toMatchObject({ outcome: 'PURGED', fileRemoved: false, fileSharedWith: ['other'] });
    expect(fs.existsSync(path.join(uploadDir, 'shared.pdf'))).toBe(true);
  });

  it('a path that escapes the storage folder is never deleted', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    store.get('d1')!.path = '../../outside.pdf';
    today = '2032-01-01';
    const res = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(res.items[0]?.outcome).toBe('BLOCKED');
    expect(res.items[0]?.blockers.join(' ')).toMatch(/storage jail/);
  });

  it('restore / hold cannot slip in while a purge holds the claim; a stale claim is resumed by retry', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    today = '2032-01-01';
    // Simulate a run that claimed and removed the file, then crashed before completing.
    const repo = (svc as unknown as { repo: Record<string, any> }).repo;
    const realComplete = repo.completePurge;
    repo.completePurge = async () => {
      throw new Error('crash after unlink');
    };
    const crashed = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(crashed.failed).toBe(1);
    expect(lc('d1').purge.status).toBe('IN_PROGRESS');
    expect(fs.existsSync(path.join(uploadDir, 'd1.pdf'))).toBe(false);

    await expect(svc.restore('d1', actor as never, 'restore during purge')).rejects.toMatchObject({ statusCode: 409 });
    await expect(svc.placeLegalHold('d1', actor as never, 'late hold attempt')).rejects.toMatchObject({ statusCode: 409 });
    expect(lc('d1').archive).toBeTruthy();

    repo.completePurge = realComplete;
    const retry = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(retry).toMatchObject({ purged: 1, failed: 0 });
    expect(lc('d1').purge).toMatchObject({ status: 'COMPLETED', fileRemoved: true });
  });

  it('two purge runs at once purge the document exactly once', async () => {
    const svcA = makeService();
    const svcB = makeService();
    await archivedCancelled(svcA, 'd1');
    today = '2032-01-01';
    const [a, b] = await Promise.all([
      svcA.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN }),
      svcB.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN }),
    ]);
    expect(a.purged + b.purged).toBe(1);
    expect(a.failed + b.failed).toBe(0);
    expect(lc('d1').events.filter((e: { action: string }) => e.action === 'PURGED')).toHaveLength(1);
  });

  it('restore that wins the race makes the purge claim fail (no file removed)', async () => {
    const svc = makeService();
    await archivedCancelled(svc, 'd1');
    today = '2032-01-01';
    const repo = (svc as unknown as { repo: Record<string, any> }).repo;
    const realClaim = repo.claimPurge;
    repo.claimPurge = async (...args: unknown[]) => {
      // Another process restores between the eligibility read and the claim.
      const d = store.get('d1')!;
      di(d).lifecycle = { ...di(d).lifecycle, archive: null };
      return realClaim(...args);
    };
    const res = await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    expect(res.items[0]?.outcome).toBe('SKIPPED');
    expect(fs.existsSync(path.join(uploadDir, 'd1.pdf'))).toBe(true);
    expect(lc('d1').purge ?? null).toBeNull();
  });
});

describe('duplicates across lifecycle stages', () => {
  it('cancelled and archived originals warn but do not block a legitimate re-upload', async () => {
    const svc = makeService();
    put('cancelled', makeState({ status: 'CANCELLED' }));
    put('archived', makeState({ status: 'CANCELLED', contentHash: 'hash-b' }));
    await svc.archive('archived', actor as never, 'archive old');
    put('new', makeState({ contentHash: 'hash-a' }));
    const res = await svc.get('new');
    expect(res.state?.reuseBlock ?? null).toBeNull();
    const kinds = Object.fromEntries((res.state?.duplicateMatches ?? []).map((m) => [m.otherDocumentId, m]));
    expect(kinds.cancelled).toMatchObject({ kind: 'EXACT_FILE', otherStage: 'CANCELLED', otherInUse: false });
    expect(kinds.archived).toMatchObject({ kind: 'CONFIRMED_INVOICE', otherStage: 'ARCHIVED' });
    expect(docIntelligenceWorkbench(res.state as never).actions.correctFields.allowed).toBe(true);
  });

  it('purged evidence still identifies the invoice', async () => {
    const svc = makeService();
    put('old', makeState({ status: 'CANCELLED', contentHash: 'hash-old' }));
    await svc.archive('old', actor as never, 'archive old');
    today = '2032-01-01';
    await svc.runRetentionPurge({ dryRun: false, limit: 10, by: ADMIN });
    put('new', makeState({ contentHash: 'hash-new' }));
    const res = await svc.get('new');
    expect(res.state?.duplicateMatches).toEqual([
      expect.objectContaining({ otherDocumentId: 'old', kind: 'CONFIRMED_INVOICE', otherStage: 'PURGED' }),
    ]);
  });

  it('exact copy of an upload in use is hard-blocked and cannot be overridden', async () => {
    const svc = makeService();
    put('used', makeState({ linkedBusiness: { purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-1' } }));
    put('copy', makeState());
    const res = await svc.get('copy');
    expect(res.state?.reuseBlock).toMatchObject({ otherDocumentId: 'used', match: 'SAME_FILE' });
    await expect(svc.overrideProbableDuplicate('copy', actor as never, 'used', 'it is different')).rejects.toThrow(
      /cannot be overridden/,
    );
  });

  it('probable same invoice (different total) blocks until an administrator confirms; override is recorded', async () => {
    const svc = makeService();
    put('used', makeState({ linkedBusiness: { purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-1' } }));
    const other = makeState({ contentHash: 'hash-z' });
    (other.extraction as any).header.total = 99000;
    put('maybe', other);
    const first = await svc.get('maybe');
    expect(first.state?.reuseBlock).toMatchObject({ match: 'PROBABLE_INVOICE', differences: ['total'] });
    const blockedWb = docIntelligenceWorkbench(first.state as never);
    expect(blockedWb.actions.correctFields.allowed).toBe(false);
    expect(blockedWb.actions.correctFields.reason).toMatch(/administrator must confirm/i);

    await expect(svc.overrideProbableDuplicate('maybe', actor as never, 'someone-else', 'different')).rejects.toThrow(
      /not currently blocking/,
    );
    const res = await svc.overrideProbableDuplicate('maybe', actor as never, 'used', 'Credit note re-issued with new total');
    expect(res.state?.reuseBlock ?? null).toBeNull();
    expect(res.state?.duplicateOverride).toMatchObject({ otherDocumentId: 'used', by: ADMIN });
    expect(res.state?.duplicateMatches?.[0]).toMatchObject({ kind: 'PROBABLE_INVOICE' });
    expect(docIntelligenceWorkbench(res.state as never).actions.correctFields.allowed).toBe(true);
    for (let i = 0; i < 2; i++) expect((await svc.get('maybe')).state?.reuseBlock ?? null).toBeNull();
  });

  it('same invoice number from a different supplier (on paper and confirmed) is not a duplicate', async () => {
    const svc = makeService();
    put('used', makeState({ linkedBusiness: { purchaseOrderId: 'po-1' } }));
    const other = makeState({ contentHash: 'hash-z' });
    (other.matching as any).supplier.supplierId = 'sup-2';
    // Same paper supplier with a different match is a probable duplicate (reuseGuard suite).
    (other.extraction as any).header.supplierName = 'Mukwano Distributors';
    put('other', other);
    const res = await svc.get('other');
    expect(res.state?.duplicateMatches ?? []).toEqual([]);
    expect(res.state?.reuseBlock ?? null).toBeNull();
  });
});

describe('linked goods receipt read live', () => {
  const linked = {
    purchaseOrderId: 'po-1',
    purchaseOrderNumber: 'PO-1',
    goodsReceiptId: 'gr-1',
    goodsReceiptNumber: 'GR-0025',
    grPreparedAt: '2026-12-18T08:00:00.000Z',
    grPreparedBy: ADMIN,
  };
  const serviceWithGr = (grStatus: string) => {
    const svc = makeService();
    const repo = (svc as unknown as { repo: Record<string, unknown> }).repo;
    repo.findGoodsReceiptStatus = async () => ({ status: grStatus, receiptNumber: 'GR-0025' });
    repo.findPurchaseOrderStatus = async () => ({ status: 'PENDING', orderNumber: 'PO-1' });
    return svc;
  };

  it('a cancelled draft receipt is released; the PO link stays and repeated opens are stable', async () => {
    put('d1', makeState({ status: 'READY_FOR_ADAPTER', linkedBusiness: linked }));
    const svc = serviceWithGr('CANCELLED');
    const res = await svc.get('d1');
    expect(res.state?.status).toBe('READY_FOR_ADAPTER');
    expect(stateOf('d1').linkedBusiness).toEqual({ purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-1' });
    const stored = JSON.stringify(store.get('d1')!.metadata);
    await svc.get('d1');
    await svc.get('d1');
    expect(JSON.stringify(store.get('d1')!.metadata)).toBe(stored);
  });

  it('a draft receipt still open keeps its link', async () => {
    put('d1', makeState({ status: 'READY_FOR_ADAPTER', linkedBusiness: linked }));
    await serviceWithGr('DRAFT').get('d1');
    expect(stateOf('d1').linkedBusiness).toEqual(linked);
  });
});

describe('product-region rule changes and evidence behind a PO', () => {
  const withFooter = (linkedBusiness: Record<string, unknown> | null) => {
    const s = makeState({ status: 'READY_FOR_ADAPTER', linkedBusiness });
    (s.extraction as any).lines = [
      { sourceLineNumber: 1, description: 'Dynapar Tabs', quantity: 2, unitPrice: 6750, lineTotal: 13500 },
      { sourceLineNumber: 2, description: 'shillings and seventy-five cents only VAT VAT', quantity: null, unitPrice: 1, lineTotal: 1 },
    ];
    (s.extraction as any).productRegion = { revision: 1, at: '2026-12-01T00:00:00.000Z' };
    return s;
  };

  it('an upload already on a PO keeps its stored extraction untouched', async () => {
    put('d1', withFooter({ purchaseOrderId: 'po-1', purchaseOrderNumber: 'PO-1' }));
    const before = JSON.stringify(stateOf('d1').extraction);
    await makeService().get('d1');
    expect(JSON.stringify(stateOf('d1').extraction)).toBe(before);
  });

  it('an upload still in review is healed once and stays stable', async () => {
    put('d1', withFooter(null));
    const svc = makeService();
    await svc.get('d1');
    expect(stateOf('d1').extraction.lines.map((l: { description: string }) => l.description)).toEqual(['Dynapar Tabs']);
    const stored = JSON.stringify(store.get('d1')!.metadata);
    await svc.get('d1');
    expect(JSON.stringify(store.get('d1')!.metadata)).toBe(stored);
  });
});

describe('photo values flagged for review must be confirmed before ready', () => {
  // Matched lines look their product up; no rows means no catalogue enrichment.
  const makeService = () => {
    const svc = makeHarnessService();
    (svc as unknown as { pool: unknown }).pool = { query: async () => ({ rows: [], rowCount: 0 }) };
    return svc;
  };
  const photoState = () => {
    const s = makeState();
    const photo = (status: string) => ({ photoTable: { status, quantity: { basis: status === 'review' ? 'derived' : 'read' } } });
    (s.extraction as any).header.total = 13500;
    (s.extraction as any).lines = [
      { sourceLineNumber: 1, description: 'Salbutamol 10x10', quantity: 2, unitPrice: 2000, lineTotal: 4000, raw: photo('confirmed') },
      { sourceLineNumber: 2, description: 'Canditral 1x4', quantity: 2, unitPrice: 4750, lineTotal: 9500, raw: photo('review') },
    ];
    (s.matching as any).lines = [1, 2].map((n) => ({ sourceLineNumber: n, status: 'MATCHED_MANUAL', localProductId: `p${n}` }));
    return s;
  };

  it('blocks ready with the line numbers; an audited confirm unblocks it; repeat confirm records nothing', async () => {
    put('d1', photoState());
    const svc = makeService();
    const before = await svc.get('d1');
    const gate = docIntelligenceWorkbench(before.state as never).actions.markReady;
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toMatch(/^Line 2: values read from the photo were not all printed clearly/);
    await expect(svc.markReadyForAdapter('d1', actor as never)).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/^Line 2: values read/) });
    expect(stateOf('d1').status).toBe('NEEDS_REVIEW');

    await expect(svc.correct('d1', 'lineNo.2.reviewConfirmed', 'yes', actor as never)).rejects.toMatchObject({ statusCode: 400 });
    await expect(svc.correct('d1', 'lineNo.2.reviewConfirmed', true, actor as never)).rejects.toMatchObject({ statusCode: 409 });
    expect(stateOf('d1').corrections).toHaveLength(0);
    expect(stateOf('d1').extraction.lines[1].fieldVerifications).toBeUndefined();

    const fields = docIntFieldReviews(stateOf('d1').extraction.lines[1]);
    const quantity = fields.find((f) => f.key === 'quantity')!;
    expect(quantity.basis).toBe('computed');
    await expect(
      svc.correct('d1', 'lineNo.2.fieldVerification', { field: 'quantity', value: 'stale', decision: 'verified' }, actor as never),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Confirming another field does not resolve the calculated quantity.
    const amount = fields.find((f) => f.key === 'lineTotal')!;
    await svc.correct('d1', 'lineNo.2.fieldVerification', { field: 'lineTotal', value: amount.snapshot, decision: 'verified' }, actor as never);
    expect(stateOf('d1').extraction.lines[1].reviewConfirmed).toBe(false);
    expect(docIntelligenceWorkbench((await svc.get('d1')).state as never).actions.markReady.allowed).toBe(false);

    const request = { field: 'quantity', value: quantity.snapshot, decision: 'verified' };
    await svc.correct('d1', 'lineNo.2.fieldVerification', request, actor as never, 'Checked against the photo');
    expect(stateOf('d1').extraction.lines[1]).toMatchObject({ reviewConfirmed: true, quantity: 2, unitPrice: 4750, lineTotal: 9500 });
    const record = expect.objectContaining({ value: quantity.snapshot, verifiedBy: ADMIN, basis: 'computed', decision: 'verified' });
    expect(stateOf('d1').corrections).toEqual([
      expect.objectContaining({ path: 'lineNo.2.verify.lineTotal' }),
      expect.objectContaining({ path: 'lineNo.2.verify.quantity', previousValue: null, newValue: record, correctedBy: ADMIN, reason: 'Checked against the photo' }),
    ]);
    expect(logAction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ newValues: expect.objectContaining({ path: 'lineNo.2.verify.quantity', newValue: record }) }),
      expect.anything(),
    );
    await svc.correct('d1', 'lineNo.2.fieldVerification', request, actor as never);
    expect(stateOf('d1').corrections).toHaveLength(2);

    // Repeated opens keep the confirmation (no rebuild of the lines drops it).
    for (let i = 0; i < 2; i++) expect((await svc.get('d1')).state?.extraction?.lines[1]?.reviewConfirmed).toBe(true);
    expect(docIntelligenceWorkbench((await svc.get('d1')).state as never).actions.markReady.allowed).toBe(true);
    const ready = await svc.markReadyForAdapter('d1', actor as never);
    expect(ready.state?.status).toBe('READY_FOR_ADAPTER');
  });

  it('changing a verified field clears only that field and dependent calculated values', async () => {
    put('d1', photoState());
    const svc = makeService();
    for (const f of docIntFieldReviews(stateOf('d1').extraction.lines[1])) {
      if (f.canVerify) {
        await svc.correct('d1', 'lineNo.2.fieldVerification', { field: f.key, value: f.snapshot, decision: 'verified' }, actor as never);
      }
    }
    const raw = JSON.stringify(stateOf('d1').extraction.lines[1].raw);
    await svc.correct('d1', 'lineNo.2.description', 'Canditral 1x4 tablets', actor as never);
    let fields = docIntFieldReviews(stateOf('d1').extraction.lines[1]);
    expect(fields.find((f) => f.key === 'description')).toMatchObject({ verified: false, unresolved: true, basis: 'entered' });
    expect(fields.find((f) => f.key === 'quantity')?.verified).toBe(true);
    expect(fields.find((f) => f.key === 'lineTotal')?.verified).toBe(true);

    await svc.correct('d1', 'lineNo.2.unitPrice', 4751, actor as never);
    fields = docIntFieldReviews(stateOf('d1').extraction.lines[1]);
    expect(fields.find((f) => f.key === 'unitPrice')?.verified).toBe(false);
    expect(fields.find((f) => f.key === 'quantity')).toMatchObject({ verified: false, basis: 'computed' });
    expect(fields.find((f) => f.key === 'lineTotal')?.verified).toBe(true);
    expect(JSON.stringify(stateOf('d1').extraction.lines[1].raw)).toBe(raw);
  });

  it('a wrong figure still blocks after confirm (the totals check runs first)', async () => {
    const s = photoState();
    (s.extraction as any).lines[1].reviewConfirmed = true;
    (s.extraction as any).lines[1].lineTotal = 9000;
    put('d1', s);
    const svc = makeService();
    await expect(svc.markReadyForAdapter('d1', actor as never)).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/^Line 2 \(Canditral 1x4\): 2 × 4,750/) });
  });

  it('lines that are not photo review lines need no confirm', async () => {
    const s = photoState();
    (s.extraction as any).lines[1].raw = { photoTable: { status: 'confirmed' } };
    put('d1', s);
    const ready = await makeService().markReadyForAdapter('d1', actor as never);
    expect(ready.state?.status).toBe('READY_FOR_ADAPTER');
  });
});

describe('lifecycle filters (pure)', () => {
  const s = (overrides: Record<string, unknown>) => makeState(overrides) as never;
  it('Active excludes cancelled, received and archived; Archived includes purged', () => {
    expect(lifecycle.docIntMatchesLifecycleFilter(s({}), 'active')).toBe(true);
    expect(lifecycle.docIntMatchesLifecycleFilter(s({ status: 'CANCELLED' }), 'active')).toBe(false);
    expect(lifecycle.docIntMatchesLifecycleFilter(s({ status: 'COMMITTED' }), 'active')).toBe(false);
    const archived = s({ status: 'CANCELLED', lifecycle: { archive: { previousStatus: 'CANCELLED' } } });
    expect(lifecycle.docIntMatchesLifecycleFilter(archived, 'cancelled')).toBe(false);
    expect(lifecycle.docIntMatchesLifecycleFilter(archived, 'archived')).toBe(true);
    const purged = s({ status: 'CANCELLED', lifecycle: { archive: {}, purge: { status: 'COMPLETED' } } });
    expect(lifecycle.docIntMatchesLifecycleFilter(purged, 'archived')).toBe(true);
    expect(lifecycle.docIntMatchesLifecycleFilter(purged, 'all')).toBe(true);
  });
});
