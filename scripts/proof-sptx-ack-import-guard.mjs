/**
 * Real-click proof: Partner Transfers → Import acknowledgement rejects a TRANSFER .sptx
 * (and identity-card JSON) with actionable toasts.
 *
 * Requires: npm run dev (client :5173, API :3001).
 * Run: node scripts/proof-sptx-ack-import-guard.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CLIENT = process.env.PROOF_BASE_URL || 'http://localhost:5173';
const API = process.env.PROOF_API_URL || 'http://localhost:3001';
const EMAIL = process.env.TEST_EMAIL || 'admin@samplepos.com';
const PASSWORD = process.env.TEST_PASSWORD || 'admin123';
const outDir = mkdtempSync(path.join(tmpdir(), 'sptx-ack-guard-'));

const envelope = (kind) => ({
  format: 'SPTX',
  version: 1,
  kind,
  manifest: {},
  integrity: { algorithm: 'SHA-256', manifestSha256: 'a'.repeat(64) },
  signature: {
    algorithm: 'Ed25519',
    keyId: 'k',
    keyFingerprint: 'b'.repeat(64),
    keyVersion: 1,
    value: 'c'.repeat(88),
  },
});

function writeJson(name, obj) {
  const file = path.join(outDir, name);
  writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
  return file;
}

async function apiLogin() {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `login HTTP ${res.status}`);
  const token = json.data?.token ?? json.data?.accessToken;
  const refreshToken = json.data?.refreshToken ?? token;
  const user = json.data?.user ?? json.data;
  if (!token) throw new Error('no token in login response');
  return { token, refreshToken, user };
}

async function loadPermissions(token) {
  for (const path of ['/api/rbac/me/permissions', '/api/rbac/my-permissions']) {
    try {
      const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) continue;
      const json = await res.json();
      const perms = json.data?.permissions ?? json.permissions ?? json.data;
      if (Array.isArray(perms)) return perms;
      if (Array.isArray(perms?.permissions)) return perms.permissions;
    } catch {
      /* try next */
    }
  }
  return [];
}

async function latestToast(page, match) {
  const toast = match
    ? page.locator('[data-sonner-toast]').filter({ hasText: match }).last()
    : page.locator('[data-sonner-toast]').last();
  await toast.waitFor({ state: 'visible', timeout: 8000 });
  return (await toast.innerText()).replace(/\s+/g, ' ').trim();
}

async function dismissToasts(page) {
  await page.evaluate(() => {
    document.querySelectorAll('[data-sonner-toast]').forEach((el) => el.remove());
  });
  await page.waitForTimeout(200);
}

