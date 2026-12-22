/**
 * Consistency proof for Document Intelligence lifecycle governance — invariants, not presence.
 *
 *  1. SQL list filters ≡ shared SSOT (docIntMatchesLifecycleFilter) for every status × lifecycle shape,
 *     and the four stage filters partition "All" exactly (disjoint, complete, counts add up).
 *  2. Repeated archive / restore / hold / extend cycles on real Postgres: after every step the
 *     SQL bucket, the API stage and the SSOT stage agree; lifecycle history, audit_log and counts
 *     reconcile; nothing outside the lifecycle record changes; refused repeats write nothing.
 *  3. Workbench gate ≡ server enforcement: every refused action returns 409 with exactly the
 *     SSOT gate reason and leaves the stored row byte-identical.
 *  4. Real data shape (read-only, DOCINT_LIVE_PROOF=1): the same invariants over every
 *     Document Intelligence row in the local dev database (DATABASE_URL), in a read-only session.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/document-intelligence/documentIntelligence.lifecycle.consistency.realpg.test.ts --testTimeout=180000 --forceExit
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg, { type Pool } from 'pg';
import dotenv from 'dotenv';
import { createScratchFromTemplate, type TemplateScratch } from '../../test/realPgTemplate.js';
import {
  DOC_INT_LIFECYCLE_FILTERS,
  docIntLifecycleStage,
  docIntMatchesLifecycleFilter,
  type DocIntLifecycleFilter,
} from '../../../../shared/domain/documentIntelligenceLifecycleSsot.js';
import { DOC_INTELLIGENCE_STATUSES } from '../../../../shared/domain/documentIntelligenceSsot.js';
import { docIntelligenceWorkbench } from '../../../../shared/domain/documentIntelligenceWorkflowSsot.js';

dotenv.config();

const TEMPLATE = 'pos_template';
const STAGE_FILTERS = DOC_INT_LIFECYCLE_FILTERS.filter((f) => f !== 'all') as Exclude<DocIntLifecycleFilter, 'all'>[];
let S: TemplateScratch | null = null;
let Repo: typeof import('./documentIntelligenceRepository.js').DocumentIntelligenceRepository;
let Service: typeof import('./documentIntelligenceService.js').DocumentIntelligenceService;
let ssot: typeof import('../../../../shared/domain/documentIntelligenceSsot.js');
let user = '';

const uploadDir = path.join(process.cwd(), 'uploads', 'documents');
const testFolder = `docint-consistency-${Date.now()}`;
const actor = () => ({ userId: user, audit: { userId: user } });

type AnyState = Record<string, any>;

function baseState(overrides: AnyState = {}): AnyState {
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
      extractedAt: '2026-01-05T00:00:00.000Z',
      warnings: [],
      header: { externalDocumentNumber: `INV-${randomUUID().slice(0, 6)}`, supplierName: 'Proof Ltd', documentDate: '2026-01-05', currency: 'UGX', total: 1000 },
      lines: [{ sourceLineNumber: 1, description: 'Item', quantity: 2, unitPrice: 500 }],
    },
    matching: {
      matchedAt: '2026-01-05T00:00:00.000Z',
      supplier: { status: 'MISSING', supplierId: null, matchedOn: null, reason: null, candidates: [] },
      lines: [{ sourceLineNumber: 1, status: 'UNMATCHED', localProductId: null, candidates: [] }],
    },
    linkedBusiness: null,
    ...overrides,
  };
}

async function insertDoc(pool: Pool, state: AnyState | null): Promise<string> {
  const id = randomUUID();
  const rel = path.join(testFolder, `${id}.pdf`);
  fs.mkdirSync(path.join(uploadDir, testFolder), { recursive: true });
  fs.writeFileSync(path.join(uploadDir, rel), `pdf ${id}`);
  await pool.query(
    `INSERT INTO documents (id, filename, original_name, mime_type, size, path, entity_type, entity_id, uploaded_by, metadata)
     VALUES ($1, $2, $2, 'application/pdf', 10, $3, 'DOC_INTELLIGENCE', $1, $4, $5::jsonb)`,
    [id, `${id}.pdf`, rel, user, JSON.stringify(state == null ? {} : { docIntelligence: state })],
  );
  return id;
}

const rawMetadata = async (pool: Pool, id: string) =>
  (await pool.query<{ m: AnyState }>(`SELECT metadata AS m FROM documents WHERE id = $1`, [id])).rows[0]!.m;

/** Ids per lifecycle filter, straight from the repository SQL (paged so nothing is truncated). */
async function sqlBuckets(pool: Pool): Promise<Record<DocIntLifecycleFilter, { ids: Set<string>; total: number }>> {
  const repo = new Repo(pool);
  const out = {} as Record<DocIntLifecycleFilter, { ids: Set<string>; total: number }>;
  for (const f of DOC_INT_LIFECYCLE_FILTERS) {
    const ids = new Set<string>();
    let total = 0;
    for (let offset = 0; ; offset += 100) {
      const page = await repo.list({ lifecycle: f, limit: 100, offset });
      total = page.total;
      page.documents.forEach((d) => ids.add(d.id));
      if (page.documents.length < 100) break;
    }
    out[f] = { ids, total };
  }
  return out;
}

