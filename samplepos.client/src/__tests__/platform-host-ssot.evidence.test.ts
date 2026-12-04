/**
 * Evidence: Platform Admin must not be reachable on tenant subdomains.
 * Run: npx vitest run src/__tests__/platform-host-ssot.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  extractTenantSubdomain,
  isPlatformAdminHostAllowed,
  normalizeHostname,
} from '../../../shared/utils/platformHostSsot';

const repoRoot = path.resolve(__dirname, '../../..');

type Gate = { id: string; ok: boolean; detail: string; evidence?: Record<string, unknown> };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string, evidence?: Record<string, unknown>) {
  gates.push({ id, ok, detail, evidence });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('EVIDENCE — Platform host SSOT (no tenant-subdomain platform)', () => {
  it('runtime: deny tenant subdomains; allow apex / localhost / allow-list', () => {
    gate(
      'DENY_JRS_SUBDOMAIN',
      isPlatformAdminHostAllowed('jrs.wizarddigital-inv.com') === false &&
        extractTenantSubdomain('jrs.wizarddigital-inv.com') === 'jrs',
      'jrs.wizarddigital-inv.com must not host platform',
    );
    gate(
      'DENY_HENBER_SUBDOMAIN',
      isPlatformAdminHostAllowed('henber.wizarddigital-inv.com') === false,
      'henber tenant host must not host platform',
    );
    gate(
      'ALLOW_APEX',
      isPlatformAdminHostAllowed('wizarddigital-inv.com') === true &&
        extractTenantSubdomain('wizarddigital-inv.com') === undefined,
      'apex wizarddigital-inv.com may host platform',
    );
    gate(
      'ALLOW_WWW_DEFAULT',
      isPlatformAdminHostAllowed('www.wizarddigital-inv.com') === true,
      'www apex-style host allowed when no allow-list',
    );
    gate(
      'ALLOW_LOCALHOST',
      isPlatformAdminHostAllowed('localhost:5173') === true &&
        normalizeHostname('localhost:5173') === 'localhost',
      'localhost allowed for platform (dev)',
    );
    gate(
      'ALLOW_LIST_STRICT',
      isPlatformAdminHostAllowed('wizarddigital-inv.com', 'wizarddigital-inv.com') === true &&
        isPlatformAdminHostAllowed('www.wizarddigital-inv.com', 'wizarddigital-inv.com') ===
          false &&
        isPlatformAdminHostAllowed('jrs.wizarddigital-inv.com', 'wizarddigital-inv.com') === false,
      'PLATFORM_ALLOWED_HOSTS allow-list is exact-match fail-closed',
    );
  });

  it('wiring: server middleware + client guard on all /platform routes', () => {
    const routes = read('SamplePOS.Server/src/modules/platform/platformRoutes.ts');
    const mw = read('SamplePOS.Server/src/middleware/requirePlatformHost.ts');
    const tenantMw = read('SamplePOS.Server/src/middleware/tenantMiddleware.ts');
    const app = read('samplepos.client/src/App.tsx');
    const guard = read('samplepos.client/src/components/platform/PlatformHostGuard.tsx');
    const ssot = read('shared/utils/platformHostSsot.ts');

    gate(
      'SERVER_MW_FIRST',
      routes.includes('router.use(requirePlatformHost)') &&
        routes.indexOf('router.use(requirePlatformHost)') <
          routes.indexOf('router.use(apiRateLimit)') &&
        mw.includes('PLATFORM_HOST_FORBIDDEN') &&
        mw.includes('isPlatformAdminHostAllowed'),
      '/api/platform uses requirePlatformHost before rate limit/auth',
    );
    gate(
      'TENANT_MW_USES_SSOT',
      tenantMw.includes('extractTenantSubdomain') &&
        tenantMw.includes('platformHostSsot') &&
        !tenantMw.includes('function extractSubdomain'),
      'tenantMiddleware uses shared extractTenantSubdomain (no fork)',
    );
    gate(
      'CLIENT_GUARD_WRAP',
      guard.includes('isPlatformAdminHostAllowed') &&
        app.includes('PlatformHostGuard') &&
        app.includes('path="/platform/login"') &&
        app.includes('path="/platform"') &&
        // both platform entry routes wrapped
        (app.match(/PlatformHostGuard/g) || []).length >= 2,
      'Platform login + shell wrapped in PlatformHostGuard',
    );
    gate(
      'SSOT_DOC',
      ssot.includes('never serve /platform') || ssot.includes('must never serve'),
      'SSOT documents tenant-subdomain ban',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'PLATFORM_HOST_SSOT',
    passed,
    companionE2e: 'PROOF_PLATFORM_HOST_E2E_INTEGRITY.json',
    accuracy:
      'Runtime host allow/deny + server/client wiring; blocks jrs.*.com/platform. HTTP E2E: companion integrity suite.',
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_PLATFORM_HOST_SSOT.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_PLATFORM_HOST_SSOT.md'),
    [
      '# PROOF — Platform Admin host SSOT',
      '',
      `- Passed: **${passed}**`,
      `- Gates: ${gates.filter((g) => g.ok).length}/${gates.length}`,
      '',
      'Tenant subdomains must not serve Platform Admin UI or `/api/platform`.',
      '',
      ...gates.map((g) => `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
