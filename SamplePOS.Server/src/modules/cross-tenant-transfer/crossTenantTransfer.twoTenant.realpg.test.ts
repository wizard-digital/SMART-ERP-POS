/**
 * REAL Postgres, TWO tenant databases: cross-tenant goods transfer end to end.
 *
 *  Tenant A (sender)   — dispatch (FEFO consume, TRANSFER_OUT, DR 1350 / CR 1300), signed .sptx export
 *  Tenant B (receiver) — validation (tamper / wrong destination / unknown key / version), idempotent import,
 *                        product matching (barcode / SKU / missing / ambiguous), create + map, GRN draft,
 *                        verification with discrepancies + approval (SoD), posting through goodsReceiptService
 *                        (DR 1300 / CR 1350), acknowledgement back to A.
 *
 * Scratch databases are cloned from the local `pos_template` (schema 661). Nothing here touches production.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/cross-tenant-transfer/crossTenantTransfer.twoTenant.realpg.test.ts --no-coverage --testTimeout=180000 --forceExit
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { createScratchFromTemplate, journalByAccount, type TemplateScratch } from '../../test/realPgTemplate.js';
import type { SptxManifest, SptxPackage } from '../../../../shared/cross-tenant-transfer/index.js';

process.env.SPTX_KEY_ENCRYPTION_SECRET = process.env.SPTX_KEY_ENCRYPTION_SECRET || 'realpg-two-tenant-sptx-wrap-secret-0123456789';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

let A: TemplateScratch | null = null;
let B: TemplateScratch | null = null;

let tradingPartnerService: typeof import('./tradingPartnerService.js').tradingPartnerService;
let dispatchService: typeof import('./dispatchService.js').dispatchService;
let importService: typeof import('./importService.js').importService;
let crypto: typeof import('./sptxCrypto.js');
let shared: typeof import('../../../../shared/cross-tenant-transfer/index.js');
let goodsReceiptService: typeof import('../goods-receipts/goodsReceiptService.js').goodsReceiptService;
let productService: typeof import('../products/productService.js');
let lotService: typeof import('../inventory-lot/lotService.js').lotService;
let signingKeyRepository: typeof import('./crossTenantRepository.js').signingKeyRepository;

const TENANT_A = { tenantId: randomUUID(), tenantSlug: 'alpha-foods', tenantName: 'Alpha Foods Ltd' };
const TENANT_B = { tenantId: randomUUID(), tenantSlug: 'beta-mart', tenantName: 'Beta Mart Ltd' };

const evidence: Array<{ section: string; name: string; detail: Record<string, unknown> }> = [];
function prove(section: string, name: string, detail: Record<string, unknown>): void {
  evidence.push({ section, name, detail });
}

interface Users { admin: string; manager: string; clerk: string }

async function seedUsers(pool: Pool, prefix: string): Promise<Users> {
  const stamp = Date.now().toString(36);
  const r = await pool.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, full_name, role, is_active, user_number) VALUES
       ($1, 'x', '${prefix} Admin', 'ADMIN', true, $2),
       ($3, 'x', '${prefix} Manager', 'MANAGER', true, $4),
       ($5, 'x', '${prefix} Clerk', 'CASHIER', true, $6)
     RETURNING id::text AS id`,
    [`${prefix}-admin-${stamp}@proof.local`, `U-${prefix}A-${stamp.slice(-6)}`, `${prefix}-mgr-${stamp}@proof.local`, `U-${prefix}M-${stamp.slice(-6)}`, `${prefix}-clerk-${stamp}@proof.local`, `U-${prefix}C-${stamp.slice(-6)}`],
  );
  return { admin: r.rows[0].id, manager: r.rows[1].id, clerk: r.rows[2].id };
}

async function openCurrentPeriod(pool: Pool): Promise<void> {
  const today = new Date();
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() + 1;
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const end = await pool.query<{ d: string }>(`SELECT ($1::date + INTERVAL '1 month' - INTERVAL '1 day')::date::text AS d`, [start]);
  await pool.query(
    `INSERT INTO accounting_periods (period_year, period_month, period_start, period_end, status) VALUES ($1,$2,$3::date,$4::date,'OPEN') ON CONFLICT DO NOTHING`,
    [year, month, start, end.rows[0].d],
  );
  await pool.query(`UPDATE accounting_periods SET status = 'OPEN' WHERE period_year = $1 AND period_month = $2`, [year, month]);
}

async function ensureSettings(pool: Pool): Promise<void> {
  const c = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM system_settings`);
  if (Number(c.rows[0].n) === 0) {
    await pool.query(`INSERT INTO system_settings (is_multistore_enabled) VALUES (FALSE)`);
  } else {
    await pool.query(`UPDATE system_settings SET is_multistore_enabled = FALSE`);
  }
}

async function createProduct(pool: Pool, p: { sku: string; name: string; barcode?: string; costPrice?: number; trackExpiry?: boolean }): Promise<string> {
  const created = await productService.createProduct(
    {
      name: p.name, sku: p.sku, barcode: p.barcode, productType: 'inventory', availableInRestaurant: true, isPreparedFood: false, isBuffetCover: false,
      unitOfMeasure: 'Each', conversionFactor: 1, costPrice: p.costPrice ?? 0, sellingPrice: (p.costPrice ?? 0) * 2, costingMethod: 'FIFO', isTaxable: false, taxRate: 0,
      autoUpdatePrice: false, quantityOnHand: 0, reorderLevel: 0, trackExpiry: p.trackExpiry ?? false, minDaysBeforeExpirySale: 0, isActive: true, leadTimeDays: 0, reorderQuantity: 0,
    },
    pool,
  );
  if (!created.id) throw new Error('product id missing');
  await pool.query(`INSERT INTO product_inventory (product_id, quantity_on_hand, reorder_level, reorder_quantity) VALUES ($1,0,0,0) ON CONFLICT (product_id) DO NOTHING`, [created.id]).catch(() => undefined);
  return created.id;
}

async function receiveLot(pool: Pool, productId: string, lotNumber: string, qty: number, cost: number, userId: string, expiryDate?: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lotService.receiveLot(client, { productId, lotNumber, quantity: qty, costPrice: cost, attributes: { receivedDate: new Date().toISOString().slice(0, 10), expiryDate: expiryDate ?? null }, sourceType: 'ADJUSTMENT', userId });
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

async function batchRemaining(pool: Pool, productId: string): Promise<number> {
  const r = await pool.query<{ q: string }>(`SELECT COALESCE(SUM(remaining_quantity),0)::text AS q FROM inventory_batches WHERE product_id = $1`, [productId]);
  return Number(r.rows[0].q);
}

async function movements(pool: Pool, referenceId: string): Promise<Array<{ type: string; qty: number; count: number; postsGl: boolean | null }>> {
  const r = await pool.query(
    `SELECT movement_type::text AS type, COALESCE(SUM(quantity),0)::float8 AS qty, COUNT(*)::int AS count, bool_and(posts_gl) AS posts_gl
     FROM stock_movements WHERE reference_id = $1::uuid GROUP BY movement_type`,
    [referenceId],
  );
  return r.rows.map((x: Record<string, unknown>) => ({ type: String(x.type), qty: Number(x.qty), count: Number(x.count), postsGl: x.posts_gl as boolean | null }));
}

async function auditCount(pool: Pool, tag: string): Promise<number> {
  const r = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM audit_log WHERE $1 = ANY(tags)`, [tag]).catch(() => ({ rows: [{ n: '-1' }] }));
  return Number(r.rows[0].n);
}

function manager(users: Users) {
  return { userId: users.manager, userRole: 'MANAGER', permissions: new Set(['inventory.transfer.import', 'inventory.transfer.resolve_products', 'inventory.transfer.receive', 'inventory.transfer.approve', 'inventory.transfer.dispatch', 'inventory.create', 'purchasing.post', 'system.trading_partners']) };
}
function clerk(users: Users) {
  return { userId: users.clerk, userRole: 'CASHIER', permissions: new Set(['inventory.transfer.import', 'inventory.transfer.resolve_products', 'inventory.transfer.receive', 'inventory.create']) };
}
function admin(users: Users) {
  return { userId: users.admin, userRole: 'ADMIN', permissions: new Set(['inventory.transfer.import', 'inventory.transfer.resolve_products', 'inventory.transfer.receive', 'inventory.transfer.approve', 'inventory.transfer.override', 'inventory.transfer.dispatch', 'inventory.create', 'purchasing.post', 'system.trading_partners']) };
}

beforeAll(async () => {
  A = await createScratchFromTemplate('pos_template');
  B = await createScratchFromTemplate('pos_template');
  if (!A || !B) throw new Error('two-tenant realpg: local pos_template (schema 661) is required');
  ({ tradingPartnerService } = await import('./tradingPartnerService.js'));
  ({ dispatchService } = await import('./dispatchService.js'));
  ({ importService } = await import('./importService.js'));
  crypto = await import('./sptxCrypto.js');
  shared = await import('../../../../shared/cross-tenant-transfer/index.js');
  ({ goodsReceiptService } = await import('../goods-receipts/goodsReceiptService.js'));
  productService = await import('../products/productService.js');
  ({ lotService } = await import('../inventory-lot/lotService.js'));
  ({ signingKeyRepository } = await import('./crossTenantRepository.js'));
  for (const db of [A, B]) {
    const v = await db.pool.query<{ v: number }>(`SELECT MAX(version) AS v FROM schema_version`);
    if (Number(v.rows[0].v) < 661) throw new Error(`template schema ${v.rows[0].v} < 661`);
    await ensureSettings(db.pool);
    await openCurrentPeriod(db.pool);
  }
}, 180000);

afterAll(async () => {
  await A?.drop();
  await B?.drop();
}, 120000);

describe('cross-tenant transfer — two real tenant databases', () => {
  it('A dispatches, B imports/verifies/posts, A receives the acknowledgement', async () => {
    const a = A!.pool;
    const b = B!.pool;
    const usersA = await seedUsers(a, 'A');
    const usersB = await seedUsers(b, 'B');
    const stamp = Date.now().toString(36).toUpperCase();

    // ------------------------------------------------------------------ A. identities + trust
    const cardA = await tradingPartnerService.getIdentityCard(a, TENANT_A, admin(usersA));
    const cardB = await tradingPartnerService.getIdentityCard(b, TENANT_B, admin(usersB));
    expect(cardA.keyAlgorithm).toBe('Ed25519');
    expect(cardA.keyFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(crypto.fingerprintPublicKey(cardA.publicKey)).toBe(cardA.keyFingerprint);
    const keyRowA = await signingKeyRepository.getActive(a);
    expect(keyRowA?.privateKeyEncrypted.split('.').length).toBe(3);
    expect(keyRowA?.privateKeyEncrypted).not.toContain(cardA.publicKey);
    expect(JSON.stringify(cardA)).not.toContain('private');
    prove('A', 'identity-cards', { aFingerprint: cardA.keyFingerprint.slice(0, 16), bFingerprint: cardB.keyFingerprint.slice(0, 16), privateKeySealed: true });

    await expect(tradingPartnerService.register(a, TENANT_A, { partnerTenantId: TENANT_A.tenantId, partnerName: 'self', partnerReference: 'self', publicKey: cardA.publicKey, keyAlgorithm: 'Ed25519', keyVersion: 1, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersA))).rejects.toThrow(/cannot register itself/i);
    await expect(tradingPartnerService.register(a, TENANT_A, { partnerTenantId: TENANT_B.tenantId, partnerName: 'bad', partnerReference: 'bad', publicKey: Buffer.from('short').toString('base64'), keyAlgorithm: 'Ed25519', keyVersion: 1, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersA))).rejects.toThrow(/Ed25519/);

    const partnerBinA = await tradingPartnerService.register(a, TENANT_A, { partnerTenantId: cardB.tenantId, partnerName: cardB.tenantName, partnerReference: cardB.tenantSlug, publicKey: cardB.publicKey, keyAlgorithm: 'Ed25519', keyVersion: cardB.keyVersion, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersA));
    const partnerAinB = await tradingPartnerService.register(b, TENANT_B, { partnerTenantId: cardA.tenantId, partnerName: cardA.tenantName, partnerReference: cardA.tenantSlug, publicKey: cardA.publicKey, keyAlgorithm: 'Ed25519', keyVersion: cardA.keyVersion, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersB));
    expect(partnerBinA.trustStatus).toBe('ACTIVE');
    expect(partnerAinB.keyFingerprint).toBe(cardA.keyFingerprint);
    await expect(tradingPartnerService.register(b, TENANT_B, { partnerTenantId: cardA.tenantId, partnerName: 'dup', partnerReference: 'dup', publicKey: cardA.publicKey, keyAlgorithm: 'Ed25519', keyVersion: 1, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_PARTNER_DUPLICATE_KEY' });
    prove('A', 'mutual-trust', { partnerBinA: partnerBinA.id.slice(0, 8), partnerAinB: partnerAinB.id.slice(0, 8), duplicateKeyRejected: true });

    // ------------------------------------------------------------------ A. catalogues
    const barcode1 = `590${stamp.slice(-9).padStart(9, '0')}1`;
    const barcodeAmb = `590${stamp.slice(-9).padStart(9, '0')}4`;
    const aP1 = await createProduct(a, { sku: `A-RICE-${stamp}`, name: 'Rice 5kg', barcode: barcode1, costPrice: 20 });
    const aP2 = await createProduct(a, { sku: `SHARED-OIL-${stamp}`, name: 'Cooking Oil 1L', costPrice: 7.5 });
    const aP3 = await createProduct(a, { sku: `A-ONLY-SPICE-${stamp}`, name: 'Spice Mix 200g', barcode: `590${stamp.slice(-9).padStart(9, '0')}3`, costPrice: 3.25 });
    const aP4 = await createProduct(a, { sku: `A-SOAP-${stamp}`, name: 'Soap Bar', barcode: barcodeAmb, costPrice: 1.1 });
    await receiveLot(a, aP1, `LOT-R1-${stamp}`, 6, 20, usersA.admin, '2027-06-30');
    await receiveLot(a, aP1, `LOT-R2-${stamp}`, 10, 22, usersA.admin, '2027-12-31'); // FEFO: R1 first
    await receiveLot(a, aP2, `LOT-O1-${stamp}`, 50, 7.5, usersA.admin);
    await receiveLot(a, aP3, `LOT-S1-${stamp}`, 10, 3.25, usersA.admin);
    await receiveLot(a, aP4, `LOT-B1-${stamp}`, 10, 1.1, usersA.admin);

    const bP1 = await createProduct(b, { sku: `B-RICE-${stamp}`, name: 'Rice (Beta) 5kg', barcode: barcode1 });
    await receiveLot(b, bP1, `B-LOT-${stamp}`, 3, 19, usersB.admin);
    const bP2 = await createProduct(b, { sku: `SHARED-OIL-${stamp}`, name: 'Cooking Oil (Beta)' }); // SKU match, zero stock
    const bP4a = await createProduct(b, { sku: `B-SOAP-A-${stamp}`, name: 'Soap A', barcode: barcodeAmb });
    const bP4b = await createProduct(b, { sku: `B-SOAP-B-${stamp}`, name: 'Soap B', barcode: barcodeAmb });
    expect(bP1).not.toBe(aP1);
    prove('A', 'catalogues', { aProducts: 4, bProducts: 4, note: 'sender and receiver ids differ; B lacks Spice; two B soaps share one barcode' });

    // ------------------------------------------------------------------ B. dispatch in A
    const clerkA = { userId: usersA.clerk, userRole: 'CASHIER' };
    await expect(dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP1, quantity: 0 }] }, clerkA)).rejects.toThrow();
    const draft = await dispatchService.createDraft(a, {
      partnerId: partnerBinA.id,
      notes: 'Weekly replenishment',
      lines: [
        { productId: aP1, quantity: 10 },
        { productId: aP2, quantity: 5 },
        { productId: aP3, quantity: 3 },
        { productId: aP4, quantity: 2 },
      ],
    }, clerkA);
    expect(draft.status).toBe('DRAFT');
    expect(draft.lines).toHaveLength(4);
    expect(draft.dispatchNumber).toMatch(/^XT-\d{4}-\d{5}$/);

    await expect(dispatchService.exportPackage(a, draft.id, clerkA)).rejects.toMatchObject({ errorCode: 'ERR_CT_DISPATCH_STATUS' });

    const tooMuch = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP3, quantity: 999 }] }, clerkA);
    await expect(dispatchService.dispatch(a, TENANT_A, tooMuch.id, clerkA)).rejects.toThrow(/insufficient|available/i);
    expect(await batchRemaining(a, aP3)).toBe(10);
    const cancelled = await dispatchService.cancel(a, tooMuch.id, 'not enough stock', clerkA);
    expect(cancelled.status).toBe('CANCELLED');
    prove('B', 'insufficient-stock-blocks-dispatch', { requested: 999, available: 10, rolledBack: true });

    const p1Before = await batchRemaining(a, aP1);
    const dispatched = await dispatchService.dispatch(a, TENANT_A, draft.id, clerkA);
    expect(dispatched.status).toBe('DISPATCH_AUTHORIZED');
    expect(dispatched.journalEntryId).toBeTruthy();
    // FEFO: 6 from R1 @20 + 4 from R2 @22 = 208 ; oil 5 @7.5 = 37.5 ; spice 3 @3.25 = 9.75 ; soap 2 @1.1 = 2.2
    const expectedCost = 208 + 37.5 + 9.75 + 2.2;
    expect(dispatched.totalCost).toBeCloseTo(expectedCost, 2);
    expect(await batchRemaining(a, aP1)).toBeCloseTo(p1Before - 10, 4);
    const movesA = await movements(a, draft.id);
    expect(movesA).toEqual([{ type: 'TRANSFER_OUT', qty: 20, count: 5, postsGl: true }]);
    const glA = await journalByAccount(a, { referenceType: 'CROSS_TENANT_DISPATCH', referenceId: draft.id });
    expect(glA.find((x) => x.code === '1350')?.debit).toBeCloseTo(expectedCost, 2);
    expect(glA.find((x) => x.code === '1300')?.credit).toBeCloseTo(expectedCost, 2);
    await expect(dispatchService.dispatch(a, TENANT_A, draft.id, clerkA)).rejects.toMatchObject({ errorCode: 'ERR_CT_DISPATCH_STATUS' });
    const glAgain = await journalByAccount(a, { referenceType: 'CROSS_TENANT_DISPATCH', referenceId: draft.id });
    expect(glAgain).toEqual(glA);
    prove('B', 'dispatch-posted-once', { dispatchNumber: dispatched.dispatchNumber, totalCost: dispatched.totalCost, movements: movesA, gl: glA, fefo: 'R1(6@20)+R2(4@22)' });

    const exported = await dispatchService.exportPackage(a, draft.id, clerkA);
    const pkg = exported.pkg;
    expect(exported.fileName).toBe(`${dispatched.dispatchNumber}.sptx`);
    expect(pkg.format).toBe('SPTX');
    expect(pkg.version).toBe(1);
    expect(pkg.signature.algorithm).toBe('Ed25519');
    expect(pkg.signature.keyFingerprint).toBe(cardA.keyFingerprint);
    expect(JSON.stringify(pkg)).not.toMatch(/private/i);
    expect(crypto.verifyManifestSignature(pkg.manifest, pkg.signature.value, cardA.publicKey)).toBe(true);
    expect(crypto.manifestHashMatches(pkg.manifest, pkg.integrity.manifestSha256)).toBe(true);
    const manifest = pkg.manifest as SptxManifest;
    expect(manifest.destination.tenantId).toBe(TENANT_B.tenantId);
    expect(manifest.lines.map((l) => l.quantityBase)).toEqual([10, 5, 3, 2]);
    expect(manifest.lines[0].unitCost).toBeCloseTo(20.8, 4);
    const afterExport = await dispatchService.getById(a, draft.id);
    expect(afterExport.status).toBe('EXPORTED');
    expect(afterExport.exportCount).toBe(1);
    prove('B', 'signed-package', { fileName: exported.fileName, bytes: Buffer.byteLength(JSON.stringify(pkg)), sha256: pkg.integrity.manifestSha256.slice(0, 16), signatureVerified: true });

    // ------------------------------------------------------------------ C. negative validation in B
    const tampered: SptxPackage = JSON.parse(JSON.stringify(pkg));
    (tampered.manifest as SptxManifest).lines[0].quantityBase = 100;
    const tamperPreview = await importService.validate(b, TENANT_B, tampered);
    expect(tamperPreview.valid).toBe(false);
    expect(tamperPreview.errors.join(' ')).toMatch(/Integrity check failed/);
    expect(tamperPreview.errors.join(' ')).toMatch(/signature is invalid/);
    await expect(importService.importPackage(b, TENANT_B, tampered, {}, clerk(usersB))).rejects.toThrow(/Package rejected/);

    const rehashed: SptxPackage = JSON.parse(JSON.stringify(tampered));
    rehashed.integrity.manifestSha256 = crypto.sha256Hex(Buffer.from(shared.canonicalJsonStringify(rehashed.manifest), 'utf8'));
    const rehashPreview = await importService.validate(b, TENANT_B, rehashed);
    expect(rehashPreview.valid).toBe(false);
    expect(rehashPreview.errors.join(' ')).not.toMatch(/Integrity check failed/);
    expect(rehashPreview.errors.join(' ')).toMatch(/signature is invalid/);

    const wrongDest = await importService.validate(a, TENANT_A, pkg);
    expect(wrongDest.destinationMatches).toBe(false);
    expect(wrongDest.errors.join(' ')).toMatch(/addressed to tenant/);

    const strangerKey = crypto.generateSigningKey();
    const strangerSigned = crypto.signManifest(pkg.manifest, strangerKey.privateKeyEncrypted);
    const stranger: SptxPackage = { ...pkg, signature: { ...pkg.signature, keyFingerprint: strangerKey.fingerprint, value: strangerSigned.signature } };
    const strangerPreview = await importService.validate(b, TENANT_B, stranger);
    expect(strangerPreview.valid).toBe(false);
    expect(strangerPreview.errors.join(' ')).toMatch(/unknown key/);

    const badVersion = { ...pkg, version: 2 };
    const versionPreview = await importService.validate(b, TENANT_B, badVersion);
    expect(versionPreview.errors.join(' ')).toMatch(/Unsupported package version 2/);
    const notSptx = await importService.validate(b, TENANT_B, { hello: 'world' });
    expect(notSptx.errors.join(' ')).toMatch(/Not a SPTX package/);
    const ackAsTransfer = await importService.validate(b, TENANT_B, { ...pkg, kind: 'ACKNOWLEDGEMENT' });
    expect(ackAsTransfer.errors.join(' ')).toMatch(/acknowledgement/i);
    expect(ackAsTransfer.errors.join(' ')).toMatch(/Import acknowledgement/i);
    // Wrappers that operators sometimes save from network/devtools must unwrap to the same envelope.
    const wrappedOk = await importService.validate(b, TENANT_B, { package: pkg });
    expect(wrappedOk.errors.join(' ')).not.toMatch(/Not a SPTX package/);
    expect(wrappedOk.destinationMatches).toBe(true);
    const doubleEncoded = await importService.validate(b, TENANT_B, JSON.stringify(pkg));
    expect(doubleEncoded.destinationMatches).toBe(true);
    await expect(dispatchService.importAcknowledgement(a, TENANT_A, pkg, clerkA)).rejects.toThrow(/transfer package/i);
    const huge = { ...pkg, manifest: { ...(pkg.manifest as SptxManifest), dispatch: { ...(pkg.manifest as SptxManifest).dispatch, notes: 'x'.repeat(shared.SPTX_MAX_PACKAGE_BYTES + 10) } } };
    const hugePreview = await importService.validate(b, TENANT_B, huge);
    expect(hugePreview.errors.join(' ')).toMatch(/exceeds/);
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM cross_tenant_transfer_imports`).then((r) => r.rows[0].n)).toBe(0);
    prove('C', 'rejections', { tampered: tamperPreview.errors, rehashed: rehashPreview.errors, wrongDestination: wrongDest.errors, unknownKey: strangerPreview.errors, badVersion: versionPreview.errors, notSptx: notSptx.errors, oversize: hugePreview.errors, importsPersisted: 0 });

    // Revoked partner key is refused, then reinstated via a fresh registration path is not allowed → rotate instead.
    const revoked = await tradingPartnerService.revoke(b, partnerAinB.id, 'compromised laptop', admin(usersB));
    expect(revoked.trustStatus).toBe('REVOKED');
    const revokedPreview = await importService.validate(b, TENANT_B, pkg);
    expect(revokedPreview.valid).toBe(false);
    expect(revokedPreview.errors.join(' ')).toMatch(/revoked/);
    // Re-register same key (allowed: no ACTIVE record and fingerprint record exists? → duplicate key guard) — so A rotates and B registers the new key.
    await expect(tradingPartnerService.register(b, TENANT_B, { partnerTenantId: cardA.tenantId, partnerName: cardA.tenantName, partnerReference: cardA.tenantSlug, publicKey: cardA.publicKey, keyAlgorithm: 'Ed25519', keyVersion: 1, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_PARTNER_DUPLICATE_KEY' });
    const rotatedKeyA = await tradingPartnerService.rotateSigningKey(a, TENANT_A, admin(usersA), 'key compromise drill');
    expect(rotatedKeyA.version).toBe(2);
    const cardA2 = await tradingPartnerService.getIdentityCard(a, TENANT_A, admin(usersA));
    expect(cardA2.keyFingerprint).toBe(rotatedKeyA.fingerprint);
    const partnerAinB2 = await tradingPartnerService.register(b, TENANT_B, { partnerTenantId: cardA2.tenantId, partnerName: cardA2.tenantName, partnerReference: cardA2.tenantSlug, publicKey: cardA2.publicKey, keyAlgorithm: 'Ed25519', keyVersion: cardA2.keyVersion, allowInbound: true, allowOutbound: true, autoCreateProducts: false }, admin(usersB));
    expect(partnerAinB2.trustStatus).toBe('ACTIVE');
    // The old package (signed with the revoked v1 key) must still be refused…
    const oldKeyPreview = await importService.validate(b, TENANT_B, pkg);
    expect(oldKeyPreview.valid).toBe(false);
    expect(oldKeyPreview.errors.join(' ')).toMatch(/revoked/);
    // …old export still carries the old signature (frozen); A must re-dispatch? No — the export re-signs nothing. Sender re-exports the same frozen manifest,
    // so after rotation A cannot produce a package B accepts for THIS dispatch unless B trusts v1. Business rule: rotation does not invalidate frozen signatures
    // by itself — B's revocation decision does. To continue the flow we reinstate v1 as ACTIVE? Not allowed (REVOKED is terminal). So: new dispatch under v2.
    prove('C', 'revocation-and-rotation', { revokedErrors: revokedPreview.errors, rotatedVersion: rotatedKeyA.version, newPartnerRecord: partnerAinB2.id.slice(0, 8), oldPackageStillRefused: true });

    // Second dispatch under the rotated key (same lines, fresh stock already present)
    const draft2 = await dispatchService.createDraft(a, {
      partnerId: partnerBinA.id,
      notes: 'Weekly replenishment (v2 key)',
      lines: [
        { productId: aP1, quantity: 4 },
        { productId: aP2, quantity: 5 },
        { productId: aP3, quantity: 3 },
        { productId: aP4, quantity: 2 },
      ],
    }, clerkA);
    const dispatched2 = await dispatchService.dispatch(a, TENANT_A, draft2.id, clerkA);
    const pkg2 = (await dispatchService.exportPackage(a, draft2.id, clerkA)).pkg;
    expect(pkg2.signature.keyFingerprint).toBe(cardA2.keyFingerprint);
    expect(pkg2.signature.keyVersion).toBe(2);
    const manifest2 = pkg2.manifest as SptxManifest;
    const dispatchedCost2 = dispatched2.totalCost; // 4 @ 22 (R2 remaining) = 88 + 37.5 + 9.75 + 2.2

    // ------------------------------------------------------------------ D. import into B (idempotent)
    const preview = await importService.validate(b, TENANT_B, pkg2);
    expect(preview.valid).toBe(true);
    expect(preview.signatureVerified).toBe(true);
    expect(preview.lines.map((l) => l.matchStatus)).toEqual(['MATCHED_BARCODE', 'MATCHED_SKU', 'MISSING_FROM_CATALOGUE', 'AMBIGUOUS_MATCH']);
    expect(preview.lines[3].candidates.map((c) => c.productId).sort()).toEqual([bP4a, bP4b].sort());

    const first = await importService.importPackage(b, TENANT_B, pkg2, { fileName: `${dispatched2.dispatchNumber}.sptx` }, clerk(usersB));
    expect(first.created).toBe(true);
    const imp = first.doc;
    expect(imp.transferUuid).toBe(draft2.id);
    expect(imp.status).toBe('PRODUCT_REVIEW_REQUIRED');
    expect(imp.lines.map((l) => l.matchStatus)).toEqual(['MATCHED_BARCODE', 'MATCHED_SKU', 'MISSING_FROM_CATALOGUE', 'AMBIGUOUS_MATCH']);
    expect(imp.lines.map((l) => l.resolutionStatus)).toEqual(['RESOLVED', 'RESOLVED', 'UNRESOLVED', 'UNRESOLVED']);
    expect(imp.lines[0].localProductId).toBe(bP1);
    expect(imp.lines[1].localProductId).toBe(bP2);
    expect(imp.lines.every((l) => l.senderQtyBase === manifest2.lines[l.lineNumber - 1].quantityBase)).toBe(true);
    expect(imp.goodsReceiptId).toBeTruthy();
    expect(imp.goodsReceiptStatus).toBe('DRAFT');
    const grDraft = await goodsReceiptService.getGRById(b, imp.goodsReceiptId!);
    expect(grDraft.items).toHaveLength(2);
    expect(grDraft.gr.purchaseOrderId).toBeNull();
    expect(Number(grDraft.items.find((i) => i.productId === bP1)?.receivedQuantity)).toBe(4);
    expect(Number(grDraft.items.find((i) => i.productId === bP1)?.unitCost)).toBeCloseTo(22, 2);
    const mappings = await importService.listMappings(b, TENANT_A.tenantId);
    expect(mappings.map((m) => m.mappingSource).sort()).toEqual(['AUTO_BARCODE', 'AUTO_SKU']);
    // No stock / GL in B yet
    expect(await batchRemaining(b, bP2)).toBe(0);
    expect(await journalByAccount(b, { referenceType: 'CROSS_TENANT_RECEIPT' })).toEqual([]);
    prove('D', 'import-created', { importId: imp.id.slice(0, 8), status: imp.status, matches: imp.lines.map((l) => l.matchStatus), grn: imp.goodsReceiptNumber, grnItems: grDraft.items.length, mappings: mappings.map((m) => m.mappingSource) });

    const again = await importService.importPackage(b, TENANT_B, pkg2, {}, clerk(usersB));
    expect(again.created).toBe(false);
    expect(again.doc.id).toBe(imp.id);
    const concurrent = await Promise.all([1, 2, 3, 4].map(() => importService.importPackage(b, TENANT_B, pkg2, {}, clerk(usersB))));
    expect(new Set(concurrent.map((r) => r.doc.id)).size).toBe(1);
    expect(concurrent.every((r) => r.created === false)).toBe(true);
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM cross_tenant_transfer_imports WHERE transfer_uuid = $1`, [draft2.id]).then((r) => r.rows[0].n)).toBe(1);
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM goods_receipts WHERE notes LIKE '%' || $1 || '%'`, [draft2.id]).then((r) => r.rows[0].n)).toBe(1);

    // Same UUID, different content, validly signed by A's current key → rejected + audited
    const forgedManifest: SptxManifest = JSON.parse(JSON.stringify(manifest2));
    forgedManifest.lines[1].quantityBase = 500;
    const keyRowA2 = await signingKeyRepository.getActive(a);
    const forgedSig = crypto.signManifest(forgedManifest, keyRowA2!.privateKeyEncrypted);
    const forged: SptxPackage = { ...pkg2, manifest: forgedManifest, integrity: { algorithm: 'SHA-256', manifestSha256: forgedSig.manifestSha256 }, signature: { ...pkg2.signature, value: forgedSig.signature } };
    expect(crypto.verifyManifestSignature(forgedManifest, forgedSig.signature, cardA2.publicKey)).toBe(true);
    await expect(importService.importPackage(b, TENANT_B, forged, {}, clerk(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_IMPORT_CONFLICT' });
    expect(await auditCount(b, 'conflict')).toBeGreaterThanOrEqual(1);
    prove('D', 'idempotent-and-conflict', { reimportReturnsExisting: true, concurrentDistinctIds: 1, importsForUuid: 1, grnsForUuid: 1, conflictRejected: true, conflictAudited: true });

    // Concurrent FIRST import of a brand-new transfer: exactly one row wins.
    const draft3 = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP2, quantity: 1 }] }, clerkA);
    await dispatchService.dispatch(a, TENANT_A, draft3.id, clerkA);
    const pkg3 = (await dispatchService.exportPackage(a, draft3.id, clerkA)).pkg;
    const race = await Promise.allSettled([1, 2, 3, 4, 5].map(() => importService.importPackage(b, TENANT_B, pkg3, {}, clerk(usersB))));
    const fulfilled = race.filter((r): r is PromiseFulfilledResult<{ doc: typeof imp; created: boolean }> => r.status === 'fulfilled');
    expect(fulfilled.length).toBe(5);
    expect(fulfilled.filter((r) => r.value.created).length).toBe(1);
    expect(new Set(fulfilled.map((r) => r.value.doc.id)).size).toBe(1);
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM cross_tenant_transfer_imports WHERE transfer_uuid = $1`, [draft3.id]).then((r) => r.rows[0].n)).toBe(1);
    prove('D', 'concurrent-first-import', { attempts: 5, created: 1, distinctImportIds: 1 });

    // ------------------------------------------------------------------ E. product resolution
    const lineSpice = imp.lines[2];
    const lineSoap = imp.lines[3];
    await expect(importService.createProductForLine(b, imp.id, lineSpice.id, {}, clerk(usersB))).rejects.toMatchObject({ statusCode: 403 });
    const productsBefore = await b.query(`SELECT COUNT(*)::int AS n FROM products`).then((r) => r.rows[0].n);
    const afterCreate = await importService.createProductForLine(b, imp.id, lineSpice.id, { sellingPrice: 5 }, manager(usersB));
    const spiceLine = afterCreate.lines[2];
    expect(spiceLine.resolutionStatus).toBe('RESOLVED');
    expect(spiceLine.matchStatus).toBe('MATCHED_MANUAL');
    expect(spiceLine.localProductId).toBeTruthy();
    const newProduct = await b.query(`SELECT sku, name, barcode, cost_price, selling_price, is_taxable, reorder_level FROM products WHERE id = $1`, [spiceLine.localProductId]);
    expect(newProduct.rows[0].sku).toBe(`A-ONLY-SPICE-${stamp}`);
    expect(Number(newProduct.rows[0].cost_price)).toBe(0); // cost comes from the receipt, never copied
    expect(Number(newProduct.rows[0].selling_price)).toBe(5); // receiver decision
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM products`).then((r) => r.rows[0].n)).toBe(productsBefore + 1);
    expect(await batchRemaining(b, spiceLine.localProductId!)).toBe(0);
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM stock_movements WHERE product_id = $1`, [spiceLine.localProductId]).then((r) => r.rows[0].n)).toBe(0);
    expect(await journalByAccount(b, { referenceType: 'CROSS_TENANT_RECEIPT' })).toEqual([]);
    await expect(importService.createProductForLine(b, imp.id, lineSpice.id, {}, manager(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_LINE_RESOLVED' });
    prove('E', 'create-product-manager-approval', { clerkForbidden: true, created: newProduct.rows[0], noStockNoMovementsNoJournals: true });

    await expect(importService.mapLine(b, imp.id, lineSoap.id, { localProductId: randomUUID(), confirmUomMismatch: false }, clerk(usersB))).rejects.toThrow(/not found/i);
    const afterMap = await importService.mapLine(b, imp.id, lineSoap.id, { localProductId: bP4b, confirmUomMismatch: false }, clerk(usersB));
    expect(afterMap.lines[3].localProductId).toBe(bP4b);
    expect(afterMap.status).toBe('READY_FOR_VERIFICATION');
    const grAfterResolve = await goodsReceiptService.getGRById(b, imp.goodsReceiptId!);
    expect(grAfterResolve.items).toHaveLength(4);
    const mappings2 = await importService.listMappings(b, TENANT_A.tenantId);
    expect(mappings2.map((m) => m.mappingSource).sort()).toEqual(['AUTO_BARCODE', 'AUTO_SKU', 'CREATED_FROM_IMPORT', 'MANUAL_MAP']);
    prove('E', 'map-ambiguous', { mappedTo: bP4b.slice(0, 8), status: afterMap.status, grnItems: grAfterResolve.items.length, mappings: mappings2.map((m) => `${m.senderSku}→${m.localSku}:${m.mappingSource}`) });

    // Mapping memory: a new dispatch of the same products resolves everything via MAPPING, no review needed.
    const draft4 = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP3, quantity: 1 }, { productId: aP4, quantity: 1 }] }, clerkA);
    await dispatchService.dispatch(a, TENANT_A, draft4.id, clerkA);
    const pkg4 = (await dispatchService.exportPackage(a, draft4.id, clerkA)).pkg;
    const imp4 = (await importService.importPackage(b, TENANT_B, pkg4, {}, clerk(usersB))).doc;
    expect(imp4.lines.map((l) => l.matchStatus)).toEqual(['MATCHED_MAPPING', 'MATCHED_MAPPING']);
    expect(imp4.status).toBe('READY_FOR_VERIFICATION');
    await importService.cancel(b, imp4.id, 'test cleanup', manager(usersB));
    expect((await importService.getById(b, imp4.id)).status).toBe('CANCELLED');
    expect((await goodsReceiptService.getGRById(b, imp4.goodsReceiptId!)).gr.status).toBe('CANCELLED');
    prove('E', 'mapping-memory-and-cancel', { secondImportMatches: imp4.lines.map((l) => l.matchStatus), cancelledGrn: true });

    // ------------------------------------------------------------------ F. verification + discrepancies
    await expect(goodsReceiptService.finalizeGR(b, imp.goodsReceiptId!)).rejects.toMatchObject({ errorCode: 'ERR_CT_IMPORT_NOT_POSTABLE' });
    const [l1, l2, l3, l4] = (await importService.getById(b, imp.id)).lines;
    await expect(importService.verifyLine(b, imp.id, l1.id, { observedQty: 4, acceptedQty: 5 }, clerk(usersB))).rejects.toThrow(/cannot exceed/);
    await expect(importService.verifyLine(b, imp.id, l1.id, { observedQty: 9, acceptedQty: 9 }, clerk(usersB))).rejects.toThrow(/sender-dispatched quantity/);
    let v = await importService.verifyLine(b, imp.id, l1.id, { observedQty: 4, acceptedQty: 4 }, clerk(usersB));
    expect(v.status).toBe('RECEIVING_IN_PROGRESS');
    v = await importService.verifyLine(b, imp.id, l2.id, { observedQty: 4, acceptedQty: 4 }, clerk(usersB)); // shortage 1
    expect(v.lines[1].discrepancies.map((d) => d.discrepancyType)).toEqual(['SHORTAGE']);
    expect(v.lines[1].discrepancies[0].difference).toBe(-1);
    v = await importService.verifyLine(b, imp.id, l3.id, { observedQty: 3, acceptedQty: 2, discrepancies: [{ type: 'DAMAGE', quantity: 1, notes: 'crushed carton' }] }, clerk(usersB));
    expect(v.lines[2].discrepancies.map((d) => d.discrepancyType)).toEqual(['DAMAGE']);
    expect(v.lines[2].rejectedQty).toBe(1);
    v = await importService.verifyLine(b, imp.id, l4.id, { observedQty: 2, acceptedQty: 2 }, clerk(usersB));
    expect(v.status).toBe('DISCREPANCY_REVIEW');
    expect(v.summary.openDiscrepancies).toBe(2);
    expect(v.summary.acceptedQtyTotal).toBe(12);
    expect(v.summary.dispatchedQtyTotal).toBe(14);
    // Sender quantities untouched
    expect(v.lines.map((l) => l.senderQtyBase)).toEqual([4, 5, 3, 2]);
    const grVerified = await goodsReceiptService.getGRById(b, imp.goodsReceiptId!);
    expect(grVerified.items.map((i) => Number(i.receivedQuantity)).sort((x, y) => x - y)).toEqual([2, 2, 4, 4]);
    await expect(goodsReceiptService.finalizeGR(b, imp.goodsReceiptId!)).rejects.toMatchObject({ errorCode: 'ERR_CT_IMPORT_NOT_POSTABLE' });
    prove('F', 'verification', { status: v.status, lines: v.lines.map((l) => ({ n: l.lineNumber, dispatched: l.senderQtyBase, observed: l.observedQty, accepted: l.acceptedQty, disc: l.discrepancies.map((d) => d.discrepancyType) })), grnQty: grVerified.items.map((i) => Number(i.receivedQuantity)), finalizeBlocked: true });

    const open = v.lines.flatMap((l) => l.discrepancies).filter((d) => d.status === 'OPEN');
    await expect(importService.decideDiscrepancy(b, imp.id, open[0].id, { decision: 'APPROVED' }, clerk(usersB))).rejects.toMatchObject({ statusCode: 403 });
    // Segregation of duties: the clerk recorded them — a manager who did not record may approve.
    let d = await importService.decideDiscrepancy(b, imp.id, open[0].id, { decision: 'APPROVED', resolutionNotes: 'carrier shortage noted' }, manager(usersB));
    expect(d.status).toBe('DISCREPANCY_REVIEW');
    d = await importService.decideDiscrepancy(b, imp.id, open[1].id, { decision: 'APPROVED', resolutionNotes: 'damage photographed' }, manager(usersB));
    expect(d.status).toBe('RECEIVED_PENDING_POSTING');
    await expect(importService.decideDiscrepancy(b, imp.id, open[1].id, { decision: 'APPROVED' }, manager(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_DISCREPANCY_DECIDED' });
    // Timeline order is deterministic even when the approval and the status change share one transaction:
    // the second DISCREPANCY_APPROVED must precede STATUS_CHANGED→RECEIVED_PENDING_POSTING.
    const tl = await b.query<{ event_type: string; to_status: string | null }>(
      `SELECT event_type, to_status FROM cross_tenant_transfer_events WHERE scope = 'IMPORT' AND entity_id = $1 ORDER BY created_at ASC`,
      [imp.id],
    );
    const seq = tl.rows.map((r) => `${r.event_type}${r.to_status ? '→' + r.to_status : ''}`);
    const lastApproval = seq.lastIndexOf('DISCREPANCY_APPROVED');
    const pendingPosting = seq.indexOf('STATUS_CHANGED→RECEIVED_PENDING_POSTING');
    expect(pendingPosting).toBeGreaterThan(lastApproval);
    prove('F', 'discrepancy-approval', { clerkForbidden: true, approvedBy: 'manager', status: d.status, timelineOrdered: pendingPosting > lastApproval, timeline: seq });

    // ------------------------------------------------------------------ G. posting via the existing GRN engine
    const bP1Before = await batchRemaining(b, bP1);
    const expectedReceiptValue = 4 * 22 + 4 * 7.5 + 2 * 3.25 + 2 * 1.1;
    // No acknowledgement before posting: accepted quantities are still changeable at RECEIVED_PENDING_POSTING.
    await expect(importService.buildAcknowledgement(b, TENANT_B, imp.id, clerk(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_ACK_NOT_FINAL' });
    const finalized = await goodsReceiptService.finalizeGR(b, imp.goodsReceiptId!);
    expect(finalized.gr.status).toBe('COMPLETED');
    const posted = await importService.getById(b, imp.id);
    expect(posted.status).toBe('RECEIVED_POSTED');
    expect(posted.postedAt).toBeTruthy();
    expect(await batchRemaining(b, bP1)).toBeCloseTo(bP1Before + 4, 4);
    expect(await batchRemaining(b, bP2)).toBe(4);
    expect(await batchRemaining(b, spiceLine.localProductId!)).toBe(2);
    expect(await batchRemaining(b, bP4b)).toBe(2);
    expect(await batchRemaining(b, bP4a)).toBe(0);
    const lotNumbers = await b.query<{ batch_number: string; product_id: string }>(`SELECT batch_number, product_id FROM inventory_batches WHERE goods_receipt_id = $1`, [imp.goodsReceiptId]);
    expect(lotNumbers.rows.find((r) => r.product_id === bP1)?.batch_number).toBe(manifest2.lines[0].lotNumber);
    const glB = await journalByAccount(b, { referenceType: 'CROSS_TENANT_RECEIPT', referenceId: imp.goodsReceiptId! });
    expect(glB.find((x) => x.code === '1300')?.debit).toBeCloseTo(expectedReceiptValue, 2);
    expect(glB.find((x) => x.code === '1350')?.credit).toBeCloseTo(expectedReceiptValue, 2);
    expect(await journalByAccount(b, { referenceType: 'GOODS_RECEIPT', referenceId: imp.goodsReceiptId! })).toEqual([]); // no GR/IR, no AP
    expect(await b.query(`SELECT COUNT(*)::int AS n FROM supplier_invoices WHERE grn_id = $1`, [imp.goodsReceiptId]).then((r) => r.rows[0].n).catch(() => 0)).toBe(0);
    const movesB = await movements(b, imp.goodsReceiptId!);
    expect(movesB).toEqual([expect.objectContaining({ type: 'GOODS_RECEIPT', qty: 12 })]);
    await expect(goodsReceiptService.finalizeGR(b, imp.goodsReceiptId!)).rejects.toThrow(/already completed|already posted/i);
    expect(await journalByAccount(b, { referenceType: 'CROSS_TENANT_RECEIPT', referenceId: imp.goodsReceiptId! })).toEqual(glB);
    await expect(importService.verifyLine(b, imp.id, l1.id, { observedQty: 4, acceptedQty: 4 }, clerk(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_IMPORT_STATUS' });
    // Sender 1350 DR vs receiver 1350 CR differ exactly by the unaccepted value (shortage 1 oil + damage 1 spice) — visible for finance settlement.
    const senderClearing = dispatchedCost2;
    const receiverClearing = glB.find((x) => x.code === '1350')?.credit ?? 0;
    expect(senderClearing - receiverClearing).toBeCloseTo(7.5 + 3.25, 2);
    prove('G', 'posted-once-through-grn', { grn: finalized.gr.grNumber, importStatus: posted.status, glB, movesB, senderClearing, receiverClearing, settlementGap: senderClearing - receiverClearing, lotCarriedOver: lotNumbers.rows.length });

    const recon = await importService.reconciliation(b, imp.id);
    expect(recon.goodsReceipt?.status).toBe('COMPLETED');
    expect(recon.journal?.lines.map((l) => l.accountCode)).toEqual(['1300', '1350']);
    expect(recon.lines.map((l) => l.variance)).toEqual([0, -1, 0, 0]);
    expect(recon.events.map((e) => e.eventType)).toContain('IMPORT_POSTED');
    prove('G', 'reconciliation-view', { events: recon.events.map((e) => e.eventType), lines: recon.lines });

    // Acknowledgement back to A (including { package: … } wrapper normalize)
    const ack = await importService.buildAcknowledgement(b, TENANT_B, imp.id, clerk(usersB));
    expect(ack.pkg.kind).toBe('ACKNOWLEDGEMENT');
    expect(ack.pkg.signature.keyFingerprint).toBe(cardB.keyFingerprint);
    expect(shared.acknowledgementPackagePreflightError(ack.pkg)).toBeNull();
    expect(shared.acknowledgementPackagePreflightError(pkg)).toMatch(/transfer package/i);
    const ackInA = await dispatchService.importAcknowledgement(a, TENANT_A, { package: ack.pkg }, clerkA);
    expect(ackInA.status).toBe('ACKNOWLEDGED');
    expect(ackInA.acknowledgement?.receiverStatus).toBe('RECEIVED_POSTED');
    expect(ackInA.acknowledgement?.acceptedQtyTotal).toBe(12);
    expect(ackInA.acknowledgement?.dispatchedQtyTotal).toBe(14);
    expect(ackInA.acknowledgement?.discrepancyCount).toBe(2);
    const ackTampered = JSON.parse(JSON.stringify(ack.pkg));
    ackTampered.manifest.lines[0].acceptedQty = 99;
    await expect(dispatchService.importAcknowledgement(a, TENANT_A, ackTampered, clerkA)).rejects.toThrow(/integrity/i);
    await expect(dispatchService.importAcknowledgement(b, TENANT_B, ack.pkg, clerk(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_WRONG_DESTINATION' });
    prove('G', 'acknowledgement', { senderStatus: ackInA.status, ack: ackInA.acknowledgement, tamperedRejected: true, wrongDestinationRejected: true });

    // Audit trails on both sides
    expect(await auditCount(a, 'cross-tenant')).toBeGreaterThanOrEqual(4);
    expect(await auditCount(b, 'cross-tenant')).toBeGreaterThanOrEqual(6);
    const eventsA = await a.query<{ event_type: string }>(`SELECT event_type FROM cross_tenant_transfer_events WHERE entity_id = $1 ORDER BY created_at`, [draft2.id]);
    expect(eventsA.rows.map((r) => r.event_type)).toEqual(['DISPATCH_CREATED', 'DISPATCH_AUTHORIZED', 'DISPATCH_EXPORTED', 'DISPATCH_ACKNOWLEDGED']);
    prove('G', 'audit', { auditA: await auditCount(a, 'cross-tenant'), auditB: await auditCount(b, 'cross-tenant'), dispatchEvents: eventsA.rows.map((r) => r.event_type) });

    // ------------------------------------------------------------------ H. same sender lot received twice + UoM mismatch survives verification
    // A still holds 2 of rice in LOT-R2; B already has an inventory_batches row "LOT-R2" for bP1 from the first receipt.
    const r2Lot = manifest2.lines[0].lotNumber;
    expect(r2Lot).toBe(`LOT-R2-${stamp}`);
    const bOilKg = await createProduct(b, { sku: `B-OIL-KG-${stamp}`, name: 'Cooking Oil (kg)' });
    const otherUom = await b.query<{ id: string }>(`SELECT u.id FROM uoms u WHERE u.id <> (SELECT base_uom_id FROM products WHERE id = $1) LIMIT 1`, [bOilKg]);
    await b.query(`UPDATE products SET base_uom_id = $2 WHERE id = $1`, [bOilKg, otherUom.rows[0].id]);
    const draft5 = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP1, quantity: 2 }, { productId: aP2, quantity: 1 }] }, clerkA);
    await dispatchService.dispatch(a, TENANT_A, draft5.id, clerkA);
    const pkg5 = (await dispatchService.exportPackage(a, draft5.id, clerkA)).pkg;
    expect((pkg5.manifest as SptxManifest).lines[0].lotNumber).toBe(r2Lot);
    const imp5 = (await importService.importPackage(b, TENANT_B, pkg5, {}, clerk(usersB))).doc;
    expect(imp5.lines.map((l) => l.matchStatus)).toEqual(['MATCHED_MAPPING', 'MATCHED_MAPPING']);
    // Re-map oil to a product whose base unit differs: refused without confirmation, recorded as UOM_MISMATCH when confirmed.
    await expect(importService.mapLine(b, imp5.id, imp5.lines[1].id, { localProductId: bOilKg, confirmUomMismatch: false }, clerk(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_UOM_MISMATCH' });
    let h = await importService.mapLine(b, imp5.id, imp5.lines[1].id, { localProductId: bOilKg, confirmUomMismatch: true }, clerk(usersB));
    expect(h.lines[1].discrepancies.map((d) => d.discrepancyType)).toEqual(['UOM_MISMATCH']);
    // Re-mapping to a compatible product clears it again; re-map back to keep it for the rest of the flow.
    h = await importService.mapLine(b, imp5.id, imp5.lines[1].id, { localProductId: bP2, confirmUomMismatch: false }, clerk(usersB));
    expect(h.lines[1].discrepancies).toEqual([]);
    h = await importService.mapLine(b, imp5.id, imp5.lines[1].id, { localProductId: bOilKg, confirmUomMismatch: true }, clerk(usersB));
    // The GRN draft item follows the re-map: product changed, sender lot preserved, no stray item for the old product.
    const grRemapped = await goodsReceiptService.getGRById(b, h.goodsReceiptId!);
    expect(grRemapped.items).toHaveLength(2);
    expect(grRemapped.items.map((i) => i.productId).sort()).toEqual([bP1, bOilKg].sort());
    expect(grRemapped.items.find((i) => i.productId === bOilKg)?.batchNumber).toBe((pkg5.manifest as SptxManifest).lines[1].lotNumber);
    expect(h.lines[1].goodsReceiptItemId).toBe(grRemapped.items.find((i) => i.productId === bOilKg)?.id);
    h = await importService.verifyLine(b, imp5.id, imp5.lines[0].id, { observedQty: 2, acceptedQty: 2 }, clerk(usersB));
    h = await importService.verifyLine(b, imp5.id, imp5.lines[1].id, { observedQty: 1, acceptedQty: 1 }, clerk(usersB));
    expect(h.status).toBe('DISCREPANCY_REVIEW');
    expect(h.lines[1].discrepancies.map((d) => `${d.discrepancyType}:${d.status}`)).toEqual(['UOM_MISMATCH:OPEN']);
    const uomDisc = h.lines[1].discrepancies[0];
    h = await importService.decideDiscrepancy(b, imp5.id, uomDisc.id, { decision: 'APPROVED', resolutionNotes: 'unit confirmed by stores manager' }, manager(usersB));
    expect(h.status).toBe('RECEIVED_PENDING_POSTING');
    const bP1BeforeH = await batchRemaining(b, bP1);
    const finalizedH = await goodsReceiptService.finalizeGR(b, imp5.goodsReceiptId!);
    expect(finalizedH.gr.status).toBe('COMPLETED');
    expect((await importService.getById(b, imp5.id)).status).toBe('RECEIVED_POSTED');
    expect(await batchRemaining(b, bP1)).toBeCloseTo(bP1BeforeH + 2, 4);
    const riceBatches = await b.query<{ batch_number: string; remaining_quantity: string }>(`SELECT batch_number, remaining_quantity::text FROM inventory_batches WHERE product_id = $1 AND batch_number LIKE $2 ORDER BY created_at`, [bP1, `${r2Lot}%`]);
    expect(riceBatches.rows.map((r) => r.batch_number)).toEqual([r2Lot, `${r2Lot}/${(pkg5.manifest as SptxManifest).dispatch.dispatchNumber}`]);
    expect((await importService.getById(b, imp5.id)).lines[0].senderLotNumber).toBe(r2Lot); // sender lot preserved on the import line
    prove('H', 'same-lot-twice-and-uom-mismatch', { receiverBatches: riceBatches.rows, uomDiscrepancy: { type: uomDisc.discrepancyType, survivedVerification: true, approved: true }, importStatus: 'RECEIVED_POSTED' });

    // ------------------------------------------------------------------ I. expiry-tracked goods whose dispatch spans two lots (manifest carries no lot/expiry)
    // The receiver's BR-INV-011 holds the line; the operator records the observed expiry during verification and the hold lifts.
    const barcodeTea = `590${stamp.slice(-9).padStart(9, '0')}7`;
    const aP5 = await createProduct(a, { sku: `A-TEA-${stamp}`, name: 'Tea 250g', barcode: barcodeTea, costPrice: 2, trackExpiry: true });
    await receiveLot(a, aP5, `LOT-T1-${stamp}`, 2, 2, usersA.admin, '2027-03-31');
    await receiveLot(a, aP5, `LOT-T2-${stamp}`, 5, 2, usersA.admin, '2027-09-30');
    const bP5 = await createProduct(b, { sku: `B-TEA-${stamp}`, name: 'Tea (Beta) 250g', barcode: barcodeTea, trackExpiry: true });
    const draft6 = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP5, quantity: 4 }] }, clerkA);
    await dispatchService.dispatch(a, TENANT_A, draft6.id, clerkA);
    const pkg6 = (await dispatchService.exportPackage(a, draft6.id, clerkA)).pkg;
    const teaLine = (pkg6.manifest as SptxManifest).lines[0];
    expect(teaLine.lotNumber).toBeNull(); // two FEFO layers → no single lot on the manifest line
    expect(teaLine.expiryDate).toBeNull();
    const imp6 = (await importService.importPackage(b, TENANT_B, pkg6, {}, clerk(usersB))).doc;
    expect(imp6.lines[0].matchStatus).toBe('MATCHED_BARCODE');
    expect(imp6.lines[0].resolutionStatus).toBe('HELD');
    expect(imp6.lines[0].holdReason).toMatch(/^Receiving rule: .*BR-INV-011/);
    expect(imp6.status).toBe('PRODUCT_REVIEW_REQUIRED');
    expect(imp6.goodsReceiptId).toBeNull();
    // Still no expiry → the receiving rule is surfaced verbatim and nothing is persisted.
    await expect(importService.verifyLine(b, imp6.id, imp6.lines[0].id, { observedQty: 4, acceptedQty: 4 }, clerk(usersB))).rejects.toThrow(/BR-INV-011/);
    expect((await importService.getById(b, imp6.id)).lines[0].resolutionStatus).toBe('HELD');
    let i6 = await importService.verifyLine(b, imp6.id, imp6.lines[0].id, { observedQty: 4, acceptedQty: 4, observedLotNumber: `RCV-T-${stamp}`, observedExpiryDate: '2027-03-31' }, clerk(usersB));
    expect(i6.lines[0].resolutionStatus).toBe('RESOLVED');
    expect(i6.lines[0].holdReason).toBeNull();
    expect(i6.status).toBe('RECEIVED_PENDING_POSTING');
    expect(i6.goodsReceiptId).toBeTruthy();
    const grTea = await goodsReceiptService.getGRById(b, i6.goodsReceiptId!);
    expect(grTea.items).toHaveLength(1);
    expect(grTea.items[0].batchNumber).toBe(`RCV-T-${stamp}`);
    expect(String(grTea.items[0].expiryDate).slice(0, 10)).toBe('2027-03-31');
    await goodsReceiptService.finalizeGR(b, i6.goodsReceiptId!);
    i6 = await importService.getById(b, imp6.id);
    expect(i6.status).toBe('RECEIVED_POSTED');
    expect(await batchRemaining(b, bP5)).toBe(4);
    prove('I', 'held-by-receiving-rule-released-by-verification', { manifestLot: teaLine.lotNumber, holdReason: imp6.lines[0].holdReason, withoutExpiryRejected: true, afterVerify: i6.status, receiverBatch: grTea.items[0].batchNumber });

    // ------------------------------------------------------------------ J. "create product" for a sender unit the receiver's catalogue does not have
    // The product engine resolves an unknown unit name to the tenant default (EACH). Creating the product must not
    // silently turn "1 tray" into "1 each": refused + rolled back unless the operator confirms, then recorded as UOM_MISMATCH.
    const trayUomName = `Tray-${stamp}`;
    const trayUomSymbol = `try${stamp.slice(-3)}`;
    const trayUom = await a.query<{ id: string }>(`INSERT INTO uoms (name, symbol, type) VALUES ($1, $2, 'QUANTITY') RETURNING id`, [trayUomName, trayUomSymbol]);
    const aP6 = await createProduct(a, { sku: `A-EGGS-${stamp}`, name: 'Eggs (tray of 30)', costPrice: 6 });
    await a.query(`UPDATE products SET base_uom_id = $2 WHERE id = $1`, [aP6, trayUom.rows[0].id]);
    await a.query(`UPDATE product_uoms SET uom_id = $2 WHERE product_id = $1 AND is_default = TRUE`, [aP6, trayUom.rows[0].id]);
    await receiveLot(a, aP6, `LOT-E1-${stamp}`, 10, 6, usersA.admin);
    const draft7 = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP6, quantity: 3 }] }, clerkA);
    await dispatchService.dispatch(a, TENANT_A, draft7.id, clerkA);
    const pkg7 = (await dispatchService.exportPackage(a, draft7.id, clerkA)).pkg;
    expect((pkg7.manifest as SptxManifest).lines[0].baseUom).toBe(trayUomSymbol); // manifest carries COALESCE(symbol, name)
    expect((await b.query(`SELECT 1 FROM uoms WHERE LOWER(name) = LOWER($1) OR LOWER(symbol) = LOWER($2)`, [trayUomName, trayUomSymbol])).rowCount).toBe(0);
    const imp7 = (await importService.importPackage(b, TENANT_B, pkg7, {}, clerk(usersB))).doc;
    expect(imp7.lines[0].matchStatus).toBe('MISSING_FROM_CATALOGUE');
    await expect(importService.createProductForLine(b, imp7.id, imp7.lines[0].id, {}, manager(usersB))).rejects.toMatchObject({ errorCode: 'ERR_CT_UOM_MISMATCH' });
    expect((await b.query(`SELECT 1 FROM products WHERE sku = $1`, [`A-EGGS-${stamp}`])).rowCount).toBe(0); // create rolled back
    expect((await importService.getById(b, imp7.id)).lines[0].resolutionStatus).toBe('UNRESOLVED');
    const j = await importService.createProductForLine(b, imp7.id, imp7.lines[0].id, { confirmUomMismatch: true }, manager(usersB));
    expect(j.lines[0].resolutionStatus).toBe('RESOLVED');
    expect(j.lines[0].matchStatus).toBe('MATCHED_MANUAL');
    expect(j.lines[0].discrepancies.map((d) => `${d.discrepancyType}:${d.status}`)).toEqual(['UOM_MISMATCH:OPEN']);
    const createdEggs = await b.query<{ base: string }>(`SELECT COALESCE(u.symbol, u.name) AS base FROM products p JOIN uoms u ON u.id = p.base_uom_id WHERE p.sku = $1`, [`A-EGGS-${stamp}`]);
    expect(createdEggs.rowCount).toBe(1);
    expect(createdEggs.rows[0].base.toLowerCase()).not.toBe(trayUomSymbol.toLowerCase());
    // Counter-case: a sender unit the receiver DOES have (matched by symbol, e.g. "ea" → EACH) creates a compatible product with no discrepancy.
    const eaInB = await b.query<{ symbol: string | null; name: string }>(`SELECT symbol, name FROM uoms WHERE UPPER(name) IN ('EACH','EA') OR LOWER(symbol) = 'ea' LIMIT 1`);
    expect(eaInB.rowCount).toBe(1);
    const aP7 = await createProduct(a, { sku: `A-CUPS-${stamp}`, name: 'Paper cups', costPrice: 1 });
    await receiveLot(a, aP7, `LOT-C1-${stamp}`, 10, 1, usersA.admin);
    const draft8 = await dispatchService.createDraft(a, { partnerId: partnerBinA.id, lines: [{ productId: aP7, quantity: 2 }] }, clerkA);
    await dispatchService.dispatch(a, TENANT_A, draft8.id, clerkA);
    const pkg8 = (await dispatchService.exportPackage(a, draft8.id, clerkA)).pkg;
    const imp8 = (await importService.importPackage(b, TENANT_B, pkg8, {}, clerk(usersB))).doc;
    const j8 = await importService.createProductForLine(b, imp8.id, imp8.lines[0].id, {}, manager(usersB));
    expect(j8.lines[0].resolutionStatus).toBe('RESOLVED');
    expect(j8.lines[0].discrepancies).toEqual([]);
    // The GRN draft belongs to the import: cancelling it directly from the receipts screen is refused;
    // cancelling the import cancels the draft with it.
    expect(j8.goodsReceiptId).toBeTruthy();
    await expect(goodsReceiptService.cancelGR(b, j8.goodsReceiptId!)).rejects.toMatchObject({ errorCode: 'ERR_CT_GRN_OWNED_BY_IMPORT' });
    expect((await goodsReceiptService.getGRById(b, j8.goodsReceiptId!)).gr.status).toBe('DRAFT');
    const j8Cancelled = await importService.cancel(b, imp8.id, 'test: cancelled by receiver', manager(usersB));
    expect(j8Cancelled.status).toBe('CANCELLED');
    expect((await goodsReceiptService.getGRById(b, j8.goodsReceiptId!)).gr.status).toBe('CANCELLED');
    prove('J', 'create-product-unknown-sender-unit', { senderUnit: trayUomSymbol, refusedWithoutConfirm: true, rolledBack: true, createdBaseUnit: createdEggs.rows[0].base, discrepancies: j.lines[0].discrepancies.map((d) => d.discrepancyType), compatibleUnitCreatesCleanly: { senderUnit: (pkg8.manifest as SptxManifest).lines[0].baseUom, discrepancies: j8.lines[0].discrepancies.length }, grnDraftOwnedByImport: { directCancelRefused: true, cancelViaImport: j8Cancelled.status } });

    const payload = {
      title: 'PROOF_CROSS_TENANT_TRANSFER_TWO_TENANT_REALPG',
      runAt: new Date().toISOString(),
      verdict: 'PASS',
      databases: { senderA: A!.name, receiverB: B!.name, template: 'pos_template@661' },
      tenants: { A: TENANT_A, B: TENANT_B },
      sections: evidence,
    };
    writeFileSync(path.join(repoRoot, 'PROOF_CROSS_TENANT_TRANSFER_TWO_TENANT_REALPG.json'), JSON.stringify(payload, null, 2));
  }, 180000);
});