async function allRows(pool: Pool): Promise<Array<{ id: string; state: AnyState }>> {
  const r = await pool.query<{ id: string; m: AnyState }>(
    `SELECT id::text AS id, metadata AS m FROM documents WHERE is_active = true AND entity_type = 'DOC_INTELLIGENCE'`,
  );
  return r.rows.map((row) => ({ id: row.id, state: row.m?.docIntelligence ?? {} }));
}

/** Every inconsistency between SQL buckets and the SSOT, and inside each lifecycle record. */
async function lifecycleViolations(pool: Pool, opts: { checkAudit: boolean }): Promise<string[]> {
  const v: string[] = [];
  const buckets = await sqlBuckets(pool);
  const rows = await allRows(pool);

  // Partition: the four stage filters are disjoint, complete, and their totals add up to All.
  const sum = STAGE_FILTERS.reduce((n, f) => n + buckets[f].total, 0);
  if (sum !== buckets.all.total) v.push(`stage totals ${sum} ≠ all ${buckets.all.total}`);
  if (buckets.all.total !== rows.length) v.push(`all total ${buckets.all.total} ≠ active rows ${rows.length}`);
  for (const f of DOC_INT_LIFECYCLE_FILTERS) {
    if (buckets[f].ids.size !== buckets[f].total) v.push(`${f}: listed ${buckets[f].ids.size} ≠ count ${buckets[f].total}`);
  }

  for (const { id, state } of rows) {
    const inSql = STAGE_FILTERS.filter((f) => buckets[f].ids.has(id));
    const inSsot = STAGE_FILTERS.filter((f) => docIntMatchesLifecycleFilter(state as never, f));
    if (inSql.length !== 1) v.push(`${id}: in ${inSql.length} SQL stage buckets (${inSql.join(',')})`);
    if (inSql.join() !== inSsot.join()) v.push(`${id}: SQL bucket [${inSql}] ≠ SSOT bucket [${inSsot}]`);
    if (!buckets.all.ids.has(id)) v.push(`${id}: missing from All`);

    const lc = state.lifecycle;
    if (!lc || typeof lc !== 'object') continue;
    const stage = docIntLifecycleStage(state as never);
    const events: AnyState[] = Array.isArray(lc.events) ? lc.events : [];
    const count = (a: string) => events.filter((e) => e.action === a).length;

    if (lc.archive && lc.archive.previousStatus !== state.status) {
      v.push(`${id}: archive.previousStatus ${lc.archive.previousStatus} ≠ status ${state.status}`);
    }
    if (lc.cancellation && state.status !== 'CANCELLED') v.push(`${id}: cancellation recorded but status ${state.status}`);
    for (let i = 1; i < events.length; i++) {
      if (events[i]!.fromStage !== events[i - 1]!.toStage) {
        v.push(`${id}: event ${i} ${events[i]!.action} from ${events[i]!.fromStage} ≠ previous to ${events[i - 1]!.toStage}`);
      }
      if (String(events[i]!.at) < String(events[i - 1]!.at)) v.push(`${id}: event ${i} is earlier than event ${i - 1}`);
    }
    if (events.length && events.at(-1)!.toStage !== stage) {
      v.push(`${id}: last event to ${events.at(-1)!.toStage} ≠ current stage ${stage}`);
    }
    for (const e of events) {
      if (e.action !== 'PURGED' && !(typeof e.reason === 'string' && e.reason.trim().length >= 5)) {
        v.push(`${id}: ${e.action} event without a valid reason`);
      }
    }
    const archived = lc.archive ? 1 : 0;
    if (count('ARCHIVE') - count('RESTORE') !== archived) {
      v.push(`${id}: ARCHIVE ${count('ARCHIVE')} − RESTORE ${count('RESTORE')} ≠ archived ${archived}`);
    }
    if ((lc.archiveHistory ?? []).length !== count('RESTORE')) {
      v.push(`${id}: archiveHistory ${(lc.archiveHistory ?? []).length} ≠ RESTORE events ${count('RESTORE')}`);
    }
    const held = lc.legalHold ? 1 : 0;
    if (count('LEGAL_HOLD_PLACED') - count('LEGAL_HOLD_RELEASED') !== held) {
      v.push(`${id}: hold placed ${count('LEGAL_HOLD_PLACED')} − released ${count('LEGAL_HOLD_RELEASED')} ≠ held ${held}`);
    }
    if ((lc.legalHoldHistory ?? []).length !== count('LEGAL_HOLD_RELEASED')) {
      v.push(`${id}: legalHoldHistory ≠ LEGAL_HOLD_RELEASED events`);
    }
    if ((lc.retentionExtensions ?? []).length !== count('RETENTION_EXTENDED')) {
      v.push(`${id}: retentionExtensions ≠ RETENTION_EXTENDED events`);
    }
    if (lc.purge?.status === 'COMPLETED') {
      if (state.extraction) v.push(`${id}: purged but extraction still stored`);
      if (!lc.purge.evidence?.contentHash) v.push(`${id}: purged without hash evidence`);
      if (count('PURGED') !== 1) v.push(`${id}: purged with ${count('PURGED')} PURGED events`);
    }

    if (opts.checkAudit) {
      const audit = await pool.query<{ a: string; n: string }>(
        `SELECT new_values->>'lifecycleAction' AS a, COUNT(*)::text AS n FROM audit_log
          WHERE entity_id::text = $1 AND new_values->>'module' = 'document-intelligence'
            AND new_values ? 'lifecycleAction'
          GROUP BY 1`,
        [id],
      );
      const auditCount = new Map(audit.rows.map((r) => [r.a, Number(r.n)]));
      for (const a of new Set([...events.map((e) => String(e.action)), ...auditCount.keys()])) {
        if ((auditCount.get(a) ?? 0) !== count(a)) {
          v.push(`${id}: ${a} events ${count(a)} ≠ audit_log rows ${auditCount.get(a) ?? 0}`);
        }
      }
    }
  }
  return v;
}

