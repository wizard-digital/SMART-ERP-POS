/**
 * REAL Postgres proof for Document Intelligence lifecycle governance (scratch DBs cloned from the
 * local `pos_template`). Proves the SQL the unit tests mirror:
 *  - lifecycle list filters and search (incl. purged evidence);
 *  - invoice-number duplicate lookup across stages;
 *  - business dependencies: PO (link or staging note), GR, supplier bill (reference + GRN link), journal;
 *  - conditional purge claim / governance write / completion, under real concurrency;
 *  - generic /documents delete + re-associate refuse DocInt files;
 *  - end-to-end cancel → archive → purge with a real file and audit_log evidence;
 *  - tenant isolation with two databases.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/document-intelligence/documentIntelligence.lifecycle.realpg.test.ts --testTimeout=120000 --forceExit
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { createScratchFromTemplate, type TemplateScratch } from '../../test/realPgTemplate.js';

// Only authentication is stubbed (user from headers); RBAC runs for real against the scratch DB.
jest.unstable_mockModule('../../middleware/auth.js', () => ({
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user?: unknown }).user = {
      id: String(req.headers['x-test-user']),
      role: String(req.headers['x-test-role']),
      email: 'proof@local',
    };
    next();
  },
}));

const TEMPLATE = 'pos_template';
let A: TemplateScratch | null = null;
let B: TemplateScratch | null = null;

let Repo: typeof import('./documentIntelligenceRepository.js').DocumentIntelligenceRepository;
let Service: typeof import('./documentIntelligenceService.js').DocumentIntelligenceService;
let DocService: typeof import('../documents/documentService.js').DocumentService;
let ssot: typeof import('../../../../shared/domain/documentIntelligenceSsot.js');

const uploadDir = path.join(process.cwd(), 'uploads', 'documents');
const testFolder = `docint-lifecycle-test-${Date.now()}`;
let userA = '';

async function seedUser(pool: Pool, role = 'ADMIN'): Promise<string> {
  const stamp = randomUUID().slice(0, 8);
  const r = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, full_name, role, is_active, user_number)
     VALUES ($1, 'x', 'DocInt User', $3, true, $2) RETURNING id::text AS id`,
    [`docint-${stamp}@proof.local`, `U-DI-${stamp}`, role],
  );
  return r.rows[0]!.id;
}

async function grantPermissions(pool: Pool, userId: string, keys: string[]): Promise<void> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO rbac_roles (name, description, is_system_role, created_by, updated_by)
     VALUES ($1, 'DocInt proof role', false, $2, $2) RETURNING id::text AS id`,
    [`DocInt ${randomUUID().slice(0, 8)}`, userId],
  );
  const roleId = r.rows[0]!.id;
  await pool.query(
    `INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by) SELECT $1, unnest($2::text[]), $3`,
    [roleId, keys, userId],
  );
  await pool.query(
    `INSERT INTO rbac_user_roles (user_id, role_id, scope_type, assigned_by, is_active) VALUES ($1, $2, 'global', $1, true)`,
    [userId, roleId],
  );
}

function baseState(overrides: Record<string, unknown> = {}) {
  return {
    ...ssot.createInitialDocIntelligenceState({
      contentHash: `hash-${randomUUID()}`,
      detectedMimeType: 'application/pdf',
      originalFilename: 'invoice.pdf',
    }),
    status: 'NEEDS_REVIEW',
    classification: 'SUPPLIER_TAX_INVOICE',
    extraction: {
      providerId: 't',
      extractedAt: '2025-01-05T00:00:00.000Z',
      warnings: [],
      header: { externalDocumentNumber: 'INV-500', supplierName: 'Pharma Ltd', documentDate: '2025-01-05', currency: 'UGX', total: 1000 },
      lines: [],
    },
    matching: { matchedAt: '2025-01-05T00:00:00.000Z', supplier: { status: 'MATCHED_MANUAL', supplierId: 'sup-1', matchedOn: 'MANUAL', reason: null, candidates: [] }, lines: [] },
    linkedBusiness: null,
    ...overrides,
  };
}

async function insertDoc(
  pool: Pool,
  user: string,
  state: Record<string, unknown>,
  opts: { name?: string; entityType?: string; filePath?: string; createdAt?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const rel = opts.filePath ?? path.join(testFolder, `${id}.pdf`);
  fs.mkdirSync(path.dirname(path.join(uploadDir, rel)), { recursive: true });
  if (!fs.existsSync(path.join(uploadDir, rel))) fs.writeFileSync(path.join(uploadDir, rel), `pdf ${id}`);
  await pool.query(
    `INSERT INTO documents (id, filename, original_name, mime_type, size, path, entity_type, entity_id, uploaded_by, metadata, created_at)
     VALUES ($1, $2, $3, 'application/pdf', 10, $4, $5, $1, $6, $7::jsonb, COALESCE($8::timestamptz, NOW()))`,
    [
      id,
      path.basename(rel),
      opts.name ?? `${id.slice(0, 8)}.pdf`,
      rel,
      opts.entityType ?? 'DOC_INTELLIGENCE',
      user,
      JSON.stringify({ docIntelligence: state }),
      opts.createdAt ?? null,
    ],
  );
  return id;
}

const readState = async (pool: Pool, id: string) =>
  (await pool.query<{ m: any }>(`SELECT metadata AS m FROM documents WHERE id = $1`, [id])).rows[0]!.m.docIntelligence;

const actorOf = (userId: string) => ({ userId, audit: { userId } });

beforeAll(async () => {
  A = await createScratchFromTemplate(TEMPLATE);
  B = await createScratchFromTemplate(TEMPLATE);
  if (!A || !B) {
    // eslint-disable-next-line no-console
    console.warn(`SKIPPED: Postgres or ${TEMPLATE} not available — real-PG lifecycle proof did NOT run.`);
    return;
  }
  ({ DocumentIntelligenceRepository: Repo } = await import('./documentIntelligenceRepository.js'));
  ({ DocumentIntelligenceService: Service } = await import('./documentIntelligenceService.js'));
  ({ DocumentService: DocService } = await import('../documents/documentService.js'));
  ssot = await import('../../../../shared/domain/documentIntelligenceSsot.js');
  userA = await seedUser(A.pool);
}, 120000);

afterAll(async () => {
  await A?.drop();
  await B?.drop();
  fs.rmSync(path.join(uploadDir, testFolder), { recursive: true, force: true });
}, 120000);

const skip = () => !A || !B;

describe('real PG: list filters and search', () => {
  it('Active is the default work queue; Cancelled / Archived / Completed / All partition correctly', async () => {
    if (skip()) return;
    const pool = A!.pool;
    await pool.query(`DELETE FROM documents WHERE entity_type = 'DOC_INTELLIGENCE'`);
    const active = await insertDoc(pool, userA, baseState());
    const cancelled = await insertDoc(pool, userA, baseState({ status: 'CANCELLED' }));
    const received = await insertDoc(pool, userA, baseState({ status: 'COMMITTED' }));
    const archived = await insertDoc(pool, userA, baseState({ status: 'CANCELLED', lifecycle: { archive: { archivedAt: 'x', archivedBy: userA, reason: 'r', previousStatus: 'CANCELLED' } } }));
    const purged = await insertDoc(pool, userA, baseState({
      status: 'CANCELLED',
      extraction: null,
      lifecycle: {
        archive: { archivedAt: 'x', archivedBy: userA, reason: 'r', previousStatus: 'CANCELLED' },
        purge: { status: 'COMPLETED', claimId: 'c', evidence: { identity: { documentNumber: 'EVID-77', supplierName: 'Gone Ltd' } } },
      },
    }));
    const repo = new Repo(pool);
    const ids = async (lifecycle?: string, search?: string) =>
      (await repo.list({ lifecycle: lifecycle as never, search, offset: 0, limit: 50 })).documents.map((d) => d.id).sort();
    expect(await ids('active')).toEqual([active]);
    expect(await ids('cancelled')).toEqual([cancelled]);
    expect(await ids('completed')).toEqual([received]);
    expect(await ids('archived')).toEqual([archived, purged].sort());
    expect(await ids('all')).toEqual([active, cancelled, received, archived, purged].sort());
    expect((await ids(undefined)).length).toBe(5);
    // Search reaches invoice number, supplier and purged evidence; LIKE wildcards are literal.
    expect((await ids('all', 'inv-500')).length).toBe(4);
    expect(await ids('all', 'evid-77')).toEqual([purged]);
    expect(await ids('all', '%')).toEqual([]);
  });

  it('invoice-number lookup spans every stage including purged evidence (case/space-insensitive)', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const repo = new Repo(pool);
    const self = await insertDoc(pool, userA, baseState());
    const hits = (await repo.findSameDocumentNumber('  evid-77 ', self)).map((d) => d.id);
    expect(hits).toHaveLength(1);
    const inv = await repo.findSameDocumentNumber('  inv-500 ', self);
    expect(inv.length).toBeGreaterThanOrEqual(4);
    expect(inv.map((d) => d.id)).not.toContain(self);
  });

  it('SQL and JavaScript agree on the key: tabs, newlines, no-break and zero-width spaces', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const repo = new Repo(pool);
    const { docIntDocumentNumberKey } = await import('../../../../shared/domain/documentIntelligenceLifecycleSsot.js');
    const stored = ['INV\t\t 9001\n', '\u00a0inv 9001\u00a0', 'INV\u200b9001', 'inv\r\n9001  '];
    const ids = [];
    for (const n of stored) {
      const header = { externalDocumentNumber: n, supplierName: 'Pharma Ltd', documentDate: '2025-01-05', currency: 'UGX', total: 1 };
      ids.push(await insertDoc(pool, userA, baseState({ extraction: { providerId: 't', extractedAt: 'x', warnings: [], header, lines: [] } })));
    }
    expect(new Set(stored.map((n) => docIntDocumentNumberKey(n)))).toEqual(new Set(['inv 9001']));
    const self = await insertDoc(pool, userA, baseState());
    for (const probe of ['inv 9001', ' INV  9001 ', 'INV\n9001']) {
      expect((await repo.findSameDocumentNumber(probe, self)).map((d) => d.id).sort()).toEqual([...ids].sort());
    }
  });

  it('the copy in use is returned even behind 60 cancelled copies (no LIMIT cut-off)', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const repo = new Repo(pool);
    const hash = `hash-many-${randomUUID()}`;
    const header = { externalDocumentNumber: 'INV-MANY-1', supplierName: 'Pharma Ltd', documentDate: '2025-01-05', currency: 'UGX', total: 1 };
    const extraction = { providerId: 't', extractedAt: 'x', warnings: [], header, lines: [] };
    const inUse = await insertDoc(pool, userA, baseState({ contentHash: hash, extraction, linkedBusiness: { purchaseOrderId: randomUUID() } }), {
      createdAt: '2020-01-01T00:00:00Z',
    });
    for (let i = 0; i < 60; i++) {
      await insertDoc(pool, userA, baseState({ contentHash: hash, extraction, status: 'CANCELLED' }));
    }
    const self = await insertDoc(pool, userA, baseState());
    expect((await repo.findByContentHash(hash, self)).map((d) => d.id)).toContain(inUse);
    expect((await repo.findSameDocumentNumber('inv-many-1', self)).map((d) => d.id)).toContain(inUse);
    const svc = new Service(pool);
    const copy = await insertDoc(pool, userA, baseState({ contentHash: hash, extraction }));
    expect((await svc.get(copy)).state?.reuseBlock).toMatchObject({ otherDocumentId: inUse, match: 'SAME_FILE' });
  });
});

describe('real PG: business dependencies', () => {
  it('finds PO by staging note, its GR, supplier bills (reference + GRN link) and journals', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const repo = new Repo(pool);
    const docId = await insertDoc(pool, userA, baseState({ status: 'CANCELLED' }));
    expect(await repo.findBusinessDependencies(docId, {})).toEqual([]);

    const sup = await pool.query<{ id: string }>(
      `INSERT INTO suppliers ("Id","SupplierCode","CompanyName","DefaultPaymentTerms","CreditLimit","OutstandingBalance","IsActive","CreatedAt","UpdatedAt")
       VALUES (gen_random_uuid(), $1, 'Dep Supplier', 30, 0, 0, true, NOW(), NOW()) RETURNING "Id"::text AS id`,
      [`SUP-${randomUUID().slice(0, 6)}`],
    );
    const po = await pool.query<{ id: string }>(
      `INSERT INTO purchase_orders (order_number, supplier_id, status, notes, created_by_id)
       VALUES ($1, $2, 'DRAFT', $3, $4) RETURNING id::text AS id`,
      [`PO-DEP-${randomUUID().slice(0, 6)}`, sup.rows[0]!.id, `Imported. DocInt staging ${docId}`, userA],
    );
    let reasons = await repo.findBusinessDependencies(docId, {});
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/Linked to purchase order PO-DEP-.* \(DRAFT\)/);

    const grNumber = `GR-DEP-${randomUUID().slice(0, 6)}`;
    const gr = await pool.query<{ id: string }>(
      `INSERT INTO goods_receipts (receipt_number, purchase_order_id, status, received_by_id)
       VALUES ($1, $2, 'DRAFT', $3) RETURNING id::text AS id`,
      [grNumber, po.rows[0]!.id, userA],
    );
    reasons = await repo.findBusinessDependencies(docId, {});
    expect(reasons.some((r) => r.includes(grNumber))).toBe(true);

    const bill = await pool.query<{ id: string }>(
      `INSERT INTO supplier_invoices ("Id","SupplierInvoiceNumber","InternalReferenceNumber","SupplierId","InvoiceDate","DueDate",
         "Subtotal","TaxAmount","TotalAmount","AmountPaid","OutstandingBalance","Status","CurrencyCode","CreatedAt","UpdatedAt")
       VALUES (gen_random_uuid(), 'BILL-1', $1, $2, NOW(), NOW(), 0,0,0,0,0,'DRAFT','UGX',NOW(),NOW()) RETURNING "Id"::text AS id`,
      [grNumber, sup.rows[0]!.id],
    );
    const bill2 = await pool.query<{ id: string }>(
      `INSERT INTO supplier_invoices ("Id","SupplierInvoiceNumber","SupplierId","InvoiceDate","DueDate",
         "Subtotal","TaxAmount","TotalAmount","AmountPaid","OutstandingBalance","Status","CurrencyCode","CreatedAt","UpdatedAt")
       VALUES (gen_random_uuid(), 'BILL-LINKED', $1, NOW(), NOW(), 0,0,0,0,0,'DRAFT','UGX',NOW(),NOW()) RETURNING "Id"::text AS id`,
      [sup.rows[0]!.id],
    );
    await pool.query(`INSERT INTO supplier_invoice_grn_links (invoice_id, grn_id) VALUES ($1, $2)`, [bill2.rows[0]!.id, gr.rows[0]!.id]);
    reasons = await repo.findBusinessDependencies(docId, {});
    const billReasons = reasons.filter((r) => r.startsWith('Supplier bill'));
    expect(billReasons).toHaveLength(2);
    expect(billReasons.some((r) => r.includes('BILL-1 '))).toBe(true);
    expect(billReasons.some((r) => r.includes('BILL-LINKED'))).toBe(true);
    expect(bill.rows).toHaveLength(1);

    // Journal referencing the GR, posted only through AccountingCore (service-layer posting rule).
    const { AccountingCore } = await import('../../services/accountingCore.js');
    const accts = await pool.query<{ code: string }>(
      `SELECT "AccountCode" AS code FROM accounts
        WHERE "IsActive" = true AND "AllowManualPosting" = true AND "SystemAccountTag" IS NULL AND "IsPostingAccount" = true
        ORDER BY "AccountCode" LIMIT 2`,
    ).catch(() => ({ rows: [] as Array<{ code: string }> }));
    if (accts.rows.length === 2) {
      const today = new Date().toISOString().slice(0, 10);
      const [y, m] = today.split('-').map(Number) as [number, number];
      await pool.query(
        `INSERT INTO accounting_periods (period_year, period_month, period_start, period_end, status)
         VALUES ($1, $2, date_trunc('month', $3::date)::date, (date_trunc('month', $3::date) + INTERVAL '1 month - 1 day')::date, 'OPEN')
         ON CONFLICT DO NOTHING`,
        [y, m, today],
      );
      await pool.query(`UPDATE accounting_periods SET status = 'OPEN' WHERE period_year = $1 AND period_month = $2`, [y, m]);
      const je = await AccountingCore.createJournalEntry(
        {
          entryDate: today,
          description: 'DocInt dependency proof',
          referenceType: 'JOURNAL_ENTRY',
          referenceId: gr.rows[0]!.id,
          referenceNumber: grNumber,
          lines: [
            { accountCode: accts.rows[0]!.code, description: 'dr', debitAmount: 10, creditAmount: 0 },
            { accountCode: accts.rows[1]!.code, description: 'cr', debitAmount: 0, creditAmount: 10 },
          ],
          userId: userA,
          idempotencyKey: `docint-dep-${randomUUID()}`,
          source: 'MANUAL_JOURNAL',
        },
        pool,
      );
      reasons = await repo.findBusinessDependencies(docId, {});
      expect(reasons.some((r) => r.includes(je.transactionNumber))).toBe(true);
    } else {
      // eslint-disable-next-line no-console
      console.warn('Journal dependency leg not exercised: no manual-posting accounts in template.');
      expect(accts.rows.length).toBe(2);
    }

    // The service refuses archive with those reasons.
    const svc = new Service(pool);
    await expect(svc.archive(docId, actorOf(userA) as never, 'try to archive')).rejects.toThrow(/purchase order PO-DEP-/);
  });
});

describe('real PG: conditional purge writes', () => {
  it('claim refuses non-archived and held rows; resumes only its own claim; blocks governance writes', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const repo = new Repo(pool);
    const archive = { archivedAt: 'x', archivedBy: userA, reason: 'r', previousStatus: 'CANCELLED' };
    const notArchived = await insertDoc(pool, userA, baseState({ status: 'CANCELLED' }));
    expect(await repo.claimPurge(notArchived, { status: 'IN_PROGRESS', claimId: 'a' }, 'a')).toBe(false);
    const held = await insertDoc(pool, userA, baseState({ status: 'CANCELLED', lifecycle: { archive, legalHold: { placedAt: 'x', placedBy: userA, reason: 'hold' } } }));
    expect(await repo.claimPurge(held, { status: 'IN_PROGRESS', claimId: 'a' }, 'a')).toBe(false);

    const id = await insertDoc(pool, userA, baseState({ status: 'CANCELLED', lifecycle: { archive, legalHold: null, purge: null } }));
    expect(await repo.claimPurge(id, { status: 'IN_PROGRESS', claimId: 'a' }, 'a')).toBe(true);
    expect(await repo.claimPurge(id, { status: 'IN_PROGRESS', claimId: 'b' }, 'b')).toBe(false);
    expect(await repo.claimPurge(id, { status: 'IN_PROGRESS', claimId: 'a' }, 'a')).toBe(true);
    const meta = (await pool.query(`SELECT metadata FROM documents WHERE id=$1`, [id])).rows[0].metadata;
    expect(await repo.updateMetadataUnlessPurging(id, meta)).toBe(false);
    expect(await repo.completePurge(id, meta, 'b')).toBe(false);
    expect(await repo.completePurge(id, { docIntelligence: { ...meta.docIntelligence, lifecycle: { ...meta.docIntelligence.lifecycle, purge: { status: 'COMPLETED', claimId: 'a' } } } }, 'a')).toBe(true);
    expect(await repo.claimPurge(id, { status: 'IN_PROGRESS', claimId: 'a' }, 'a')).toBe(false);
    expect((await repo.findArchivedNotPurged(500)).map((d) => d.id)).not.toContain(id);
  });

  it('20 concurrent claims with different ids: exactly one wins', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const repo = new Repo(pool);
    const id = await insertDoc(pool, userA, baseState({ status: 'CANCELLED', lifecycle: { archive: { archivedAt: 'x', archivedBy: userA, reason: 'r', previousStatus: 'CANCELLED' } } }));
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => repo.claimPurge(id, { status: 'IN_PROGRESS', claimId: `c${i}` }, `c${i}`)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe('real PG: generic documents API cannot bypass governance', () => {
  it('delete and re-associate refuse DocInt files; other documents are unaffected', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const docs = new DocService(pool);
    const di = await insertDoc(pool, userA, baseState({ status: 'CANCELLED' }));
    await expect(docs.deleteDocument(di)).rejects.toThrow(/governed by archive and retention/);
    await expect(docs.associateWithEntity(di, 'EXPENSE', randomUUID())).rejects.toThrow(/cannot be re-associated/);
    expect(await docs.associateWithEntity(di, 'DOC_INTELLIGENCE', di)).toBe(true);
    const row = (await pool.query(`SELECT is_active, entity_type FROM documents WHERE id=$1`, [di])).rows[0];
    expect(row).toEqual({ is_active: true, entity_type: 'DOC_INTELLIGENCE' });

    const expense = await insertDoc(pool, userA, {}, { entityType: 'EXPENSE' });
    expect(await docs.deleteDocument(expense)).toBe(true);
  });
});

describe('real PG: end-to-end cancel → archive → purge', () => {
  it('purges an expired failed upload, removes the file, keeps evidence, writes audit_log', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const svc = new Service(pool);
    const id = await insertDoc(
      pool,
      userA,
      baseState({
        status: 'FAILED',
        extraction: null,
        failureReason: 'unreadable',
        statusHistory: [{ from: 'PROCESSING', to: 'FAILED', at: '2025-01-01T00:00:00.000Z', by: null }],
      }),
      { createdAt: '2025-01-01T00:00:00Z' },
    );
    const file = path.join(uploadDir, testFolder, `${id}.pdf`);
    expect(fs.existsSync(file)).toBe(true);

    const view = await svc.get(id);
    expect(view.document.uploadedAt).toMatch(/^2025-01-01T/);
    expect(view.governance?.retention).toMatchObject({ category: 'FAILED_NON_BUSINESS', expiresOn: '2025-04-01', expired: true });
    await svc.archive(id, actorOf(userA) as never, 'Unreadable phone photo');

    const dry = await svc.runRetentionPurge({ dryRun: true, limit: 500, by: userA });
    expect(dry.items.find((i) => i.documentId === id)).toMatchObject({ outcome: 'ELIGIBLE', fileWouldBeRemoved: true });
    expect(fs.existsSync(file)).toBe(true);

    const run = await svc.runRetentionPurge({ dryRun: false, limit: 500, by: userA });
    expect(run.items.find((i) => i.documentId === id)).toMatchObject({ outcome: 'PURGED', fileRemoved: true });
    expect(fs.existsSync(file)).toBe(false);
    const s = await readState(pool, id);
    expect(s.lifecycle.purge).toMatchObject({ status: 'COMPLETED', evidence: { retentionCategory: 'FAILED_NON_BUSINESS', retentionExpiredOn: '2025-04-01' } });
    expect(s.lifecycle.events.map((e: { action: string }) => e.action)).toEqual(['ARCHIVE', 'PURGED']);
    const row = (await pool.query(`SELECT is_active FROM documents WHERE id=$1`, [id])).rows[0];
    expect(row.is_active).toBe(true);

    const audit = await pool.query<{ action: string; nv: any }>(
      `SELECT action, new_values AS nv FROM audit_log WHERE entity_id::text = $1 ORDER BY created_at`,
      [id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['ARCHIVE', 'DELETE']);
    expect(audit.rows[1]!.nv).toMatchObject({ lifecycleAction: 'PURGED', fileRemoved: true });

    const again = await svc.runRetentionPurge({ dryRun: false, limit: 500, by: userA });
    expect(again.items.find((i) => i.documentId === id)).toBeUndefined();
  });
});

describe('real PG + HTTP: RBAC and reason validation on the real routes', () => {
  it('only ADMIN may archive / restore / hold / purge; reasons are required; default list is Active', async () => {
    if (skip()) return;
    const pool = A!.pool;
    const { default: routes } = await import('./documentIntelligenceRoutes.js');
    const { errorHandler } = await import('../../middleware/errorHandler.js');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as Request & { tenantPool?: unknown }).tenantPool = pool;
      next();
    });
    app.use('/api/document-intelligence', routes);
    app.use(errorHandler);

    const admin = await seedUser(pool, 'ADMIN');
    const manager = await seedUser(pool, 'MANAGER');
    const as = (user: string, role: string) => ({ 'x-test-user': user, 'x-test-role': role });
    const id = await insertDoc(pool, admin, baseState());

    // A legacy ADMIN users.role grants nothing without assigned RBAC keys.
    const unassigned = await request(app).post(`/api/document-intelligence/${id}/archive`).set(as(admin, 'ADMIN')).send({ reason: 'no role' });
    expect(unassigned.status).toBe(403);
    await grantPermissions(pool, manager, ['purchasing.read', 'purchasing.update']);
    await grantPermissions(pool, admin, ['purchasing.read', 'purchasing.update', 'admin.update', 'admin.delete']);

    // Manager (purchasing access) can cancel with a reason, but cannot govern.
    let r = await request(app).post(`/api/document-intelligence/${id}/cancel`).set(as(manager, 'MANAGER')).send({});
    expect(r.status).toBe(400);
    expect((await readState(pool, id)).status).toBe('NEEDS_REVIEW');
    r = await request(app).post(`/api/document-intelligence/${id}/cancel`).set(as(manager, 'MANAGER')).send({ reason: 'Wrong file uploaded' });
    expect(r.status).toBe(200);
    expect(r.body.data.state.lifecycle.cancellation.reason).toBe('Wrong file uploaded');

    for (const pathSuffix of ['archive', 'legal-hold', 'restore']) {
      r = await request(app).post(`/api/document-intelligence/${id}/${pathSuffix}`).set(as(manager, 'MANAGER')).send({ reason: 'manager attempt' });
      expect(r.status).toBe(403);
    }
    r = await request(app).post('/api/document-intelligence/retention/purge').set(as(manager, 'MANAGER')).send({ dryRun: true });
    expect(r.status).toBe(403);
    r = await request(app).get('/api/document-intelligence/retention/report').set(as(manager, 'MANAGER'));
    expect(r.status).toBe(403);
    expect((await readState(pool, id)).lifecycle.archive ?? null).toBeNull();

    r = await request(app).post(`/api/document-intelligence/${id}/archive`).set(as(admin, 'ADMIN')).send({ reason: 'no' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/reason: Give a reason of at least 5 characters/);
    r = await request(app).post(`/api/document-intelligence/${id}/archive`).set(as(admin, 'ADMIN')).send({ reason: 'Clean up cancelled upload' });
    expect(r.status).toBe(200);
    expect(r.body.data.governance.stage).toBe('ARCHIVED');

    // Default list (no lifecycle param) is the Active queue; archived only on request.
    r = await request(app).get('/api/document-intelligence').set(as(manager, 'MANAGER'));
    expect(r.status).toBe(200);
    expect(r.body.data.items.map((i: { document: { id: string } }) => i.document.id)).not.toContain(id);
    r = await request(app).get('/api/document-intelligence?lifecycle=bogus').set(as(manager, 'MANAGER'));
    expect(r.status).toBe(400);
    r = await request(app).get('/api/document-intelligence?lifecycle=archived').set(as(manager, 'MANAGER'));
    expect(r.body.data.items.map((i: { document: { id: string } }) => i.document.id)).toContain(id);

    // Archived document refuses workbench writes over HTTP too.
    r = await request(app).post(`/api/document-intelligence/${id}/correct`).set(as(manager, 'MANAGER')).send({ path: 'header.total', newValue: 5 });
    expect(r.status).toBe(409);

    r = await request(app).post(`/api/document-intelligence/${id}/restore`).set(as(admin, 'ADMIN')).send({ reason: 'Needed for audit' });
    expect(r.status).toBe(200);
    expect(r.body.data.state.status).toBe('CANCELLED');
    expect(r.body.data.governance.stage).toBe('CANCELLED');

    r = await request(app).post('/api/document-intelligence/retention/purge').set(as(admin, 'ADMIN')).send({ dryRun: true, limit: 5 });
    expect(r.status).toBe(200);
    expect(r.body.data.dryRun).toBe(true);
  });
});

describe('real PG: tenant isolation', () => {
  it('tenant B cannot read, archive, restore or purge tenant A documents', async () => {
    if (skip()) return;
    const id = await insertDoc(A!.pool, userA, baseState({ status: 'CANCELLED' }));
    const svcB = new Service(B!.pool);
    const userB = await seedUser(B!.pool);
    await expect(svcB.get(id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(svcB.archive(id, actorOf(userB) as never, 'cross tenant')).rejects.toMatchObject({ statusCode: 404 });
    await expect(svcB.restore(id, actorOf(userB) as never, 'cross tenant')).rejects.toMatchObject({ statusCode: 404 });
    const runB = await svcB.runRetentionPurge({ dryRun: false, limit: 500, by: userB });
    expect(runB.items.map((i) => i.documentId)).not.toContain(id);
    const s = await readState(A!.pool, id);
    expect(s.lifecycle ?? {}).not.toHaveProperty('archive');
  });
});
