/**
 * E2E integrity — Platform Admin host gate on real Express mount.
 * Proves tenant subdomain cannot call /api/platform (incl. login);
 * apex host is not rejected by the host middleware.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/middleware/platformHost.e2e.integrity.test.ts --runInBand --forceExit
 */
import { describe, it, expect, afterAll, beforeAll, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { platformRoutes } from '../modules/platform/platformRoutes.js';
import {
  extractTenantSubdomain,
  isPlatformAdminHostAllowed,
} from '../../../shared/utils/platformHostSsot.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');

type Gate = { id: string; ok: boolean; detail: string; evidence?: Record<string, unknown> };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string, evidence?: Record<string, unknown>): void {
  gates.push({ id, ok, detail, evidence });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

describe('PLATFORM_HOST E2E integrity', () => {
  let app: express.Express;
  const prevAllow = process.env.PLATFORM_ALLOWED_HOSTS;

  beforeAll(() => {
    delete process.env.PLATFORM_ALLOWED_HOSTS;
    app = express();
    app.use(express.json());
    app.use('/api/platform', platformRoutes);
  });

  afterAll(() => {
    if (prevAllow === undefined) delete process.env.PLATFORM_ALLOWED_HOSTS;
    else process.env.PLATFORM_ALLOWED_HOSTS = prevAllow;

    const passed = gates.every((g) => g.ok);
    const payload = {
      suite: 'PLATFORM_HOST_E2E_INTEGRITY',
      passed,
      accuracy:
        'supertest against mounted /api/platform: subdomain login 403; apex not host-blocked; SSOT parity',
      gates,
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_PLATFORM_HOST_E2E_INTEGRITY.json'),
      `${JSON.stringify(payload, null, 2)}\n`,
      'utf8',
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_PLATFORM_HOST_E2E_INTEGRITY.md'),
      [
        '# PROOF — Platform host E2E integrity',
        '',
        `- Passed: **${passed}**`,
        `- Gates: ${gates.filter((g) => g.ok).length}/${gates.length}`,
        '',
        payload.accuracy,
        '',
        ...gates.map((g) => {
          const ev = g.evidence ? ` — \`${JSON.stringify(g.evidence)}\`` : '';
          return `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}${ev}`;
        }),
        '',
      ].join('\n'),
      'utf8',
    );
    // eslint-disable-next-line no-console
    console.log(
      `PLATFORM_HOST_E2E_INTEGRITY ${gates.filter((g) => g.ok).length}/${gates.length} ${passed ? 'PASS' : 'FAIL'}`,
    );
  });

  it('SSOT: jrs subdomain denied; apex allowed', () => {
    gate(
      'SSOT_JRS_DENY',
      isPlatformAdminHostAllowed('jrs.wizarddigital-inv.com') === false &&
        extractTenantSubdomain('jrs.wizarddigital-inv.com') === 'jrs',
      'SSOT denies jrs.wizarddigital-inv.com',
    );
    gate(
      'SSOT_APEX_ALLOW',
      isPlatformAdminHostAllowed('wizarddigital-inv.com') === true,
      'SSOT allows apex wizarddigital-inv.com',
    );
  });

  it('E2E: POST /api/platform/auth/login on tenant Host → 403 PLATFORM_HOST_FORBIDDEN', async () => {
    const res = await request(app)
      .post('/api/platform/auth/login')
      .set('Host', 'jrs.wizarddigital-inv.com')
      .send({ email: 'admin@smartarp.com', password: 'x' });

    gate(
      'E2E_LOGIN_SUBDOMAIN_403',
      res.status === 403 &&
        res.body?.code === 'PLATFORM_HOST_FORBIDDEN' &&
        res.body?.success === false,
      'Tenant subdomain cannot reach platform login API',
      { status: res.status, code: res.body?.code },
    );
  });

  it('E2E: GET /api/platform/plans on tenant Host → 403 before auth', async () => {
    const res = await request(app)
      .get('/api/platform/plans')
      .set('Host', 'henber.wizarddigital-inv.com');

    gate(
      'E2E_PLANS_SUBDOMAIN_403',
      res.status === 403 && res.body?.code === 'PLATFORM_HOST_FORBIDDEN',
      'Tenant subdomain cannot enumerate plans API',
      { status: res.status, code: res.body?.code },
    );
  });

  it('E2E: apex Host is not rejected by host gate (auth may still 401)', async () => {
    const login = await request(app)
      .post('/api/platform/auth/login')
      .set('Host', 'wizarddigital-inv.com')
      .send({ email: 'nobody@example.com', password: 'bad' });

    const plans = await request(app)
      .get('/api/platform/plans')
      .set('Host', 'wizarddigital-inv.com');

    gate(
      'E2E_APEX_LOGIN_NOT_HOST_BLOCK',
      login.status !== 403 && login.body?.code !== 'PLATFORM_HOST_FORBIDDEN',
      'Apex login reaches handler (not host-forbidden)',
      { status: login.status, code: login.body?.code },
    );
    gate(
      'E2E_APEX_PLANS_NOT_HOST_BLOCK',
      plans.status !== 403 || plans.body?.code !== 'PLATFORM_HOST_FORBIDDEN',
      'Apex plans reaches auth layer (not host-forbidden)',
      { status: plans.status, code: plans.body?.code },
    );
  });

  it('E2E: allow-list env fails closed for unlisted hosts', async () => {
    process.env.PLATFORM_ALLOWED_HOSTS = 'wizarddigital-inv.com';
    // Re-import not needed — middleware reads env per request
    const www = await request(app)
      .post('/api/platform/auth/login')
      .set('Host', 'www.wizarddigital-inv.com')
      .send({ email: 'a@b.c', password: 'x' });
    const apex = await request(app)
      .post('/api/platform/auth/login')
      .set('Host', 'wizarddigital-inv.com')
      .send({ email: 'a@b.c', password: 'x' });

    gate(
      'E2E_ALLOWLIST_WWW_DENIED',
      www.status === 403 && www.body?.code === 'PLATFORM_HOST_FORBIDDEN',
      'Unlisted www host denied when allow-list set',
      { status: www.status },
    );
    gate(
      'E2E_ALLOWLIST_APEX_OK',
      apex.status !== 403 || apex.body?.code !== 'PLATFORM_HOST_FORBIDDEN',
      'Listed apex host not host-blocked',
      { status: apex.status },
    );
    delete process.env.PLATFORM_ALLOWED_HOSTS;
  });
});

// Silence unused jest import if no mocks — keep for ESM jest globals consistency
void jest;