beforeAll(async () => {
  S = await createScratchFromTemplate(TEMPLATE);
  if (!S) {
    // eslint-disable-next-line no-console
    console.warn(`SKIPPED: Postgres or ${TEMPLATE} not available — consistency proof did NOT run.`);
    return;
  }
  ({ DocumentIntelligenceRepository: Repo } = await import('./documentIntelligenceRepository.js'));
  ({ DocumentIntelligenceService: Service } = await import('./documentIntelligenceService.js'));
  ssot = await import('../../../../shared/domain/documentIntelligenceSsot.js');
  const stamp = randomUUID().slice(0, 8);
  user = (
    await S.pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, is_active, user_number)
       VALUES ($1, 'x', 'Consistency', 'ADMIN', true, $2) RETURNING id::text AS id`,
      [`docint-c-${stamp}@proof.local`, `U-DC-${stamp}`],
    )
  ).rows[0]!.id;
}, 180000);

afterAll(async () => {
  await S?.drop();
  fs.rmSync(path.join(uploadDir, testFolder), { recursive: true, force: true });
}, 120000);

const skip = () => !S;

describe('1. SQL filters ≡ SSOT across every status × lifecycle shape', () => {
  it('every row lands in exactly one stage bucket, the same one in SQL and in the SSOT', async () => {
    if (skip()) return;
    const pool = S!.pool;
    await pool.query(`DELETE FROM documents WHERE entity_type = 'DOC_INTELLIGENCE'`);
    const archive = (status: string) => ({ archivedAt: '2026-01-01T00:00:00Z', archivedBy: user, reason: 'proof archive', previousStatus: status });
    const shapes: Array<[string, (status: string) => AnyState | undefined]> = [
      ['no lifecycle key', () => undefined],
      ['empty lifecycle', () => ({})],
      ['lifecycle null', () => null as never],
      ['archive null', () => ({ archive: null })],
      ['archive false', () => ({ archive: false })],
      ['archive string', () => ({ archive: 'yes' })],
      ['archive empty object', () => ({ archive: {} })],
      ['archive array', () => ({ archive: [] })],
      ['archived', (s) => ({ archive: archive(s) })],
      ['archived + hold', (s) => ({ archive: archive(s), legalHold: { placedAt: 'x', placedBy: user, reason: 'hold' } })],
      ['archived + purge in progress', (s) => ({ archive: archive(s), purge: { status: 'IN_PROGRESS', claimId: 'c' } })],
      ['archived + purged', (s) => ({ archive: archive(s), purge: { status: 'COMPLETED', claimId: 'c', evidence: { contentHash: 'h' } } })],
      ['purged without archive', () => ({ purge: { status: 'COMPLETED', claimId: 'c', evidence: { contentHash: 'h' } } })],
      ['restored (history only)', (s) => ({ archive: null, archiveHistory: [archive(s)] })],
      ['cancellation record', () => ({ cancellation: { at: 'x', by: user, reason: 'cancel proof' } })],
    ];
    let rows = 0;
    for (const status of [...DOC_INTELLIGENCE_STATUSES, undefined]) {
      for (const [, shape] of shapes) {
        const lifecycle = shape(status ?? 'NEEDS_REVIEW');
        const state = baseState(lifecycle === undefined ? {} : { lifecycle });
        if (status === undefined) delete state.status;
        else state.status = status;
        await insertDoc(pool, state);
        rows++;
      }
    }
    await insertDoc(pool, null); // row with no docIntelligence metadata at all
    rows++;

    const buckets = await sqlBuckets(pool);
    expect(buckets.all.total).toBe(rows);
    const all = await allRows(pool);
    const mismatches: string[] = [];
    for (const { id, state } of all) {
      const sqlIn = STAGE_FILTERS.filter((f) => buckets[f].ids.has(id));
      const ssotIn = STAGE_FILTERS.filter((f) => docIntMatchesLifecycleFilter(state as never, f));
      if (sqlIn.length !== 1 || sqlIn.join() !== ssotIn.join()) {
        mismatches.push(`${state.status} ${JSON.stringify(state.lifecycle)} → SQL [${sqlIn}] SSOT [${ssotIn}]`);
      }
    }
    expect(mismatches).toEqual([]);
    expect(STAGE_FILTERS.reduce((n, f) => n + buckets[f].total, 0)).toBe(buckets.all.total);
  });
});

describe('2. Repeated lifecycle cycles stay consistent on real Postgres', () => {
  it('after every step: SQL bucket = API stage = SSOT stage; history, audit and data reconcile', async () => {
    if (skip()) return;
    const pool = S!.pool;
    await pool.query(`DELETE FROM documents WHERE entity_type = 'DOC_INTELLIGENCE'`);
    const svc = new Service(pool);
    const id = await insertDoc(pool, baseState());
    const bystander = await insertDoc(pool, baseState());
    const bystanderBefore = await rawMetadata(pool, bystander);

    const outsideLifecycle = (m: AnyState) => {
      const { lifecycle: _l, updatedAt: _u, status: _s, statusHistory: _h, ...rest } = m.docIntelligence;
      return rest;
    };

    const expectStep = async (expectedStage: string, expectedStatus: string) => {
      const view = await svc.get(id);
      const buckets = await sqlBuckets(pool);
      const sqlIn = STAGE_FILTERS.filter((f) => buckets[f].ids.has(id));
      const filterFor: Record<string, string> = { ACTIVE: 'active', CANCELLED: 'cancelled', COMPLETED: 'completed', ARCHIVED: 'archived', PURGED: 'archived' };
      expect(view.governance?.stage).toBe(expectedStage);
      expect(docIntLifecycleStage(view.state as never)).toBe(expectedStage);
      expect(view.state?.status).toBe(expectedStatus);
      expect(sqlIn).toEqual([filterFor[expectedStage]]);
      expect(await lifecycleViolations(pool, { checkAudit: true })).toEqual([]);
    };

    await expectStep('ACTIVE', 'NEEDS_REVIEW');
    await svc.cancel(id, actor() as never, 'Wrong supplier file');
    await expectStep('CANCELLED', 'CANCELLED');
    const frozen = outsideLifecycle(await rawMetadata(pool, id));

    const CYCLES = 5;
    for (let i = 0; i < CYCLES; i++) {
      await svc.archive(id, actor() as never, `archive cycle ${i}`);
      await expectStep('ARCHIVED', 'CANCELLED');
      // Refused repeats write nothing (no event, no audit row, no metadata change).
      const before = await rawMetadata(pool, id);
      await expect(svc.archive(id, actor() as never, `archive again ${i}`)).rejects.toMatchObject({ statusCode: 409 });
      await expect(svc.cancel(id, actor() as never, `cancel archived ${i}`)).rejects.toMatchObject({ statusCode: 409 });
      expect(await rawMetadata(pool, id)).toEqual(before);

      await svc.placeLegalHold(id, actor() as never, `hold cycle ${i}`);
      await expect(svc.placeLegalHold(id, actor() as never, `hold again ${i}`)).rejects.toMatchObject({ statusCode: 409 });
      await svc.releaseLegalHold(id, actor() as never, `release cycle ${i}`);
      await expectStep('ARCHIVED', 'CANCELLED');

      await svc.restore(id, actor() as never, `restore cycle ${i}`);
      await expectStep('CANCELLED', 'CANCELLED');
      const notArchived = await rawMetadata(pool, id);
      await expect(svc.restore(id, actor() as never, `restore again ${i}`)).rejects.toMatchObject({ statusCode: 409 });
      expect(await rawMetadata(pool, id)).toEqual(notArchived);
    }

    // Retention may only lengthen: an earlier or equal date is refused and writes nothing.
    const view = await svc.get(id);
    const expiry = view.governance!.retention.expiresOn!;
    const before = await rawMetadata(pool, id);
    await expect(svc.extendRetention(id, actor() as never, expiry, 'same date not longer')).rejects.toMatchObject({ statusCode: 409 });
    expect(await rawMetadata(pool, id)).toEqual(before);
    const later = `${Number(expiry.slice(0, 4)) + 1}${expiry.slice(4)}`;
    await svc.extendRetention(id, actor() as never, later, 'audit request extension');
    expect((await svc.get(id)).governance!.retention.expiresOn).toBe(later);
    await expectStep('CANCELLED', 'CANCELLED');

    // Exact totals: 1 cancel + 5×(archive, hold, release, restore) + 1 extension.
    const lc = (await rawMetadata(pool, id)).docIntelligence.lifecycle;
    expect(lc.events).toHaveLength(1 + CYCLES * 4 + 1);
    expect(lc.archiveHistory).toHaveLength(CYCLES);
    expect(lc.legalHoldHistory).toHaveLength(CYCLES);
    expect(lc.archive ?? null).toBeNull();
    expect(lc.legalHold ?? null).toBeNull();
    expect(lc.cancellation.reason).toBe('Wrong supplier file');
    // Extraction, matching, classification, file identity: untouched by governance.
    expect(outsideLifecycle(await rawMetadata(pool, id))).toEqual(frozen);
    // Another document is never touched.
    expect(await rawMetadata(pool, bystander)).toEqual(bystanderBefore);
  });
});

describe('3. Workbench gate ≡ server enforcement', () => {
  it('every refused action returns 409 with exactly the SSOT reason and changes nothing', async () => {
    if (skip()) return;
    const pool = S!.pool;
    const svc = new Service(pool);
    const archive = { archivedAt: '2026-01-01T00:00:00Z', archivedBy: user, reason: 'proof archive', previousStatus: 'CANCELLED' };
    const cases: Array<[string, AnyState]> = [
      ['cancelled', baseState({ status: 'CANCELLED' })],
      ['goods received', baseState({ status: 'COMMITTED', linkedBusiness: { purchaseOrderId: randomUUID(), goodsReceiptId: randomUUID() } })],
      ['archived', baseState({ status: 'CANCELLED', lifecycle: { archive } })],
      ['failed', baseState({ status: 'FAILED' })],
      ['draft PO linked', baseState({ status: 'READY_FOR_ADAPTER', linkedBusiness: { purchaseOrderId: randomUUID() } })],
    ];
    const calls: Array<[string, (id: string) => Promise<unknown>]> = [
      ['correctFields', (id) => svc.classify(id, 'DELIVERY_NOTE' as never, actor() as never, 'proof')],
      ['correctFields', (id) => svc.correct(id, 'header.total', 5, actor() as never)],
      ['editLots', (id) => svc.correct(id, 'lines.0.proposedLots', [], actor() as never)],
      ['editSupplier', (id) => svc.selectSupplier(id, randomUUID(), actor() as never)],
      ['editProduct', (id) => svc.skipLine(id, 1, actor() as never)],
      ['rematch', (id) => svc.rematch(id, actor() as never)],
      ['markReady', (id) => svc.markReadyForAdapter(id, actor() as never)],
      ['cancel', (id) => svc.cancel(id, actor() as never, 'proof cancel')],
    ];
    let checked = 0;
    for (const [label, state] of cases) {
      const id = await insertDoc(pool, state);
      const wb = docIntelligenceWorkbench(state as never);
      for (const [action, call] of calls) {
        const gate = wb.actions[action as keyof typeof wb.actions];
        if (gate.allowed) continue;
        const before = await rawMetadata(pool, id);
        const err = await call(id).then(
          () => null,
          (e: { statusCode?: number; message?: string }) => e,
        );
        expect({ label, action, status: err?.statusCode, message: err?.message }).toEqual({
          label,
          action,
          status: 409,
          message: gate.reason,
        });
        expect(await rawMetadata(pool, id)).toEqual(before);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(30);
  });
});

describe('4. Real data shape — local dev database (read-only)', () => {
  it('every live Document Intelligence row satisfies the same invariants', async () => {
    if (process.env.DOCINT_LIVE_PROOF !== '1' || !process.env.DATABASE_URL) {
      // eslint-disable-next-line no-console
      console.warn('Live-data proof not requested (set DOCINT_LIVE_PROOF=1) — did NOT run.');
      return;
    }
    const live = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: '-c default_transaction_read_only=on', max: 2 });
    try {
      await expect(live.query(`CREATE TEMP TABLE docint_write_probe (x int)`)).rejects.toThrow(/read-only/);
      const rows = await allRows(live);
      // eslint-disable-next-line no-console
      console.log(`Live proof over ${rows.length} Document Intelligence rows in ${new URL(process.env.DATABASE_URL).pathname.slice(1)}`);
      expect(rows.length).toBeGreaterThan(0);
      expect(await lifecycleViolations(live, { checkAudit: true })).toEqual([]);
    } finally {
      await live.end();
    }
  });
});
