/**
 * REAL FULL-STACK E2E PROOF — Product History Valuation & POS Margin Integrity
 *
 * Part 1 — Real PostgreSQL 16.8 + Compiled Backend (`productHistoryService.js`):
 *   Inserts an isolated product ("Bonjela cool mint gel 15g E2E") into local PostgreSQL
 *   with DRAFT GR, CANCELLED GR, 2 COMPLETED GRs, 2 COMPLETED Sales, and 1 ADJUSTMENT_IN
 *   stock movement (with explicit sm.unit_cost), runs the REAL compiled
 *   `productHistoryService.getProductHistory(...)`, asserts all 5 SQL/service invariants,
 *   and deletes all temp rows in `finally`.
 *
 * Part 2 — Real Headless Chromium Playwright against freshly compiled `samplepos.client/dist`:
 *   Serves the compiled production SPA over localhost HTTP, launches headless Chromium,
 *   exercises real clicks/typing on `/pos` and `/inventory/products`:
 *     - UI1: Single-item FEFO margin (Bonjela 42,000 / cost 28,000 -> 33.3% line & Avg Margin)
 *     - UI2: Multi-item revenue-weighted Avg Margin (1,000,000 @ 5.0% + 42,000 @ 33.3% -> 6.1%, NOT 19.2%)
 *     - UI3: Line discount (UGX 14,000 on Bonjela) drops line Margin to 0.0% & Avg Margin to 4.9%
 *     - UI4: Product History modal -> real click on "Purchases" tab renders live PostgreSQL response
 *            (Total IN value UGX 112,000.00 != UGX 0.00, Total OUT = 2 / UGX 84,000.00,
 *             Current Valuation = UGX 54,666.67, DRAFT/CANCELLED excluded)
 *
 * Writes machine-readable evidence to PROOF_MARGIN_HISTORY_E2E.json.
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

// Load pg & dotenv from SamplePOS.Server/node_modules
const serverRequire = createRequire(path.join(serverRoot, 'package.json'));
const dotenv = serverRequire('dotenv');
dotenv.config({ path: path.join(serverRoot, '.env') });
const pg = serverRequire('pg');

const { productHistoryService } = await import(
  pathToFileURL(
    path.join(serverRoot, 'dist', 'SamplePOS.Server', 'src', 'modules', 'products', 'productHistoryService.js'),
  ).href
);

const results = [];
function record(gate, pass, detail) {
  results.push({ gate, pass, detail });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`${tag} [${gate}] ${detail}`);
  if (!pass) process.exitCode = 1;
}

const approx = (a, b, tol = 0.02) => typeof a === 'number' && Math.abs(a - b) <= tol;

// ============================================================================
// PART 1: LIVE POSTGRESQL 16.8 + COMPILED productHistoryService E2E
// ============================================================================
let pgHistoryAll = null;
let pgHistoryPurchases = null;
let pgHistoryDecOnly = null;

async function runLivePostgresProof() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const stamp = Date.now();
  const sku = `PRD-E2E-BONJ-${stamp}`;
  let productId = null;
  const grIds = [];
  const saleIds = [];
  const moveIds = [];

  try {
    // Ensure a valid base UoM exists (or nullable)
    const uomRes = await pool.query(`SELECT id FROM uoms LIMIT 1`);
    const uomId = uomRes.rows[0]?.id ?? null;

    // Insert test product with deliberately distinct master cost_price (99999) so we prove
    // stock_movements.unit_cost (26000) is used instead of master cost fallback!
    const prodRes = await pool.query(
      `INSERT INTO products (sku, name, cost_price, selling_price, base_uom_id, is_active)
       VALUES ($1, $2, 99999, 42000, $3, true)
       RETURNING id`,
      [sku, 'Bonjela cool mint gel 15g', uomId],
    );
    productId = prodRes.rows[0].id;

    // 1. DRAFT GR (10 pc @ 25,000) — MUST BE IGNORED
    const draftGr = await pool.query(
      `INSERT INTO goods_receipts (receipt_number, status, received_date)
       VALUES ($1, 'DRAFT', '2026-09-15') RETURNING id`,
      [`GR-E2E-DRAFT-${stamp}`],
    );
    grIds.push(draftGr.rows[0].id);
    await pool.query(
      `INSERT INTO goods_receipt_items (goods_receipt_id, product_id, received_quantity, base_qty, cost_price, created_at)
       VALUES ($1, $2, 10, 10, 25000, '2026-09-15T10:00:00Z')`,
      [draftGr.rows[0].id, productId],
    );

    // 2. CANCELLED GR (5 pc @ 22,000) — MUST BE IGNORED
    const cancGr = await pool.query(
      `INSERT INTO goods_receipts (receipt_number, status, received_date)
       VALUES ($1, 'CANCELLED', '2026-09-16') RETURNING id`,
      [`GR-E2E-CANC-${stamp}`],
    );
    grIds.push(cancGr.rows[0].id);
    await pool.query(
      `INSERT INTO goods_receipt_items (goods_receipt_id, product_id, received_quantity, base_qty, cost_price, created_at)
       VALUES ($1, $2, 5, 5, 22000, '2026-09-16T10:00:00Z')`,
      [cancGr.rows[0].id, productId],
    );

    // 3. COMPLETED GR #1 (1 pc @ 30,000 on 2026-09-21)
    const gr1 = await pool.query(
      `INSERT INTO goods_receipts (receipt_number, status, received_date)
       VALUES ($1, 'COMPLETED', '2026-09-21') RETURNING id`,
      [`GR-E2E-1-${stamp}`],
    );
    grIds.push(gr1.rows[0].id);
    await pool.query(
      `INSERT INTO goods_receipt_items (goods_receipt_id, product_id, received_quantity, base_qty, cost_price, batch_number, created_at)
       VALUES ($1, $2, 1, 1, 30000, 'BATCH-20260922-008', '2026-09-21T16:38:25Z')`,
      [gr1.rows[0].id, productId],
    );

    // 4. COMPLETED Sale #1 (-1 pc @ 42,000, cost 30,000 on 2026-10-01) -> balance 0
    const s1 = await pool.query(
      `INSERT INTO sales (sale_number, status, subtotal, total_amount, payment_method, amount_paid)
       VALUES ($1, 'COMPLETED', 42000, 42000, 'CASH', 42000) RETURNING id`,
      [`SALE-E2E-1-${stamp}`],
    );
    saleIds.push(s1.rows[0].id);
    await pool.query(
      `INSERT INTO sale_items (sale_id, product_id, quantity, base_qty, unit_price, unit_cost, total_price, profit, created_at)
       VALUES ($1, $2, 1, 1, 42000, 30000, 42000, 12000, '2026-10-01T10:00:00Z')`,
      [s1.rows[0].id, productId],
    );

    // 5. ADJUSTMENT_IN (+1 pc @ unit_cost = 26,000 on 2026-11-01) -> balance 1 @ 26,000
    const mv1 = await pool.query(
      `INSERT INTO stock_movements (movement_number, product_id, movement_type, quantity, unit_cost, notes, created_at)
       VALUES ($1, $2, 'ADJUSTMENT_IN', 1, 26000, 'E2E opening adjustment', '2026-11-01T09:00:00Z') RETURNING id`,
      [`SM-E2E-ADJ-${stamp}`, productId],
    );
    moveIds.push(mv1.rows[0].id);

    // 6. COMPLETED GR #2 (2 pc @ 28,000 on 2026-12-03) -> balance 3, valuation 26k+56k = 82,000, avg = 27,333.33
    const gr2 = await pool.query(
      `INSERT INTO goods_receipts (receipt_number, status, received_date)
       VALUES ($1, 'COMPLETED', '2026-12-03') RETURNING id`,
      [`GR-E2E-2-${stamp}`],
    );
    grIds.push(gr2.rows[0].id);
    await pool.query(
      `INSERT INTO goods_receipt_items (goods_receipt_id, product_id, received_quantity, base_qty, cost_price, batch_number, created_at)
       VALUES ($1, $2, 2, 2, 28000, 'BATCH-20261203-008', '2026-12-03T13:38:14Z')`,
      [gr2.rows[0].id, productId],
    );

    // 7. COMPLETED Sale #2 (-1 pc @ 42,000, cost 28,000 on 2026-12-05) -> balance 2, valuation 54,666.67
    const s2 = await pool.query(
      `INSERT INTO sales (sale_number, status, subtotal, total_amount, payment_method, amount_paid)
       VALUES ($1, 'COMPLETED', 42000, 42000, 'CASH', 42000) RETURNING id`,
      [`SALE-E2E-2-${stamp}`],
    );
    saleIds.push(s2.rows[0].id);
    await pool.query(
      `INSERT INTO sale_items (sale_id, product_id, quantity, base_qty, unit_price, unit_cost, total_price, profit, created_at)
       VALUES ($1, $2, 1, 1, 42000, 28000, 42000, 14000, '2026-12-05T10:00:00Z')`,
      [s2.rows[0].id, productId],
    );

    // Run REAL compiled productHistoryService against REAL PostgreSQL!
    pgHistoryAll = await productHistoryService.getProductHistory(productId, {}, pool);
    pgHistoryPurchases = await productHistoryService.getProductHistory(
      productId,
      { type: 'GOODS_RECEIPT' },
      pool,
    );
    pgHistoryDecOnly = await productHistoryService.getProductHistory(
      productId,
      { startDate: '2026-12-01' },
      pool,
    );

    // Gate PG1: DRAFT & CANCELLED GRs completely excluded
    const grItems = pgHistoryPurchases.items;
    const grNumbers = grItems.map((i) => i.reference?.grNumber);
    const hasDraftOrCanc = grNumbers.some((n) => String(n).includes('DRAFT') || String(n).includes('CANC'));
    record(
      'PG1_DRAFT_CANCELLED_GR_EXCLUDED',
      grItems.length === 2 && !hasDraftOrCanc,
      `returned ${grItems.length} COMPLETED GRs (${grNumbers.join(', ')}); DRAFT/CANCELLED excluded`,
    );

    // Gate PG2: Real PG NUMERIC strings parsed — totalInValue = 112,000, totalOutValue = 84,000 (NEVER 0!)
    const s = pgHistoryAll.summary;
    record(
      'PG2_PG_NUMERIC_STRINGS_PARSED',
      s.totalInQuantity === 4 &&
        approx(s.totalInValue, 112000) &&
        s.totalOutQuantity === 2 &&
        approx(s.totalOutValue, 84000) &&
        s.netQuantityChange === 2,
      `totalIn=${s.totalInQuantity} (${s.totalInValue}), totalOut=${s.totalOutQuantity} (${s.totalOutValue}), net=${s.netQuantityChange}`,
    );

    // Gate PG3: Purchases tab preserves full-ledger Balance, Avg Cost, Valuation, and Current Valuation
    const decGr = pgHistoryPurchases.items[0];
    const pSum = pgHistoryPurchases.summary;
    record(
      'PG3_PURCHASES_TAB_FULL_LEDGER_VALUATION',
      pgHistoryPurchases.items.length === 2 &&
        decGr.runningQuantity === 3 &&
        approx(decGr.averageCost, 82000 / 3, 0.05) &&
        approx(decGr.runningValuation, 82000, 0.05) &&
        approx(pSum.currentValuation, 82000 * (2 / 3), 0.05) &&
        pSum.totalOutQuantity === 2,
      `Dec GR row: bal=${decGr.runningQuantity} avg=${decGr.averageCost.toFixed(2)} val=${decGr.runningValuation.toFixed(2)}; summary currentValuation=${pSum.currentValuation?.toFixed(2)}, totalOut=${pSum.totalOutQuantity}`,
    );

    // Gate PG4: Date filter (startDate=2026-12-01) preserves opening balance (1 pc @ 26,000)
    // Note: local pos_system uses DISTRIBUTION profile so SALE card on Dec 5 is profile-masked
    // from display while STILL deducted from running balances & summary.currentValuation!
    const decGrRow = pgHistoryDecOnly.items.find((i) => i.type === 'GOODS_RECEIPT');
    const decSaleVisible = pgHistoryDecOnly.items.some((i) => i.type === 'SALE');
    record(
      'PG4_DATE_FILTER_PRESERVES_OPENING_BALANCE',
      !!decGrRow &&
        decGrRow.runningQuantity === 3 &&
        approx(decGrRow.runningValuation, 82000, 0.05) &&
        approx(pgHistoryDecOnly.summary.currentValuation, 82000 * (2 / 3), 0.05),
      `Dec-only returned ${pgHistoryDecOnly.items.length} visible row(s) (saleVisible=${decSaleVisible}); Dec 3 GR bal=${decGrRow?.runningQuantity} (val=${decGrRow?.runningValuation?.toFixed(2)}), summary currentValuation=${pgHistoryDecOnly.summary.currentValuation?.toFixed(2)}`,
    );

    // Gate PG5: stock_movements.unit_cost (26,000) used instead of product master cost_price (99,999)
    const adjRow = pgHistoryAll.items.find((i) => i.type === 'ADJUSTMENT_IN');
    record(
      'PG5_STOCK_MOVEMENT_UNIT_COST_USED',
      !!adjRow && adjRow.unitCost === 26000 && approx(adjRow.runningValuation, 26000),
      `ADJUSTMENT_IN unitCost=${adjRow?.unitCost}, runningValuation=${adjRow?.runningValuation} (product master cost_price=99999 was NOT used)`,
    );
  } finally {
    // Clean up all temp E2E rows cleanly (respecting FK order)
    if (saleIds.length > 0) {
      await pool.query(`DELETE FROM sale_items WHERE sale_id = ANY($1::uuid[])`, [saleIds]);
      await pool.query(`DELETE FROM sales WHERE id = ANY($1::uuid[])`, [saleIds]);
    }
    if (grIds.length > 0) {
      await pool.query(`DELETE FROM goods_receipt_items WHERE goods_receipt_id = ANY($1::uuid[])`, [grIds]);
      await pool.query(`DELETE FROM goods_receipts WHERE id = ANY($1::uuid[])`, [grIds]);
    }
    if (moveIds.length > 0) {
      await pool.query(`DELETE FROM stock_movements WHERE id = ANY($1::uuid[])`, [moveIds]);
    }
    if (productId) {
      await pool.query(`DELETE FROM products WHERE id = $1`, [productId]);
    }
    await pool.end();
  }
}

// ============================================================================
// PART 2: REAL HEADLESS CHROMIUM PLAYWRIGHT E2E AGAINST samplepos.client/dist
// ============================================================================
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function startStaticDistServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(reqUrl.pathname);
      if (pathname.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Not mocked' }));
        return;
      }
      let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makeFakeJwt() {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    userId: 'user-admin-e2e',
    email: 'admin@henber.test',
    role: 'ADMIN',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
}

async function runBrowserProof() {
  const { server, baseUrl } = await startStaticDistServer();
  const browser = await chromium.launch({ headless: true });

  const PRODUCTS = [
    {
      id: 'prod-bonjela-e2e',
      name: 'Bonjela cool mint gel 15g',
      sku: 'PRD-MQQTCP3B-DOKJ',
      barcode: 'BONJ001',
      category: 'Pharmacy',
      productType: 'inventory',
      costPrice: 28000,
      averageCost: 28000,
      sellingPrice: 42000,
      stockOnHand: 2,
      quantityOnHand: 2,
      isTaxable: false,
      taxRate: 0,
      isActive: true,
      unitOfMeasure: 'pc',
      uoms: [
        {
          uomId: 'uom-pc',
          name: 'pc',
          symbol: 'pc',
          conversionFactor: 1,
          price: 42000,
          cost: 28000,
          isDefault: true,
        },
      ],
    },
    {
      id: 'prod-device-e2e',
      name: 'Diagnostic Analyzer Pro',
      sku: 'PRD-ANALYZER-01',
      barcode: 'DIAG001',
      category: 'Equipment',
      productType: 'inventory',
      costPrice: 950000,
      averageCost: 950000,
      sellingPrice: 1000000,
      stockOnHand: 5,
      quantityOnHand: 5,
      isTaxable: false,
      taxRate: 0,
      isActive: true,
      unitOfMeasure: 'pc',
      uoms: [
        {
          uomId: 'uom-pc',
          name: 'pc',
          symbol: 'pc',
          conversionFactor: 1,
          price: 1000000,
          cost: 950000,
          isDefault: true,
        },
      ],
    },
  ];

  const ALL_FEATURES = [
    'pos', 'inventory', 'customers', 'suppliers', 'sales', 'purchases',
    'accounting', 'reports', 'basic_reports', 'expenses', 'quotations',
  ];

  const ADMIN_PERMS = [
    'inventory.read', 'inventory.create', 'inventory.update', 'products.read',
    'sales.read', 'sales.create', 'sales.approve', 'pos.access', 'pos.read',
    'pos.write', 'pos.approve', 'reports.read', 'settings.read',
    'customers.read', 'suppliers.read', 'purchase_orders.read', 'pos.discounts',
  ];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const token = makeFakeJwt();
    await context.addInitScript(({ tok, perms }) => {
      const user = {
        id: 'user-admin-e2e',
        email: 'admin@henber.test',
        fullName: 'E2E Pharmacist',
        role: 'ADMIN',
      };
      localStorage.setItem('auth_token', tok);
      localStorage.setItem('refresh_token', tok);
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('rbac_permissions', JSON.stringify(perms));
      sessionStorage.setItem('auth_boot_session_v1', '1');
      localStorage.removeItem('pos_cart_items');
    }, { tok: token, perms: ADMIN_PERMS });

    const page = await context.newPage();

    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const p = url.pathname;

      if (p === '/api/tenant/config') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              tenantId: 'tenant-henber',
              slug: 'henber',
              name: 'Henber Pharmacy',
              plan: 'ENTERPRISE',
              planBaseTier: 'ENTERPRISE',
              planFeatures: ALL_FEATURES,
              currency: {
                code: 'UGX',
                symbol: 'UGX',
                symbolPosition: 'before',
                decimalPlaces: 2,
                decimalSeparator: '.',
                thousandsSeparator: ',',
              },
              branding: {
                companyName: 'Henber Pharmacy',
                logoUrl: null,
                primaryColor: '#2563eb',
                secondaryColor: '#10b981',
                footerText: '',
              },
              locale: { country: 'UG', timezone: 'Africa/Kampala', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' },
              tax: { enabled: false, defaultRate: 0, name: 'VAT', inclusive: false },
              features: {
                pharmacy_mode: true,
                restaurant_mode: false,
                sales_targets: false,
                offline_pos: true,
                credit_sales: true,
                quotations: true,
                purchase_orders: true,
                multi_currency: false,
                barcode_scanner: true,
              },
            },
          }),
        });
      }

      if (p === '/api/auth/me' || p === '/api/auth/verify') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              id: 'user-admin-e2e',
              email: 'admin@henber.test',
              fullName: 'E2E Pharmacist',
              role: 'ADMIN',
              permissions: ['*'],
            },
          }),
        });
      }

      if (p === '/api/rbac/my-permissions') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { permissions: ADMIN_PERMS, role: 'ADMIN', isAdmin: true },
          }),
        });
      }

      if (p === '/api/settings' || p === '/api/system-settings') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              businessName: 'Henber Pharmacy',
              currencyCode: 'UGX',
              currencySymbol: 'UGX',
              taxInclusive: false,
              defaultTaxRate: 0,
              historyProfile: 'RETAIL',
            },
          }),
        });
      }

      if (p === '/api/pricing/bulk' || p === '/api/pricing/calculate-bulk') {
        const body = route.request().postDataJSON() || {};
        const reqItems = body.items || [];
        const resolved = reqItems.map((it) => {
          const prod = PRODUCTS.find((pr) => pr.id === it.productId) || PRODUCTS[0];
          return {
            productId: prod.id,
            basePrice: prod.sellingPrice,
            finalPrice: prod.sellingPrice,
            discount: 0,
            allocatedCostPerBase: prod.costPrice,
            appliedRule: { scope: 'base', ruleName: null, ruleId: null, ruleType: null, ruleValue: null },
          };
        });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: resolved }),
        });
      }

      if (p === '/api/discounts/permissions') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              roleName: 'ADMIN',
              maxDiscountPercentage: 100,
              maxDiscountAmount: 10000000,
              canApproveDiscounts: true,
            },
          }),
        });
      }

      if (p === '/api/discounts/validate') {
        const body = route.request().postDataJSON() || {};
        const amount = Number(body.discountValue || 0);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              valid: true,
              requiresApproval: false,
              discountAmount: amount,
              finalAmount: Math.max(0, Number(body.originalAmount || 0) - amount),
              discountPercentage: body.originalAmount ? (amount / body.originalAmount) * 100 : 0,
            },
          }),
        });
      }

      if (p === '/api/inventory/pos/catalog') {
        const rows = PRODUCTS.map((pr) => ({
          product_id: pr.id,
          product_name: pr.name,
          sku: pr.sku,
          barcode: pr.barcode,
          selling_price: String(pr.sellingPrice),
          average_cost: String(pr.costPrice),
          total_stock: String(pr.stockOnHand),
          is_taxable: pr.isTaxable,
          tax_rate: String(pr.taxRate),
          product_type: pr.productType,
          category: pr.category,
          uoms: pr.uoms,
        }));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: rows }),
        });
      }

      if (
        p === '/api/inventory/pos-products' ||
        p === '/api/products' ||
        p === '/api/products/search'
      ) {
        const q = (url.searchParams.get('q') || url.searchParams.get('search') || '').toLowerCase();
        const matched = q
          ? PRODUCTS.filter((pr) => pr.name.toLowerCase().includes(q) || pr.sku.toLowerCase().includes(q))
          : PRODUCTS;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: matched,
            pagination: { page: 1, limit: 50, total: matched.length, totalPages: 1 },
          }),
        });
      }

      // Feed REAL PostgreSQL Part 1 output straight into the Product History modal!
      if (p.match(/^\/api\/products\/[^/]+\/history$/)) {
        const typeParam = url.searchParams.get('type');
        const payload = typeParam === 'GOODS_RECEIPT' ? pgHistoryPurchases : pgHistoryAll;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: payload.items,
            summary: payload.summary,
            pagination: payload.pagination,
          }),
        });
      }

      if (p === '/api/pos/register-status' || p === '/api/cash-register/active' || p === '/api/cash-registers/current') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { id: 'sess-e2e', status: 'OPEN', registerName: 'Counter 1' } }),
        });
      }

      // Benign default for auxiliary polling endpoints
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
    });

    // ------------------------------------------------------------------
    // UI1: POS Single-item FEFO margin (Bonjela 42,000 / cost 28,000 -> 33.3%)
    // ------------------------------------------------------------------
    await page.goto(`${baseUrl}/pos`, { waitUntil: 'networkidle' });
    const searchInput = page.locator('input[placeholder*="Search products"]').first();
    await searchInput.waitFor({ state: 'visible', timeout: 15000 });
    await searchInput.fill('Bonjela');
    await page.getByText('Bonjela cool mint gel 15g').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText('Bonjela cool mint gel 15g').first().click();

    await page.locator('text=Avg Margin:').waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(400);
    const body1 = await page.locator('body').innerText();
    const avg1Match = body1.match(/Avg Margin:\s*([-\d.]+%)/);
    record(
      'UI1_POS_SINGLE_ITEM_FEFO_MARGIN',
      avg1Match?.[1] === '33.3%' && body1.includes('33.3%'),
      `Bonjela added (42,000 / cost 28,000) -> Avg Margin: ${avg1Match?.[1]}`,
    );

    // ------------------------------------------------------------------
    // UI2: Multi-item revenue-weighted Avg Margin (1,000,000 @ 5% + 42,000 @ 33.3% -> 6.1%, NOT 19.2%)
    // ------------------------------------------------------------------
    await searchInput.fill('Diagnostic Analyzer');
    await page.getByText('Diagnostic Analyzer Pro').first().waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText('Diagnostic Analyzer Pro').first().click();
    await page.waitForTimeout(500);
    const body2 = await page.locator('body').innerText();
    const avg2Match = body2.match(/Avg Margin:\s*([-\d.]+%)/);
    record(
      'UI2_POS_WEIGHTED_AVG_MARGIN',
      avg2Match?.[1] === '6.1%',
      `2 items (42k @ 33.3% + 1M @ 5.0%) -> rendered Avg Margin: ${avg2Match?.[1]} (expected 6.1%, NOT unweighted 19.2%)`,
    );

    // ------------------------------------------------------------------
    // UI3: Line discount (UGX 14,000 on Bonjela) drops line Margin to 0.0% & Avg Margin to 4.9%
    // ------------------------------------------------------------------
    const discBtn = page.getByRole('button', { name: 'Add discount to Bonjela cool mint gel 15g' });
    await discBtn.click();
    await page.getByRole('button', { name: /Fixed Amount/i }).click();
    const discValInput = page.locator('#discount-value');
    await discValInput.click();
    await discValInput.fill('14000');
    await page.locator('#discount-reason').click();
    await page.locator('#discount-reason').fill('E2E break-even price match');
    await page.getByRole('button', { name: 'Apply Discount' }).click();
    await page.waitForTimeout(500);

    const bonjelaRowText = await page.locator('tr', { hasText: 'Bonjela cool mint gel 15g' }).first().innerText();
    const body3 = await page.locator('body').innerText();
    const avg3Match = body3.match(/Avg Margin:\s*([-\d.]+%)/);
    record(
      'UI3_POS_LINE_DISCOUNT_UPDATES_MARGIN',
      bonjelaRowText.includes('0.0%') && !bonjelaRowText.includes('33.3%') && avg3Match?.[1] === '4.9%',
      `After 14,000 line discount on Bonjela -> row contains 0.0% (${bonjelaRowText.replace(/\s+/g, ' ')}), Avg Margin: ${avg3Match?.[1]}`,
    );

    // ------------------------------------------------------------------
    // UI4: Product History modal -> real click on "Purchases" tab renders live PG response
    // ------------------------------------------------------------------
    await page.goto(`${baseUrl}/inventory/products`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    const tblText = await page.locator('body').innerText();
    if (!tblText.includes('Bonjela')) {
      throw new Error(`UI4 products page url=${page.url()} fullBody=${tblText.replace(/\s+/g, ' ').slice(0, 1200)}`);
    }
    const historyBtn = page.locator('tr', { hasText: 'Bonjela cool mint gel 15g' }).getByRole('button', { name: /History/i });
    await historyBtn.click();

    await page.getByRole('heading', { name: 'Movement History' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Purchases', exact: true }).click();
    await page.waitForTimeout(400);

    const modalText = await page.locator('body').innerText();
    const valSnippet = modalText.match(/Current Valuation[\s\S]{0,60}/)?.[0]?.replace(/\s+/g, ' ');
    const hasTotalInVal = modalText.includes('112,000');
    const hasTotalOutVal = modalText.includes('84,000');
    const hasTrueValuation = modalText.includes('54,666.67') && !modalText.includes('54,666.6666');
    const hasDecGrBalance = modalText.includes('Balance: 3');
    const noZeroIn = !/Total IN\s+4\s+UGX 0(\.00)?/.test(modalText);
    const noDraftLeak = !modalText.includes('GR-E2E-DRAFT') && !modalText.includes('GR-E2E-CANC');
    record(
      'UI4_PRODUCT_HISTORY_PURCHASES_TAB_RENDER',
      hasTotalInVal && hasTotalOutVal && hasTrueValuation && hasDecGrBalance && noZeroIn && noDraftLeak,
      `Purchases tab modal: Total IN=112,000 (${hasTotalInVal}), Total OUT=84,000 (${hasTotalOutVal}), Current Valuation snippet=[${valSnippet}] (${hasTrueValuation}), Dec GR Balance=3 (${hasDecGrBalance}), no UGX 0 (${noZeroIn}), no DRAFT/CANCELLED (${noDraftLeak})`,
    );

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
}

await runLivePostgresProof();
try {
  await runBrowserProof();
} catch (err) {
  console.error('BROWSER_PROOF_ERROR:', err?.message || err);
  record('BROWSER_PROOF_RUNNER', false, String(err?.message || err));
}

const passed = results.filter((r) => r.pass).length;
const total = results.length;
const report = {
  timestamp: new Date().toISOString(),
  allPassed: passed === total,
  passed,
  total,
  gates: results,
};

fs.writeFileSync(
  path.join(repoRoot, 'PROOF_MARGIN_HISTORY_E2E.json'),
  JSON.stringify(report, null, 2),
);

console.log(`\n${passed === total ? 'ALL' : 'ONLY'} ${passed}/${total} FULL-STACK E2E GATES PASSED`);
process.exit(passed === total ? 0 : 1);
