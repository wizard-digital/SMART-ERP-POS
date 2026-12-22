/**
 * LIVE DB PROOF — sales.tax_restatement role grants (Apply omitted VAT)
 *
 * Applies heal migration 596, then verifies allow/deny matrix against live
 * rbac_role_permissions. Writes PROOF_SALE_TAX_RESTATEMENT_RBAC_LIVE.md + .json.
 *
 *   cd SamplePOS.Server
 *   npx tsx scripts/proof-sale-tax-restatement-rbac-live.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import {
  SALES_TAX_RESTATEMENT_DEFAULT_ROLES,
  SALES_TAX_RESTATEMENT_DENIED_DEFAULT_ROLES,
  SALES_TAX_RESTATEMENT_PERMISSION,
  evaluateTaxRestatementSeedProfile,
} from '../../shared/authorization/saleTaxRestatementRbac.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '..');

function loadEnv(): void {
  for (const p of [path.join(root, '.env')]) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (m[1] === 'DATABASE_URL' || process.env[m[1]] === undefined) {
        process.env[m[1]] = v;
      }
    }
  }
}
loadEnv();

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];
function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
}

const url = (process.env.DATABASE_URL || '').split('?')[0];
if (!url) {
  console.error('DATABASE_URL missing');
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: url });

const healPath = path.join(repoRoot, 'shared/sql/596_sale_tax_restatement_manager_accountant_grant.sql');
if (fs.existsSync(healPath)) {
  await pool.query(fs.readFileSync(healPath, 'utf8'));
  gate('MIG_596_APPLY', true, 'applied heal grant migration');
} else {
  gate('MIG_596_APPLY', false, '596 SQL missing');
}

const catalog = await pool.query(
  `SELECT key, module, action FROM rbac_permissions_catalog WHERE key = $1`,
  [SALES_TAX_RESTATEMENT_PERMISSION],
);
gate(
  'CATALOG',
  catalog.rowCount === 1,
  catalog.rowCount === 1
    ? `catalog row module=${catalog.rows[0].module}`
    : 'catalog key missing',
);

const grants = await pool.query<{ name: string }>(
  `SELECT r.name
   FROM rbac_role_permissions rp
   JOIN rbac_roles r ON r.id = rp.role_id
   WHERE rp.permission_key = $1
   ORDER BY r.name`,
  [SALES_TAX_RESTATEMENT_PERMISSION],
);
const granted = new Set(grants.rows.map((r) => r.name.trim().toLowerCase()));

const rolesPresent = await pool.query<{ name: string }>(
  `SELECT name FROM rbac_roles ORDER BY name`,
);
const present = new Set(rolesPresent.rows.map((r) => r.name.trim().toLowerCase()));

for (const role of SALES_TAX_RESTATEMENT_DEFAULT_ROLES) {
  if (!present.has(role)) {
    gate(`ALLOW_${role.replace(/\s+/g, '_')}`, true, `role absent on tenant — N/A (skip grant assert)`);
    continue;
  }
  const ok = granted.has(role);
  gate(`ALLOW_${role.replace(/\s+/g, '_')}`, ok, ok ? `granted` : `MISSING grant for ${role}`);
}

for (const role of SALES_TAX_RESTATEMENT_DENIED_DEFAULT_ROLES) {
  if (!present.has(role)) {
    gate(`DENY_${role.replace(/\s+/g, '_')}`, true, `role absent on tenant — N/A`);
    continue;
  }
  const ok = !granted.has(role);
  gate(
    `DENY_${role.replace(/\s+/g, '_')}`,
    ok,
    ok ? `not granted` : `UNEXPECTED grant to ${role}`,
  );
}

const profile = evaluateTaxRestatementSeedProfile();
gate('SSOT_MANAGER', profile.manager, 'code SSOT manager');
gate('SSOT_ACCOUNTANT', profile.accountant, 'code SSOT accountant');
gate('SSOT_CASHIER_DENY', !profile.cashier, 'code SSOT cashier denied');
gate('SSOT_WAITER_DENY', !profile.waiter, 'code SSOT waiter denied');

const pass = gates.filter((g) => g.ok).length;
const fail = gates.filter((g) => !g.ok).length;
const verdict = fail === 0 ? 'PASS' : 'FAIL';
const at = new Date().toISOString();

const evidence = {
  at,
  permission: SALES_TAX_RESTATEMENT_PERMISSION,
  grantedRoles: grants.rows.map((r) => r.name),
  presentRoles: rolesPresent.rows.map((r) => r.name),
  seedProfile: profile,
  gates,
  summary: { pass, fail, total: gates.length, verdict },
};

const md = `# PROOF — Sale tax restatement RBAC LIVE

**Generated:** ${at}  
**Verdict:** **${verdict}** (${pass}/${gates.length} gates)  
**Permission:** \`${SALES_TAX_RESTATEMENT_PERMISSION}\`

## Roles granted in DB

${grants.rows.length ? grants.rows.map((r) => `- ${r.name}`).join('\n') : '_none_'}

## Gates

| Gate | Result | Detail |
|------|--------|--------|
${gates.map((g) => `| \`${g.id}\` | ${g.ok ? 'PASS' : 'FAIL'} | ${g.detail.replace(/\|/g, '\\|')} |`).join('\n')}

## Re-run

\`\`\`bash
cd SamplePOS.Server
npx tsx scripts/proof-sale-tax-restatement-rbac-live.ts
npm test -- --runInBand src/modules/corrections/saleTaxRestatementRbac.evidence.test.ts
\`\`\`
`;

fs.writeFileSync(path.join(repoRoot, 'PROOF_SALE_TAX_RESTATEMENT_RBAC_LIVE.json'), JSON.stringify(evidence, null, 2));
fs.writeFileSync(path.join(repoRoot, 'PROOF_SALE_TAX_RESTATEMENT_RBAC_LIVE.md'), md);
console.log(`\nWrote PROOF_SALE_TAX_RESTATEMENT_RBAC_LIVE.md`);
console.log(`VERDICT ${verdict} ${pass}/${gates.length}`);

await pool.end();
process.exit(fail > 0 ? 1 : 0);