async function main() {
  const transferFile = writeJson('dispatch-export.sptx', envelope('TRANSFER'));
  const identityFile = writeJson('identity-card.sptx', {
    tenantId: '6f1c0e1e-2222-4a2b-8b3c-aaaaaaaaaaaa',
    tenantSlug: 'peer',
    tenantName: 'Peer Co',
    publicKey: 'x'.repeat(44),
    keyFingerprint: 'd'.repeat(64),
    keyId: 'k1',
    keyAlgorithm: 'Ed25519',
    keyVersion: 1,
  });

  const browser = await chromium.launch({ headless: true });
  const shots = [];
  const steps = [];
  let page;

  try {
    const { token, refreshToken, user } = await apiLogin();
    const permissions = await loadPermissions(token);
    steps.push({
      n: 1,
      step: 'api-login',
      ok: true,
      email: user.email,
      permissionCount: permissions.length,
    });

    const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    await context.addInitScript(
      ({ token, refreshToken, user, permissions }) => {
        localStorage.setItem('auth_token', token);
        localStorage.setItem('refresh_token', refreshToken);
        localStorage.setItem(
          'user',
          JSON.stringify({
            id: user.id,
            email: user.email,
            fullName: user.fullName ?? user.email,
            role: user.role,
          }),
        );
        localStorage.setItem(
          'auth_user',
          JSON.stringify({
            id: user.id,
            email: user.email,
            fullName: user.fullName ?? user.email,
            role: user.role,
          }),
        );
        if (permissions?.length) {
          localStorage.setItem('rbac_permissions', JSON.stringify(permissions));
        }
        sessionStorage.setItem('auth_boot_session_v1', '1');
      },
      { token, refreshToken, user, permissions },
    );

    page = await context.newPage();
    await page.goto(`${CLIENT}/inventory/partner-transfers`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // If auth gate bounced to quick-login, force password login then re-seed is already in storage — go again.
    if (page.url().includes('quick-login')) {
      const btn = page.getByRole('button', { name: /Use Password Login/i });
      if (await btn.count()) await btn.click();
      await page.goto(`${CLIENT}/inventory/partner-transfers`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    }
    await page.getByTestId('dispatch-ack-input').waitFor({ state: 'attached', timeout: 45000 });
    const label = await page.locator('label', { has: page.getByTestId('dispatch-ack-input') }).innerText();
    if (!/-ack\.sptx/i.test(label)) {
      throw new Error(`Ack import label missing -ack.sptx hint: ${label}`);
    }
    steps.push({ n: 2, step: 'ack-button-label', label: label.trim(), ok: true, url: page.url() });

    await page.getByTestId('dispatch-ack-input').setInputFiles(transferFile);
    const transferToast = await latestToast(page, /transfer package/i);
    const transferOk = /transfer package/i.test(transferToast) && /-ack\.sptx/i.test(transferToast);
    const shot1 = path.join(outDir, '01-transfer-as-ack.png');
    await page.screenshot({ path: shot1, fullPage: true });
    shots.push(shot1);
    steps.push({ n: 3, step: 'reject-transfer-file', toast: transferToast, ok: transferOk });
    if (!transferOk) throw new Error(`Expected transfer-package toast, got: ${transferToast}`);

    // Fresh navigation so the file input change event is guaranteed for the second fixture.
    await page.goto(`${CLIENT}/inventory/partner-transfers`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByTestId('dispatch-ack-input').waitFor({ state: 'attached', timeout: 30000 });
    await dismissToasts(page);
    await page.getByTestId('dispatch-ack-input').setInputFiles(identityFile);
    const identityToast = await latestToast(page, /malformed|not a valid \.sptx|not JSON/i);
    const identityOk = /malformed|not a valid \.sptx|not JSON/i.test(identityToast);
    const shot2 = path.join(outDir, '02-identity-as-ack.png');
    await page.screenshot({ path: shot2, fullPage: true });
    shots.push(shot2);
    steps.push({ n: 4, step: 'reject-identity-card', toast: identityToast, ok: identityOk });
    if (!identityOk) throw new Error(`Expected malformed toast, got: ${identityToast}`);

    // API parity: posting a TRANSFER package to the ack endpoint must use the same wording.
    const apiRes = await fetch(`${API}/api/partner-transfers/dispatches/acknowledgements/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ package: envelope('TRANSFER') }),
    });
    const apiJson = await apiRes.json();
    const apiMsg = String(apiJson.error || apiJson.message || '');
    const apiOk = apiRes.status === 400 && /transfer package/i.test(apiMsg) && /-ack\.sptx/i.test(apiMsg);
    steps.push({ n: 5, step: 'api-reject-transfer', status: apiRes.status, error: apiMsg, ok: apiOk });
    if (!apiOk) throw new Error(`API expected 400 transfer-package message, got ${apiRes.status} ${apiMsg}`);
    const proof = {
      artifact: 'PROOF_SPTX_ACK_IMPORT_GUARD',
      verdict: 'PASS',
      at: new Date().toISOString(),
      client: CLIENT,
      api: API,
      outDir,
      steps,
      shots,
    };
    writeFileSync(path.join(process.cwd(), 'PROOF_SPTX_ACK_IMPORT_GUARD.json'), JSON.stringify(proof, null, 2));
    console.log(JSON.stringify({ verdict: 'PASS', steps, outDir }, null, 2));
  } catch (err) {
    const shot = path.join(outDir, 'FAIL.png');
    try {
      if (page) await page.screenshot({ path: shot, fullPage: true });
    } catch {
      /* ignore */
    }
    const proof = {
      artifact: 'PROOF_SPTX_ACK_IMPORT_GUARD',
      verdict: 'FAIL',
      at: new Date().toISOString(),
      error: err instanceof Error ? err.message : String(err),
      url: page?.url?.() ?? null,
      steps,
      shots: [...shots, shot],
      outDir,
    };
    writeFileSync(path.join(process.cwd(), 'PROOF_SPTX_ACK_IMPORT_GUARD.json'), JSON.stringify(proof, null, 2));
    console.error(JSON.stringify(proof, null, 2));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
