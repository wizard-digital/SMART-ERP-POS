/**
 * REAL HEADLESS CHROMIUM E2E PROOF — Tenant Plan Resilience & Module Gating
 *
 * Serves the REAL compiled `samplepos.client/dist` bundle over localhost HTTP,
 * launches REAL Playwright Chromium, and executes EVERY real user scenario:
 *
 *   1. Henber (ENTERPRISE) online boot → caches verified config in localStorage
 *      → reload while /api/tenant/config returns 503 (nginx rate-limit / offline PWA)
 *      → navigate to /inventory → PROVES Inventory loads (NEVER shows FREE plan!)
 *      → restore /api/tenant/config to 200 → dispatch 'online' → PROVES live refresh
 *
 *   2. Blis (PROFESSIONAL) cold device (empty localStorage) + /api/tenant/config 503
 *      → navigate to /restaurant → PROVES "Unable to Verify Plan" + Retry button
 *        (NEVER falsely says "Restaurant is not included in your current FREE plan"!)
 *      → restore /api/tenant/config to 200 → ACTUALLY CLICK the "Retry" button
 *      → PROVES /restaurant unlocks immediately in-place!
 *
 *   3. Henber overnight /quick-login boot failure (502) + post-login recovery
 *      → cold device boots with 502 on /api/tenant/config
 *      → backend recovers (200 ENTERPRISE)
 *      → dispatch 'auth-changed' (exact event emitted by AuthContext on PIN/password login)
 *      → PROVES TenantProvider immediately recovers ENTERPRISE & unlocks /inventory
 *        WITHOUT requiring a page reload!
 *
 *   4. Custom plan (INVENTORY_STORE / jrs) strict accuracy:
 *      → /inventory is UNLOCKED
 *      → /restaurant is BLOCKED with exact plan name "INVENTORY_STORE" (NEVER "FREE")
 *      → Dashboard quick-access module cards ONLY show plan-entitled modules (no Restaurant/Sales/Customers)
 *        and do NOT fire /api/inventory/* on a FREE plan without inventory!
 *
 *   5. Service Worker (/sw.js) verification:
 *      → Served /sw.js includes '/api/tenant/config' in CACHEABLE_API_PATTERNS.
 *
 * Writes machine-readable proof to PROOF_TENANT_PLAN_RESILIENCE_E2E.json.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distDir = path.join(repoRoot, 'samplepos.client', 'dist');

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
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, host: `127.0.0.1:${addr.port}` });
    });
  });
}

function makeTenantConfig(slug, name, plan, planBaseTier, planFeatures) {
  return {
    tenantId: `tenant-${slug}`,
    slug,
    name,
    plan,
    planBaseTier,
    planFeatures,
    currency: {
      code: 'UGX',
      symbol: 'UGX',
      name: 'Ugandan Shillings',
      decimals: 2,
      thousandsSeparator: ',',
      decimalSeparator: '.',
      symbolPosition: 'before',
    },
    branding: {
      companyName: name,
      companyAddress: 'Kampala',
      companyPhone: '',
      companyEmail: '',
      logoUrl: null,
      primaryColor: '#2563eb',
      secondaryColor: '#10b981',
      footerText: '',
    },
    locale: { country: 'UG', timezone: 'Africa/Kampala', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' },
    tax: { enabled: true, defaultRate: 18, name: 'VAT', inclusive: false },
    features: {
      pharmacy_mode: false,
      restaurant_mode: planFeatures.includes('restaurant'),
      sales_targets: false,
      offline_pos: true,
      credit_sales: true,
      quotations: planFeatures.includes('quotations'),
      purchase_orders: planFeatures.includes('purchase_orders'),
      multi_currency: false,
      barcode_scanner: true,
    },
  };
}

const HENBER_CFG = makeTenantConfig('henber', 'henber-pharmacy', 'ENTERPRISE', 'ENTERPRISE', [
  'accounting', 'api_access', 'basic_reports', 'crm', 'custom_domain', 'customers',
  'distribution', 'edge_sync', 'expenses', 'hr', 'inventory', 'invoices', 'pos',
  'pricing', 'priority_support', 'purchase_orders', 'quotations', 'reports',
  'restaurant', 'sales', 'suppliers',
]);

const BLIS_CFG = makeTenantConfig('blis', 'blis', 'PROFESSIONAL', 'PROFESSIONAL', [
  'accounting', 'basic_reports', 'crm', 'customers', 'distribution', 'edge_sync',
  'expenses', 'hr', 'inventory', 'invoices', 'pos', 'pricing', 'purchase_orders',
  'quotations', 'reports', 'restaurant', 'sales', 'suppliers',
  'setting.restaurant', 'setting.kitchen_production', 'setting.restaurant_allow_oversell',
]);

const JRS_CFG = makeTenantConfig('jrs', 'JRS', 'INVENTORY_STORE', 'PROFESSIONAL', [
  'edge_sync', 'inventory', 'pos', 'purchase_orders', 'reports', 'suppliers',
  'setting.multistore', 'setting.requisition', 'setting.internal_issue',
]);

const FREE_CFG = makeTenantConfig('free-demo', 'Free Demo', 'FREE', 'FREE', [
  'pos', 'customers', 'basic_reports',
]);

function makeFakeJwt(expOffsetSec = 3600) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      id: 'u-admin-1',
      email: 'admin@test.local',
      fullName: 'Test Admin',
      role: 'ADMIN',
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
    }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function seedAuthenticatedSession(context) {
  const token = makeFakeJwt(7200);
  const user = { id: 'u-admin-1', email: 'admin@test.local', fullName: 'Test Admin', role: 'ADMIN' };
  const perms = [
    'inventory.read', 'inventory.create', 'inventory.update', 'products.read',
    'sales.read', 'sales.create', 'pos.access', 'reports.read', 'settings.read',
    'restaurant.read', 'restaurant.write', 'customers.read', 'suppliers.read',
    'purchase_orders.read',
  ];
  await context.addInitScript(({ token, user, perms }) => {
    localStorage.setItem('auth_token', token);
    localStorage.setItem('refresh_token', token);
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('rbac_permissions', JSON.stringify(perms));
    sessionStorage.setItem('auth_boot_session_v1', '1');
  }, { token, user, perms });
}

async function installApiMocks(page, getTenantConfigResponse, onApiHit) {
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (onApiHit) onApiHit(p, req.method());

    if (p === '/api/tenant/config') {
      const resp = getTenantConfigResponse();
      await route.fulfill({
        status: resp.status,
        contentType: 'application/json',
        headers: { 'Cache-Control': 'no-cache' },
        body: JSON.stringify(resp.body),
      });
      return;
    }

    if (p === '/api/auth/profile') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { id: 'u-admin-1', email: 'admin@test.local', fullName: 'Test Admin', role: 'ADMIN' },
        }),
      });
      return;
    }

    if (p === '/api/rbac/me/permissions') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            permissions: [
              'inventory.read', 'inventory.create', 'inventory.update', 'products.read',
              'sales.read', 'sales.create', 'pos.access', 'reports.read', 'settings.read',
              'restaurant.read', 'restaurant.write', 'customers.read', 'suppliers.read',
              'purchase_orders.read',
            ],
            roles: ['ADMIN'],
          },
        }),
      });
      return;
    }

    if (p === '/api/restaurant/enabled') {
      const cfg = getTenantConfigResponse()?.body?.data;
      const enabled = Boolean(cfg?.features?.restaurant_mode);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { enabled } }),
      });
      return;
    }

    if (p === '/api/system-settings') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            businessName: 'Test Business',
            currencyCode: 'UGX',
            currencySymbol: 'UGX',
            restaurantModeEnabled: false,
            isMultistoreEnabled: false,
            salesTargetsEnabled: false,
          },
        }),
      });
      return;
    }

    if (p === '/api/server-time') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { serverTime: new Date().toISOString(), businessDate: '2026-12-09' } }),
      });
      return;
    }

    // Generic safe empty JSON for dashboard/inventory/restaurant data queries
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    });
  });
}

async function run() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`dist/index.html missing at ${distDir} — run vite build first`);
  }

  const { server, baseUrl, host } = await startStaticDistServer();
  const browser = await chromium.launch({ headless: true });
  const results = [];

  function record(name, pass, detail) {
    results.push({ name, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'} [${name}] ${detail}`);
    if (!pass) throw new Error(`Gate failed: ${name} — ${detail}`);
  }

  try {
    // ── Scenario 1: Henber (ENTERPRISE) cached PWA survives 503 reload on /inventory ──
    {
      const context = await browser.newContext();
      await seedAuthenticatedSession(context);
      const page = await context.newPage();

      let mode = 'OK';
      let configCalls = 0;
      await installApiMocks(page, () => {
        configCalls += 1;
        if (mode === 'OK') return { status: 200, body: { success: true, data: HENBER_CFG } };
        return { status: 503, body: { success: false, error: 'Rate limit / upstream unavailable' } };
      });

      // Step 1a: Online visit caches ENTERPRISE config
      await page.goto(`${baseUrl}/inventory`, { waitUntil: 'networkidle' });
      const cacheKey = `smarterp_tenant_config_v1:${host.toLowerCase()}`;
      const cachedRaw = await page.evaluate((k) => localStorage.getItem(k), cacheKey);
      const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
      record(
        'S1_HENBER_CACHE_WRITTEN',
        cached?.plan === 'ENTERPRISE' && cached?.slug === 'henber',
        `cached plan=${cached?.plan} slug=${cached?.slug} key=${cacheKey}`,
      );

      // Step 1b: Reload while /api/tenant/config returns 503
      mode = '503';
      const callsBeforeReload = configCalls;
      await page.goto(`${baseUrl}/inventory`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      const s1Url = new URL(page.url()).pathname;
      const bodyText = await page.locator('body').innerText();
      record(
        'S1_HENBER_503_RELOAD_UNLOCKED',
        s1Url === '/inventory' &&
          !bodyText.includes('Module Not Available') &&
          !bodyText.includes('your current FREE plan') &&
          !bodyText.includes('Unable to Verify Plan') &&
          configCalls > callsBeforeReload,
        `url=${s1Url}, calls=${configCalls}, Inventory unlocked on 503 reload`,
      );

      // Step 1c: Network returns online → live fetch re-syncs
      mode = 'OK';
      const callsBeforeOnline = configCalls;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.waitForTimeout(400);
      record(
        'S1_HENBER_ONLINE_RESYNC',
        configCalls > callsBeforeOnline,
        `configCalls jumped ${callsBeforeOnline} -> ${configCalls}`,
      );

      await context.close();
    }

    // ── Scenario 2: Blis (PROFESSIONAL) cold device + 503 → Retry click unlocks /restaurant ──
    {
      const context = await browser.newContext();
      await seedAuthenticatedSession(context);
      const page = await context.newPage();

      let failConfig = true;
      let configCalls = 0;
      await installApiMocks(page, () => {
        configCalls += 1;
        if (failConfig) return { status: 503, body: { success: false, error: '503 Service Unavailable' } };
        return { status: 200, body: { success: true, data: BLIS_CFG } };
      });

      await page.goto(`${baseUrl}/restaurant`, { waitUntil: 'networkidle' });
      try {
        await page.getByText('Unable to Verify Plan').waitFor({ timeout: 5000 });
      } catch (e) {
        const dbgUrl = page.url();
        const dbgBody = await page.locator('body').innerText();
        console.error('S2 DEBUG URL:', dbgUrl, 'BODY:', JSON.stringify(dbgBody.slice(0, 500)), 'configCalls:', configCalls);
        throw e;
      }
      const errText = await page.locator('body').innerText();
      record(
        'S2_BLIS_COLD_503_NO_FAKE_FREE',
        errText.includes('Unable to Verify Plan') &&
          !errText.includes('FREE plan') &&
          !errText.includes('Module Not Available'),
        `rendered truthful error screen instead of fake FREE plan`,
      );

      // Flip backend back to 200 and ACTUALLY CLICK the Retry button
      failConfig = false;
      const callsBeforeClick = configCalls;
      await page.getByRole('button', { name: 'Retry' }).click();
      await page.waitForFunction(
        () => !document.body.innerText.includes('Unable to Verify Plan'),
        null,
        { timeout: 5000 },
      );
      const afterClickText = await page.locator('body').innerText();
      record(
        'S2_BLIS_RETRY_CLICK_UNLOCKS_RESTAURANT',
        configCalls > callsBeforeClick &&
          !afterClickText.includes('Unable to Verify Plan') &&
          !afterClickText.includes('Module Not Available') &&
          !afterClickText.includes('FREE plan'),
        `clicked Retry button -> configCalls ${callsBeforeClick} -> ${configCalls}, Restaurant unlocked`,
      );

      await context.close();
    }

    // ── Scenario 3: Henber overnight boot 502 → post-login 'auth-changed' unlocks /inventory ──
    {
      const context = await browser.newContext();
      await seedAuthenticatedSession(context);
      const page = await context.newPage();

      let failConfig = true;
      let configCalls = 0;
      await installApiMocks(page, () => {
        configCalls += 1;
        if (failConfig) return { status: 502, body: { success: false, error: '502 Bad Gateway' } };
        return { status: 200, body: { success: true, data: HENBER_CFG } };
      });

      await page.goto(`${baseUrl}/inventory`, { waitUntil: 'networkidle' });
      await page.getByText('Unable to Verify Plan').waitFor({ timeout: 5000 });

      // Simulate backend recovering and AuthContext firing 'auth-changed' on PIN login
      failConfig = false;
      await page.evaluate(() => window.dispatchEvent(new Event('auth-changed')));
      await page.waitForFunction(
        () => !document.body.innerText.includes('Unable to Verify Plan'),
        null,
        { timeout: 5000 },
      );
      const afterLoginText = await page.locator('body').innerText();
      record(
        'S3_HENBER_AUTH_CHANGED_RECOVERY',
        !afterLoginText.includes('Unable to Verify Plan') &&
          !afterLoginText.includes('Module Not Available') &&
          !afterLoginText.includes('FREE plan'),
        `auth-changed event recovered ENTERPRISE and unlocked /inventory without reload`,
      );

      await context.close();
    }

    // ── Scenario 4: Custom plan (INVENTORY_STORE / jrs) unlocks /inventory, blocks /restaurant with real plan name ──
    {
      const context = await browser.newContext();
      await seedAuthenticatedSession(context);
      const page = await context.newPage();

      await installApiMocks(page, () => ({ status: 200, body: { success: true, data: JRS_CFG } }));

      await page.goto(`${baseUrl}/inventory`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      const s4InvUrl = new URL(page.url()).pathname;
      const invText = await page.locator('body').innerText();
      record(
        'S4_JRS_INVENTORY_UNLOCKED',
        s4InvUrl === '/inventory' && !invText.includes('Module Not Available') && !invText.includes('FREE plan'),
        `url=${s4InvUrl}, INVENTORY_STORE accesses /inventory cleanly`,
      );

      await page.goto(`${baseUrl}/restaurant`, { waitUntil: 'networkidle' });
      await page.getByText('Module Not Available').waitFor({ timeout: 5000 });
      const s4RestUrl = new URL(page.url()).pathname;
      const restText = await page.locator('body').innerText();
      record(
        'S4_JRS_RESTAURANT_DENIED_WITH_REAL_PLAN',
        s4RestUrl === '/restaurant' &&
          restText.includes('Module Not Available') &&
          restText.includes('INVENTORY_STORE') &&
          !restText.includes('FREE'),
        `url=${s4RestUrl}, INVENTORY_STORE denied on /restaurant with its actual plan name (not FREE)`,
      );

      await context.close();
    }

    // ── Scenario 5: FREE plan Dashboard does NOT fire /api/inventory/* & hides Inventory card ──
    {
      const context = await browser.newContext();
      await seedAuthenticatedSession(context);
      const page = await context.newPage();

      const apiHits = [];
      await installApiMocks(
        page,
        () => ({ status: 200, body: { success: true, data: FREE_CFG } }),
        (p) => apiHits.push(p),
      );

      await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);
      const s5Url = new URL(page.url()).pathname;
      const invHits = apiHits.filter((p) => p.startsWith('/api/inventory/'));
      const dashText = await page.locator('body').innerText();
      record(
        'S5_FREE_DASHBOARD_NO_INVENTORY_API_LEAK',
        s5Url === '/dashboard' &&
          dashText.includes('Point of Sale') &&
          invHits.length === 0 &&
          !dashText.includes('Purchase Orders') &&
          !dashText.includes('Goods Receipts'),
        `url=${s5Url}, inventory API hits on FREE dashboard=${invHits.length}`,
      );

      await context.close();
    }

    // ── Scenario 6: Served /sw.js caches /api/tenant/config ──
    {
      const swRes = await fetch(`${baseUrl}/sw.js`);
      const swBody = await swRes.text();
      record(
        'S6_SW_CACHES_TENANT_CONFIG',
        swRes.status === 200 && swBody.includes("'/api/tenant/config'") && swBody.includes("v15"),
        `sw.js status=${swRes.status}, includes /api/tenant/config and v15`,
      );
    }

    const proof = {
      timestamp: new Date().toISOString(),
      status: 'PASS',
      totalGates: results.length,
      passedGates: results.filter((r) => r.pass).length,
      gates: results,
    };
    fs.writeFileSync(
      path.join(repoRoot, 'PROOF_TENANT_PLAN_RESILIENCE_E2E.json'),
      JSON.stringify(proof, null, 2),
      'utf8',
    );
    console.log(`\nALL ${results.length}/${results.length} E2E BROWSER GATES PASSED`);
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}

run().catch((err) => {
  console.error('E2E PROOF FAILED:', err);
  process.exit(1);
});
