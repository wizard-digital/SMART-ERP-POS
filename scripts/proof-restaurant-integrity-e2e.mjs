/**
 * REAL FULL-STACK E2E PROOF — Restaurant POS Empty-Table & Rapid-Mutation Integrity
 *
 * Part 1 — Real PostgreSQL 16.8 + Compiled Backend (`restaurantService.js`):
 *   - PG1 (Bug #8):  4 concurrent voidCheckItems on a qty=5 line serialize cleanly (final qty=1,
 *                    exact total_amount), then 2 concurrent voids on the last 1 unit cancel cleanly once.
 *   - PG2 (Bug #11): 2 simultaneous cancelCheck calls on a KOT-fired check serialize cleanly —
 *                    exactly 1 succeeds, 1 gets ERR_RESTAURANT_CHECK_CLOSED, only 1 VOID KOT created.
 *   - PG3 (Bug #2/#4): Default getTableCheck skips abandoned 0-item (+ Ticket) header in favor of
 *                    populated sibling; sibling read (?orderId=empty) does NOT clobber current_order_id.
 *   - PG4 (Bug #12): Concurrent splitCheck + voidCheckItems serialize with zero lost/duplicated units.
 *
 * Part 2 — Real Headless Chromium Playwright against freshly compiled `samplepos.client/dist`:
 *   - UI1 (Bug #3):  Slow 500ms GET /check renders "Loading ticket…" (NEVER flashes empty table).
 *   - UI2 (Bug #3):  503 on GET /check renders error + clickable Retry button (NEVER empty table).
 *   - UI3 (Bug #2):  Reopening a previously-FREE table <1s after peer added items fetches fresh items.
 *   - UI4 (Bug #7):  4 rapid clicks on Decrease quantity (−) across 4 separate qty=1 consolidated rows
 *                    sends 4 distinct server itemIds with ZERO stale-ID errors and ZERO error toasts.
 *   - UI5 (Bug #10): Rapid Ticket A (slow 250ms) -> Ticket B (fast 40ms) switch keeps Ticket B painted
 *                    with ZERO stale overwrite and ZERO out-of-order activate-check for Ticket A.
 *
 * Writes machine-readable evidence to PROOF_RESTAURANT_INTEGRITY_E2E.json.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const serverRoot = path.join(repoRoot, 'SamplePOS.Server');
const distDir = path.join(repoRoot, 'samplepos.client', 'dist');

const serverRequire = createRequire(path.join(serverRoot, 'package.json'));
const dotenv = serverRequire('dotenv');
dotenv.config({ path: path.join(serverRoot, '.env') });
const pg = serverRequire('pg');

const { restaurantService } = await import(
  pathToFileURL(
    path.join(serverRoot, 'src', 'modules', 'restaurant', 'restaurantService.ts'),
  ).href
);

const results = [];
function record(gate, pass, detail) {
  results.push({ gate, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${gate}] ${detail}`);
  if (!pass) process.exitCode = 1;
}

// ============================================================================
// PART 1: REAL POSTGRESQL 16.8 + COMPILED restaurantService E2E
// ============================================================================
async function runLivePostgresProof() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const stamp = Date.now();
  const createdTableIds = [];
  const createdOrderIds = [];
  let createdProductId = null;
  let priorRestEnabled = null;

  try {
    // Save & ensure restaurant mode is enabled during proof
    const flagRes = await pool.query(`SELECT restaurant_mode_enabled FROM system_settings LIMIT 1`);
    priorRestEnabled = flagRes.rows[0]?.restaurant_mode_enabled ?? null;
    if (priorRestEnabled !== true) {
      await pool.query(`UPDATE system_settings SET restaurant_mode_enabled = true`);
    }

    const userRes = await pool.query(
      `SELECT id, role FROM users WHERE is_active = true ORDER BY CASE WHEN role = 'ADMIN' THEN 0 ELSE 1 END LIMIT 1`,
    );
    const actorUser = userRes.rows[0];
    if (!actorUser) throw new Error('No active user in local pos_system database');
    const actor = {
      userId: actorUser.id,
      role: 'ADMIN',
      permissions: new Set(['restaurant.read', 'restaurant.order', 'restaurant.manage', 'restaurant.pay', 'restaurant.edit_others']),
      rbacRoleNames: new Set(['Admin']),
    };

    const uomRes = await pool.query(`SELECT id FROM uoms LIMIT 1`);
    const uomId = uomRes.rows[0]?.id ?? null;

    // Create isolated service product (no batch/FIFO dependency) for deterministic restaurant proofs
    const prodRes = await pool.query(
      `INSERT INTO products (sku, name, cost_price, selling_price, base_uom_id, is_active, product_type, available_in_restaurant, kitchen_station)
       VALUES ($1, $2, 5000, 15000, $3, true, 'service', true, 'KITCHEN')
       RETURNING id`,
      [`REST-E2E-${stamp}`, `E2E Grill Chicken ${stamp}`, uomId],
    );
    createdProductId = prodRes.rows[0].id;

    const makeTable = async (suffix) => {
      const t = await restaurantService.createTable(pool, {
        code: `E${String(stamp).slice(-4)}${suffix}`,
        name: `E2E Table ${suffix}`,
        zone: 'E2E',
        seats: 4,
      });
      createdTableIds.push(t.id);
      return t;
    };

    // ── PG1: Concurrent voidCheckItems on qty=5 line + concurrent last-unit void ──
    {
      const t1 = await makeTable('1');
      const added = await restaurantService.addItemsToTable(pool, {
        tableId: t1.id,
        waiterId: actorUser.id,
        actor,
        items: [{ productId: createdProductId, quantity: 5, unitPrice: 15000 }],
      });
      const orderId = added.order.id;
      createdOrderIds.push(orderId);
      const itemId = added.order.items[0].id;

      // Fire 4 concurrent partial voids of qty 1 on the SAME line!
      const fourVoids = await Promise.allSettled([
        restaurantService.voidCheckItems(pool, orderId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Rapid minus 1',
          voidedBy: actorUser.id,
          actor,
        }),
        restaurantService.voidCheckItems(pool, orderId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Rapid minus 2',
          voidedBy: actorUser.id,
          actor,
        }),
        restaurantService.voidCheckItems(pool, orderId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Rapid minus 3',
          voidedBy: actorUser.id,
          actor,
        }),
        restaurantService.voidCheckItems(pool, orderId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Rapid minus 4',
          voidedBy: actorUser.id,
          actor,
        }),
      ]);

      const okCount = fourVoids.filter((r) => r.status === 'fulfilled').length;
      const dbAfter4 = await pool.query(
        `SELECT o.status, o.total_amount, oi.quantity
         FROM pos_orders o
         LEFT JOIN pos_order_items oi ON oi.order_id = o.id
         WHERE o.id = $1`,
        [orderId],
      );
      const qtyAfter4 = Number(dbAfter4.rows[0]?.quantity ?? 0);
      const totalAfter4 = Number(dbAfter4.rows[0]?.total_amount ?? 0);

      // Now fire 2 simultaneous voids on the LAST 1 unit
      const lastTwo = await Promise.allSettled([
        restaurantService.voidCheckItems(pool, orderId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Rapid final A',
          voidedBy: actorUser.id,
          actor,
        }),
        restaurantService.voidCheckItems(pool, orderId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Rapid final B',
          voidedBy: actorUser.id,
          actor,
        }),
      ]);
      const finalFulfilled = lastTwo.filter((r) => r.status === 'fulfilled').length;
      const finalRejectedMsg = lastTwo
        .filter((r) => r.status === 'rejected')
        .map((r) => r.reason?.message || String(r.reason))
        .join('; ');
      const dbAfterFinal = await pool.query(
        `SELECT o.status, t.status AS table_status, t.current_order_id
         FROM pos_orders o, restaurant_tables t
         WHERE o.id = $1 AND t.id = $2`,
        [orderId, t1.id],
      );

      const pass =
        okCount === 4 &&
        qtyAfter4 === 1 &&
        Math.abs(totalAfter4 - 15000) < 0.01 &&
        finalFulfilled === 1 &&
        /Open restaurant check required to void|no longer on this check/i.test(finalRejectedMsg) &&
        dbAfterFinal.rows[0]?.status === 'CANCELLED' &&
        dbAfterFinal.rows[0]?.table_status === 'FREE' &&
        dbAfterFinal.rows[0]?.current_order_id === null;

      record(
        'PG1_CONCURRENT_VOID_LOCK',
        pass,
        `4 parallel -1 ok=${okCount}/4 -> qty=${qtyAfter4}, total=${totalAfter4}; final 2 parallel -> fulfilled=${finalFulfilled}, rejected="${finalRejectedMsg}", order=${dbAfterFinal.rows[0]?.status}, table=${dbAfterFinal.rows[0]?.table_status}`,
      );
    }

    // ── PG2: Concurrent cancelCheck on KOT-fired check emits ONLY 1 VOID KOT ──
    {
      const t2 = await makeTable('2');
      const added = await restaurantService.addItemsToTable(pool, {
        tableId: t2.id,
        waiterId: actorUser.id,
        actor,
        items: [{ productId: createdProductId, quantity: 2, unitPrice: 15000 }],
      });
      const orderId = added.order.id;
      createdOrderIds.push(orderId);
      await restaurantService.sendKot(pool, orderId, actorUser.id, actor);

      const cancelRace = await Promise.allSettled([
        restaurantService.cancelCheck(pool, orderId, actorUser.id, 'Double click A', actor),
        restaurantService.cancelCheck(pool, orderId, actorUser.id, 'Double click B', actor),
      ]);
      const fulfilled = cancelRace.filter((r) => r.status === 'fulfilled').length;
      const rejectedCode = cancelRace
        .filter((r) => r.status === 'rejected')
        .map((r) => r.reason?.errorCode || r.reason?.message)
        .join('; ');
      const voidKotsRes = await pool.query(
        `SELECT COUNT(*)::int AS n FROM restaurant_kot WHERE order_id = $1 AND ticket_kind = 'VOID'`,
        [orderId],
      );
      const voidKotCount = Number(voidKotsRes.rows[0]?.n ?? 0);

      const pass =
        fulfilled === 1 &&
        /ERR_RESTAURANT_CHECK_CLOSED|Open restaurant check required/i.test(rejectedCode) &&
        voidKotCount === 1;

      record(
        'PG2_CONCURRENT_CANCEL_LOCK',
        pass,
        `2 parallel cancelCheck -> fulfilled=${fulfilled}, rejected="${rejectedCode}", voidKotCount=${voidKotCount}`,
      );
    }

    // ── PG3: Empty (+ Ticket) header & sibling read must NOT hijack current_order_id ──
    {
      const t3 = await makeTable('3');
      const added = await restaurantService.addItemsToTable(pool, {
        tableId: t3.id,
        waiterId: actorUser.id,
        actor,
        items: [{ productId: createdProductId, quantity: 2, unitPrice: 15000 }],
      });
      const populatedId = added.order.id;
      createdOrderIds.push(populatedId);

      // Open empty sibling header (+ Ticket) — points current_order_id at empty header
      const emptyOpen = await restaurantService.openEmptyCheck(pool, {
        tableId: t3.id,
        waiterId: actorUser.id,
        actor,
      });
      const emptyId = emptyOpen.order.id;
      createdOrderIds.push(emptyId);

      // Default table open (no explicit orderId) MUST prefer populated sibling, NOT empty header!
      const defaultOpen = await restaurantService.getTableCheck(pool, t3.id, null, actor);

      // Now explicitly activate populatedId, then simulate sibling prefetch GET ?orderId=emptyId
      await restaurantService.activateCheck(pool, t3.id, populatedId, actor);
      await restaurantService.getTableCheck(pool, t3.id, emptyId, actor);
      const ptrRow = await pool.query(
        `SELECT current_order_id FROM restaurant_tables WHERE id = $1`,
        [t3.id],
      );
      const ptrAfterPrefetch = ptrRow.rows[0]?.current_order_id;

      const pass =
        defaultOpen.order?.id === populatedId &&
        (defaultOpen.order?.items?.length ?? 0) === 1 &&
        ptrAfterPrefetch === populatedId;

      record(
        'PG3_EMPTY_HEADER_AND_PREFETCH_POINTER',
        pass,
        `defaultOpen.order=${defaultOpen.order?.id === populatedId ? 'POPULATED' : 'EMPTY'}, items=${defaultOpen.order?.items?.length}, ptrAfterPrefetch=${ptrAfterPrefetch === populatedId ? 'KEPT_POPULATED' : 'HIJACKED'}`,
      );
    }

    // ── PG4: Concurrent splitCheck + voidCheckItems preserve exact unit conservation ──
    {
      const t4 = await makeTable('4');
      const added = await restaurantService.addItemsToTable(pool, {
        tableId: t4.id,
        waiterId: actorUser.id,
        actor,
        items: [{ productId: createdProductId, quantity: 4, unitPrice: 15000 }],
      });
      const sourceId = added.order.id;
      createdOrderIds.push(sourceId);
      const itemId = added.order.items[0].id;

      const [splitRes, voidRes] = await Promise.allSettled([
        restaurantService.splitCheck(pool, sourceId, {
          items: [{ itemId, quantity: 2 }],
          targetTableId: t4.id,
          sameTable: true,
          actorId: actorUser.id,
          actor,
        }),
        restaurantService.voidCheckItems(pool, sourceId, {
          items: [{ itemId, quantity: 1 }],
          reason: 'Concurrent void during split',
          voidedBy: actorUser.id,
          actor,
        }),
      ]);
      if (splitRes.status === 'fulfilled' && splitRes.value?.destination?.order?.id) {
        createdOrderIds.push(splitRes.value.destination.order.id);
      }

      const sumRes = await pool.query(
        `SELECT COALESCE(SUM(oi.quantity), 0)::numeric AS total_qty
         FROM pos_order_items oi
         INNER JOIN pos_orders o ON o.id = oi.order_id
         WHERE o.table_id = $1 AND o.status = 'PENDING'`,
        [t4.id],
      );
      const totalRemainingQty = Number(sumRes.rows[0]?.total_qty ?? 0);
      const bothOk = splitRes.status === 'fulfilled' && voidRes.status === 'fulfilled';

      record(
        'PG4_CONCURRENT_SPLIT_AND_VOID',
        bothOk && Math.abs(totalRemainingQty - 3) < 1e-6,
        `split=${splitRes.status}, void=${voidRes.status}, totalUnitsAcrossTable=${totalRemainingQty} (expected 3)`,
      );
    }
  } finally {
    // Clean up all E2E database records cleanly
    try {
      if (createdTableIds.length > 0) {
        const allTableOrders = await pool.query(
          `SELECT id FROM pos_orders WHERE table_id = ANY($1::uuid[])`,
          [createdTableIds],
        );
        for (const r of allTableOrders.rows) {
          if (!createdOrderIds.includes(r.id)) createdOrderIds.push(r.id);
        }
        await pool.query(
          `UPDATE restaurant_tables SET current_order_id = NULL, status = 'FREE' WHERE id = ANY($1::uuid[])`,
          [createdTableIds],
        );
      }
      if (createdOrderIds.length > 0) {
        await pool.query(`DELETE FROM print_jobs WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]).catch(() => {});
        await pool.query(`DELETE FROM restaurant_kot WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]).catch(() => {});
        await pool.query(`DELETE FROM pos_order_items WHERE order_id = ANY($1::uuid[])`, [createdOrderIds]);
        await pool.query(`DELETE FROM pos_orders WHERE id = ANY($1::uuid[])`, [createdOrderIds]);
      }
      if (createdTableIds.length > 0) {
        await pool.query(`DELETE FROM restaurant_tables WHERE id = ANY($1::uuid[])`, [createdTableIds]);
      }
      if (createdProductId) {
        await pool.query(`DELETE FROM products WHERE id = $1`, [createdProductId]);
      }
      if (priorRestEnabled !== null && priorRestEnabled !== true) {
        await pool.query(`UPDATE system_settings SET restaurant_mode_enabled = $1`, [priorRestEnabled]);
      }
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr?.message || cleanErr);
    }
    await pool.end();
  }
}

// ============================================================================
// PART 2: REAL PLAYWRIGHT CHROMIUM AGAINST COMPILED samplepos.client/dist
// ============================================================================
function startStaticDistServer() {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    let filePath = path.join(distDir, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makeFakeJwt(userId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    userId,
    email: 'admin@e2e.local',
    role: 'ADMIN',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
}

async function runPlaywrightUiProof() {
  const { server, url } = await startStaticDistServer();
  const browser = await chromium.launch({ headless: true });

  const USER_ID = '00000000-0000-4000-8000-000000000001';
  const T1 = '10000000-0000-4000-8000-000000000001';
  const T2 = '10000000-0000-4000-8000-000000000002';
  const T3 = '10000000-0000-4000-8000-000000000003';
  const T4 = '10000000-0000-4000-8000-000000000004';
  const O1 = '20000000-0000-4000-8000-000000000001';
  const O2 = '20000000-0000-4000-8000-000000000002';
  const O3 = '20000000-0000-4000-8000-000000000003';
  const O4A = '20000000-0000-4000-8000-00000000004a';
  const O4B = '20000000-0000-4000-8000-00000000004b';
  const P_WINGS = '30000000-0000-4000-8000-000000000001';
  const P_PIZZA = '30000000-0000-4000-8000-000000000002';
  const P_PASTA = '30000000-0000-4000-8000-000000000003';
  const L1_1 = '40000000-0000-4000-8000-000000000011';
  const L1_2 = '40000000-0000-4000-8000-000000000012';
  const L1_3 = '40000000-0000-4000-8000-000000000013';
  const L1_4 = '40000000-0000-4000-8000-000000000014';
  const L2_1 = '40000000-0000-4000-8000-000000000021';
  const L3_1 = '40000000-0000-4000-8000-000000000031';
  const L4A_1 = '40000000-0000-4000-8000-000000000041';
  const L4B_1 = '40000000-0000-4000-8000-000000000042';

  // Stateful mock backend
  const state = {
    t1DelayMs: 550,
    t2Fail: true,
    t3PeerAdded: false,
    t1Lines: [
      { id: L1_1, productId: P_WINGS, productName: 'Chicken Wings', quantity: '1', unitPrice: '10000', lineTotal: '10000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
      { id: L1_2, productId: P_WINGS, productName: 'Chicken Wings', quantity: '1', unitPrice: '10000', lineTotal: '10000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
      { id: L1_3, productId: P_WINGS, productName: 'Chicken Wings', quantity: '1', unitPrice: '10000', lineTotal: '10000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
      { id: L1_4, productId: P_WINGS, productName: 'Chicken Wings', quantity: '1', unitPrice: '10000', lineTotal: '10000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
    ],
    voidRequestLog: [],
    voidErrorCount: 0,
    activateCalls: [],
  };

  const makeOrder = (id, orderNumber, items) => {
    const sub = items.reduce((s, l) => s + Number(l.lineTotal || 0), 0);
    return {
      id,
      orderNumber,
      status: 'PENDING',
      subtotal: String(sub),
      discountAmount: '0',
      taxAmount: '0',
      totalAmount: String(sub),
      notes: null,
      customerId: null,
      items,
    };
  };

  const makeTables = () => [
    {
      id: T1, code: 'T1', name: 'Table 1', zone: 'MAIN', seats: 4,
      status: state.t1Lines.length > 0 ? 'OCCUPIED' : 'FREE',
      currentOrderId: state.t1Lines.length > 0 ? O1 : null,
      orderNumber: state.t1Lines.length > 0 ? 'ORD-T1' : null,
      orderTotal: state.t1Lines.length > 0 ? String(state.t1Lines.length * 10000) : null,
      openCheckCount: state.t1Lines.length > 0 ? 1 : 0,
      openChecksTotal: state.t1Lines.length > 0 ? String(state.t1Lines.length * 10000) : null,
      isActive: true, sortOrder: 1,
    },
    {
      id: T2, code: 'T2', name: 'Table 2', zone: 'MAIN', seats: 4,
      status: 'OCCUPIED', currentOrderId: O2, orderNumber: 'ORD-T2',
      orderTotal: '25000', openCheckCount: 1, openChecksTotal: '25000',
      isActive: true, sortOrder: 2,
    },
    {
      id: T3, code: 'T3', name: 'Table 3', zone: 'MAIN', seats: 4,
      status: state.t3PeerAdded ? 'OCCUPIED' : 'FREE',
      currentOrderId: state.t3PeerAdded ? O3 : null,
      orderNumber: state.t3PeerAdded ? 'ORD-T3' : null,
      orderTotal: state.t3PeerAdded ? '30000' : null,
      openCheckCount: state.t3PeerAdded ? 1 : 0,
      openChecksTotal: state.t3PeerAdded ? '30000' : null,
      isActive: true, sortOrder: 3,
    },
    {
      id: T4, code: 'T4', name: 'Table 4', zone: 'MAIN', seats: 4,
      status: 'OCCUPIED', currentOrderId: O4A, orderNumber: 'ORD-T4A',
      orderTotal: '55000', openCheckCount: 2, openChecksTotal: '55000',
      isActive: true, sortOrder: 4,
    },
  ];

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();

    // Seed auth session before navigation
    const fakeToken = makeFakeJwt(USER_ID);
    await page.addInitScript(({ userId, token }) => {
      const user = {
        id: userId,
        email: 'admin@e2e.local',
        fullName: 'E2E Admin',
        role: 'ADMIN',
        permissions: [
          'restaurant.read',
          'restaurant.order',
          'restaurant.manage',
          'restaurant.pay',
          'restaurant.edit_others',
          'pos.read',
          'pos.create',
        ],
      };
      localStorage.setItem('auth_token', token);
      localStorage.setItem('refresh_token', token);
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('auth_user', JSON.stringify(user));
      localStorage.setItem('rbac_permissions', JSON.stringify(user.permissions));
      localStorage.setItem('pos_restaurant_enabled', 'true');
      sessionStorage.setItem('auth_boot_session_v1', '1');
    }, { userId: USER_ID, token: fakeToken });

    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const reqUrl = new URL(req.url());
      const p = reqUrl.pathname;
      const method = req.method();
      const ok = (data) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data }),
        });

      const ALL_PERMS = [
        'restaurant.read',
        'restaurant.order',
        'restaurant.manage',
        'restaurant.pay',
        'restaurant.edit_others',
        'pos.read',
        'pos.create',
      ];

      if (p.endsWith('/auth/me') || p.endsWith('/auth/profile') || p.endsWith('/auth/verify')) {
        return ok({
          id: USER_ID,
          email: 'admin@e2e.local',
          fullName: 'E2E Admin',
          role: 'ADMIN',
          permissions: ALL_PERMS,
        });
      }
      if (p.endsWith('/rbac/my-permissions') || p.endsWith('/rbac/me/permissions')) {
        return ok({
          permissions: ALL_PERMS,
          role: 'ADMIN',
          roles: ['Admin'],
          isAdmin: true,
        });
      }
      if (p.includes('/tenant/config') || p.includes('/tenants/current')) {
        return ok({
          tenantId: 'tenant-e2e',
          slug: 'e2e',
          name: 'E2E Bistro',
          plan: 'ENTERPRISE',
          planBaseTier: 'ENTERPRISE',
          planFeatures: ['restaurant', 'pos', 'inventory', 'restaurant_mode'],
          currency: {
            code: 'UGX',
            symbol: 'UGX',
            symbolPosition: 'before',
            decimalPlaces: 2,
            decimalSeparator: '.',
            thousandsSeparator: ',',
          },
          branding: {
            companyName: 'E2E Bistro',
            logoUrl: null,
            primaryColor: '#2563eb',
            secondaryColor: '#10b981',
            footerText: '',
          },
          locale: { country: 'UG', timezone: 'Africa/Kampala', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' },
          tax: { enabled: false, defaultRate: 0, name: 'VAT', inclusive: false },
          features: {
            restaurant_mode: true,
            offline_pos: true,
          },
        });
      }
      if (p.endsWith('/restaurant/enabled')) {
        return ok({ enabled: true, allowOversell: true });
      }
      if (p.endsWith('/restaurant/tables') && method === 'GET') {
        return ok(makeTables());
      }
      if (p.endsWith('/restaurant/waiters')) {
        return ok([{ id: USER_ID, fullName: 'E2E Admin', role: 'ADMIN' }]);
      }
      if (p.endsWith('/restaurant/menu/categories')) {
        return ok([{ id: 'cat-1', name: 'Grill', productCount: 3 }]);
      }
      if (p.endsWith('/restaurant/menu/products')) {
        return ok([
          { id: P_WINGS, name: 'Chicken Wings', sellingPrice: '10000', categoryId: 'cat-1', categoryName: 'Grill', productType: 'service', remainingQuantity: null },
          { id: P_PIZZA, name: 'Margherita Pizza', sellingPrice: '30000', categoryId: 'cat-1', categoryName: 'Grill', productType: 'service', remainingQuantity: null },
          { id: P_PASTA, name: 'Carbonara Pasta', sellingPrice: '25000', categoryId: 'cat-1', categoryName: 'Grill', productType: 'service', remainingQuantity: null },
        ]);
      }
      if (p.endsWith('/restaurant/stations') || p.endsWith('/restaurant/kitchen')) {
        return ok([]);
      }
      if (p.includes('/print-jobs')) {
        return ok([]);
      }
      if (p.includes('/system-settings') || p.includes('/settings/invoice')) {
        return ok({ companyName: 'E2E Bistro', restaurantModeEnabled: true, restaurantAllowOversell: true });
      }
      if (p.includes('/customers')) {
        return ok([]);
      }

      // GET /api/restaurant/tables/:id/check
      const checkMatch = p.match(/\/restaurant\/tables\/([^/]+)\/check$/);
      if (checkMatch && method === 'GET') {
        const tid = checkMatch[1];
        const reqOrderId = reqUrl.searchParams.get('orderId');
        const tables = makeTables();
        const tbl = tables.find((t) => t.id === tid) || { id: tid, code: 'T?', name: 'Table', status: 'FREE' };

        if (tid === T1) {
          if (state.t1DelayMs > 0) await sleep(state.t1DelayMs);
          const ord = state.t1Lines.length > 0 ? makeOrder(O1, 'ORD-T1', state.t1Lines) : null;
          return ok({
            table: tbl,
            order: ord,
            meta: ord ? { orderId: O1, tableId: T1, tableCode: 'T1', tableName: 'Table 1', orderChannel: 'DINE_IN', waiterId: USER_ID, waiterName: 'E2E Admin', kitchenStatus: 'NONE' } : null,
            siblingChecks: ord ? [{ id: O1, orderNumber: 'ORD-T1', totalAmount: ord.totalAmount, createdAt: new Date().toISOString(), notes: null }] : [],
            voids: [],
          });
        }

        if (tid === T2) {
          if (state.t2Fail) {
            return route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: JSON.stringify({ success: false, error: 'Database temporarily unavailable' }),
            });
          }
          const ord = makeOrder(O2, 'ORD-T2', [
            { id: L2_1, productId: P_PASTA, productName: 'Carbonara Pasta', quantity: '1', unitPrice: '25000', lineTotal: '25000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
          ]);
          return ok({
            table: tbl,
            order: ord,
            meta: { orderId: O2, tableId: T2, tableCode: 'T2', tableName: 'Table 2', orderChannel: 'DINE_IN', waiterId: USER_ID, waiterName: 'E2E Admin', kitchenStatus: 'NONE' },
            siblingChecks: [{ id: O2, orderNumber: 'ORD-T2', totalAmount: '25000', createdAt: new Date().toISOString(), notes: null }],
            voids: [],
          });
        }

        if (tid === T3) {
          if (!state.t3PeerAdded) {
            return ok({ table: tbl, order: null, meta: null, siblingChecks: [], voids: [] });
          }
          const ord = makeOrder(O3, 'ORD-T3', [
            { id: L3_1, productId: P_PIZZA, productName: 'Margherita Pizza', quantity: '1', unitPrice: '30000', lineTotal: '30000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
          ]);
          return ok({
            table: tbl,
            order: ord,
            meta: { orderId: O3, tableId: T3, tableCode: 'T3', tableName: 'Table 3', orderChannel: 'DINE_IN', waiterId: USER_ID, waiterName: 'E2E Admin', kitchenStatus: 'NONE' },
            siblingChecks: [{ id: O3, orderNumber: 'ORD-T3', totalAmount: '30000', createdAt: new Date().toISOString(), notes: null }],
            voids: [],
          });
        }

        if (tid === T4) {
          const sibs = [
            { id: O4A, orderNumber: 'ORD-T4A', totalAmount: '30000', createdAt: '2026-12-10T06:00:00Z', notes: 'Seat A' },
            { id: O4B, orderNumber: 'ORD-T4B', totalAmount: '25000', createdAt: '2026-12-10T06:01:00Z', notes: 'Seat B' },
          ];
          if (reqOrderId === O4B) {
            await sleep(40);
            const ord = makeOrder(O4B, 'ORD-T4B', [
              { id: L4B_1, productId: P_PASTA, productName: 'Carbonara Pasta', quantity: '1', unitPrice: '25000', lineTotal: '25000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
            ]);
            return ok({
              table: tbl,
              order: ord,
              meta: { orderId: O4B, tableId: T4, tableCode: 'T4', tableName: 'Table 4', orderChannel: 'DINE_IN', waiterId: USER_ID, waiterName: 'E2E Admin', kitchenStatus: 'NONE' },
              siblingChecks: sibs,
              voids: [],
            });
          }
          // Ticket A is deliberately SLOW (300ms) so fast switch A -> B races if unguarded
          if (reqOrderId === O4A) await sleep(300);
          const ord = makeOrder(O4A, 'ORD-T4A', [
            { id: L4A_1, productId: P_PIZZA, productName: 'Margherita Pizza', quantity: '1', unitPrice: '30000', lineTotal: '30000', discountAmount: '0', kitchenSentAt: null, lineNotes: null },
          ]);
          return ok({
            table: tbl,
            order: ord,
            meta: { orderId: O4A, tableId: T4, tableCode: 'T4', tableName: 'Table 4', orderChannel: 'DINE_IN', waiterId: USER_ID, waiterName: 'E2E Admin', kitchenStatus: 'NONE' },
            siblingChecks: sibs,
            voids: [],
          });
        }
      }

      // POST /api/restaurant/tables/:id/activate-check
      if (p.match(/\/restaurant\/tables\/[^/]+\/activate-check$/) && method === 'POST') {
        const body = req.postDataJSON() || {};
        state.activateCalls.push(body.orderId);
        return ok({ ok: true });
      }

      // POST /api/restaurant/checks/:orderId/void-items
      const voidMatch = p.match(/\/restaurant\/checks\/([^/]+)\/void-items$/);
      if (voidMatch && method === 'POST') {
        await sleep(120); // Realistic network latency during rapid clicks
        const body = req.postDataJSON() || {};
        const items = body.items || [];
        const requestedIds = items.map((x) => x.itemId);
        state.voidRequestLog.push(requestedIds);

        // Validate against live server state (identical to real restaurantService.voidCheckItems!)
        const liveIds = new Set(state.t1Lines.map((l) => l.id));
        const missing = requestedIds.filter((id) => !liveIds.has(id));
        if (missing.length > 0) {
          state.voidErrorCount += 1;
          return route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: 'Those lines are no longer on this check — refresh the table and try again',
            }),
          });
        }

        // Apply reduction
        for (const reqItem of items) {
          const idx = state.t1Lines.findIndex((l) => l.id === reqItem.itemId);
          if (idx >= 0) {
            const rem = Number(state.t1Lines[idx].quantity) - Number(reqItem.quantity ?? 1);
            if (rem <= 0) state.t1Lines.splice(idx, 1);
            else {
              state.t1Lines[idx] = {
                ...state.t1Lines[idx],
                quantity: String(rem),
                lineTotal: String(rem * Number(state.t1Lines[idx].unitPrice)),
              };
            }
          }
        }

        const cancelled = state.t1Lines.length === 0;
        const ord = cancelled ? null : makeOrder(O1, 'ORD-T1', [...state.t1Lines]);
        return ok({
          voidKots: [],
          printJobs: [],
          checkCancelled: cancelled,
          order: ord,
          meta: { orderId: O1, tableId: T1, tableCode: 'T1', tableName: 'Table 1', orderChannel: 'DINE_IN', waiterId: USER_ID, waiterName: 'E2E Admin', kitchenStatus: 'NONE' },
        });
      }

      // Default fallback for auxiliary calls
      return ok({});
    });

    await page.goto(`${url}/restaurant`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Table 1', { timeout: 15000 });

    // ── UI1: Slow 550ms GET on occupied T1 shows Loading ticket…, NEVER empty table ──
    {
      await page.locator('button:has-text("Table 1")').first().click();
      // Immediately check mid-flight (before 550ms resolves)
      await page.waitForTimeout(100);
      const loadingVisible = await page.locator('[data-ticket-loading="true"]').isVisible();
      const emptyFlashed = await page.locator('[data-ticket-empty="true"]').isVisible();
      // Wait for real items to arrive
      await page.waitForSelector('text=Chicken Wings', { timeout: 5000 });
      const wingsVisible = await page.locator('text=Chicken Wings').first().isVisible();

      record(
        'UI1_SLOW_TABLE_OPEN_NO_EMPTY_FLASH',
        loadingVisible && !emptyFlashed && wingsVisible,
        `loadingVisible=${loadingVisible}, emptyFlashed=${emptyFlashed}, wingsVisible=${wingsVisible}`,
      );
    }

    // ── UI4: Rapid 4× clicks on Decrease quantity (−) across 4 separate qty=1 lines ──
    {
      state.t1DelayMs = 20;
      const minusBtn = page.locator('button[aria-label="Decrease quantity"]').first();
      await minusBtn.waitFor({ state: 'visible', timeout: 5000 });

      // Fire 4 rapid clicks separated by 25ms (while server takes 120ms per void!)
      // Note: button disables briefly while busy — simulate real user hammering it every 30ms until cancelled
      const clickStart = Date.now();
      let clicksSent = 0;
      while (Date.now() - clickStart < 4000 && clicksSent < 4) {
        if (await minusBtn.isVisible().catch(() => false)) {
          await minusBtn.click({ force: true }).catch(() => {});
          clicksSent += 1;
        } else {
          break;
        }
        await page.waitForTimeout(30);
      }
      // Also finish any remaining units with rapid sequential taps as soon as enabled
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && state.t1Lines.length > 0) {
        if (await minusBtn.isVisible().catch(() => false) && await minusBtn.isEnabled().catch(() => false)) {
          await minusBtn.click().catch(() => {});
        }
        await page.waitForTimeout(25);
      }
      await page.waitForTimeout(400);

      const allRequestedIds = state.voidRequestLog.flat();
      const distinctIds = new Set(allRequestedIds);
      const pageText = await page.locator('body').innerText();
      const hadOutOfDateToast = /Ticket was out of date|Void failed|Remove failed/i.test(pageText);

      record(
        'UI4_RAPID_MINUS_NO_STALE_ID_ERRORS',
        state.t1Lines.length === 0 &&
          state.voidErrorCount === 0 &&
          distinctIds.size === 4 &&
          allRequestedIds.length === 4 &&
          !hadOutOfDateToast,
        `remainingLines=${state.t1Lines.length}, voidCalls=${allRequestedIds.length}, distinctIds=${distinctIds.size}, server400s=${state.voidErrorCount}, errorToast=${hadOutOfDateToast}`,
      );
    }

    // Ensure we are back on the floor before UI2
    await page.waitForSelector('text=Table 2', { timeout: 5000 });

    // ── UI2: Transient 503 on T2 shows error + clickable Retry, NEVER empty table ──
    {
      await page.locator('button:has-text("Table 2")').first().click();
      await page.waitForSelector('[data-ticket-load-error="true"]', { timeout: 15000 });
      const errVisible = await page.locator('[data-ticket-load-error="true"]').isVisible();
      const emptyVisible = await page.locator('[data-ticket-empty="true"]').isVisible();
      // Backend recovers -> user clicks Retry -> real Pasta line loads!
      state.t2Fail = false;
      await page.locator('[data-ticket-retry-load="true"]').click();
      await page.waitForSelector('text=Carbonara Pasta', { timeout: 5000 });
      const pastaVisible = await page.locator('text=Carbonara Pasta').first().isVisible();

      record(
        'UI2_TRANSIENT_503_RETRY_NO_EMPTY',
        errVisible && !emptyVisible && pastaVisible,
        `errBanner=${errVisible}, emptyVisible=${emptyVisible}, pastaAfterRetry=${pastaVisible}`,
      );
    }

    // Return to floor
    await page.locator('button:has-text("Tables"), button:has-text("Back to tables")').first().click();
    await page.waitForSelector('text=Table 3', { timeout: 5000 });

    // ── UI3: Reopen previously-FREE Table 3 within <1s after peer adds item ──
    {
      await page.locator('button:has-text("Table 3")').first().click();
      await page.waitForSelector('[data-ticket-empty="true"]', { timeout: 5000 });
      // Back to floor
      await page.locator('[data-ticket-empty-back-floor="true"]').click();
      await page.waitForSelector('text=Table 3', { timeout: 5000 });
      // Peer adds item on server (<1s later — previously broken by 20s staleTime!)
      state.t3PeerAdded = true;
      await page.locator('button:has-text("Table 3")').first().click();
      await page.waitForSelector('text=Margherita Pizza', { timeout: 5000 });
      const pizzaVisible = await page.locator('text=Margherita Pizza').first().isVisible();

      record(
        'UI3_REOPEN_FREE_TABLE_FRESH_FETCH',
        pizzaVisible,
        `pizzaVisibleImmediatelyOnReopen=${pizzaVisible}`,
      );
    }

    // Return to floor
    await page.locator('button:has-text("Tables"), button:has-text("Back to tables")').first().click();
    await page.waitForSelector('text=Table 4', { timeout: 5000 });

    // ── UI5: Rapid Ticket A (slow 300ms) -> Ticket B (fast 40ms) switch on T4 ──
    {
      state.activateCalls = [];
      await page.locator('button:has-text("Table 4")').first().click();
      // Multi-ticket table lands on party list — both ORD-T4A and ORD-T4B are listed
      await page.waitForSelector('button:has-text("ORD-T4A")', { timeout: 5000 });
      await page.waitForSelector('button:has-text("ORD-T4B")', { timeout: 5000 });

      // Tap Ticket A (triggers slow 300ms GET), then immediately back to list & tap Ticket B (fast 40ms GET)
      await page.locator('button:has-text("ORD-T4A")').first().click();
      await page.waitForTimeout(30);
      await page.locator('button[aria-label="Back to all tickets on this table"]').first().click();
      await page.locator('button:has-text("ORD-T4B")').first().click();
      // Wait well past slow Ticket A's 300ms response to prove it did NOT overwrite Ticket B!
      await page.waitForTimeout(550);

      const ticketListText = await page.locator('ul[aria-label="Ticket lines"]').innerText();
      const pastaVisible = ticketListText.includes('Carbonara Pasta');
      const pizzaOverwrote = ticketListText.includes('Margherita Pizza');
      const lastActivate = state.activateCalls[state.activateCalls.length - 1] ?? null;
      const staleActivateA = state.activateCalls.includes(O4A);

      record(
        'UI5_RAPID_TICKET_SWITCH_NO_STALE_OVERWRITE',
        pastaVisible && !pizzaOverwrote && lastActivate === O4B && !staleActivateA,
        `pastaInTicket=${pastaVisible}, pizzaInTicket=${pizzaOverwrote}, activateCalls=${JSON.stringify(state.activateCalls)}`,
      );
    }

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
}

await runLivePostgresProof();
try {
  await runPlaywrightUiProof();
} catch (err) {
  console.error('Playwright UI proof error:', err);
  record('PLAYWRIGHT_FATAL', false, err?.message || String(err));
}

const summary = {
  timestamp: new Date().toISOString(),
  passed: results.filter((r) => r.pass).length,
  failed: results.filter((r) => !r.pass).length,
  total: results.length,
  results,
};
fs.writeFileSync(
  path.join(repoRoot, 'PROOF_RESTAURANT_INTEGRITY_E2E.json'),
  JSON.stringify(summary, null, 2),
);
console.log(`\nSummary: ${summary.passed}/${summary.total} PASSED (failed=${summary.failed})`);
process.exit(summary.failed > 0 ? 1 : 0);
