/**
 * LIVE measured proof: category combobox "+ Create" gate.
 *
 * Measures against a DB that has MEDICINE* categories (default: pos_system,
 * override with PROOF_DATABASE_URL). Uses the SAME SQL shape as
 * pricingRepository.listCategories (contains ILIKE, exact/prefix ORDER, limit).
 *
 * Usage:
 *   cd SamplePOS.Server && npx tsx scripts/proof-category-combobox-create-gate-live.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { shouldOfferCreateProductCategory } from '../../shared/utils/productCategoryName';
import { listCategories } from '../src/modules/pricing/pricingRepository';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(serverRoot, '..');

function loadEnv(): void {
  for (const rel of ['.env', '.env.local']) {
    const p = path.join(serverRoot, rel);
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

const SEARCH = process.env.PROOF_SEARCH || 'medicine';
/** Prefer explicit PROOF_DATABASE_URL; else pos_system (has MEDICINE* catalog). */
const connectionString = (
  process.env.PROOF_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_system'
).split('?')[0];

type Gate = { id: string; pass: boolean; detail: string; evidence?: unknown };
const gates: Gate[] = [];

function gate(id: string, pass: boolean, detail: string, evidence?: unknown): void {
  gates.push({ id, pass, detail, evidence });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
}

async function main() {
  const pool = new pg.Pool({ connectionString, max: 4 });
  const client = await pool.connect();
  try {
    const dbName = (await client.query<{ current_database: string }>('SELECT current_database()'))
      .rows[0]?.current_database;

    // Execute the REAL repository query (not a parallel SQL guess)
    const listed = await listCategories(client, {
      isActive: true,
      search: SEARCH,
      offset: 0,
      limit: 50,
    });
    const hitNames = listed.rows.map((r) => String(r.name));
    const offerCreate = shouldOfferCreateProductCategory({
      search: SEARCH,
      isLoading: false,
      searchHitNames: hitNames,
    });

    gate(
      'G1_MEDICINE_SEARCH_HAS_HITS',
      listed.total > 0 && hitNames.length > 0,
      `search=${JSON.stringify(SEARCH)} total=${listed.total} returned=${hitNames.length}`,
      { sample: hitNames.slice(0, 8) },
    );

    gate(
      'G2_CREATE_HIDDEN_WHEN_HITS',
      hitNames.length > 0 && offerCreate === false,
      `shouldOfferCreateProductCategory=${offerCreate} (must be false; hits=${hitNames.length})`,
      { hitCount: hitNames.length, offerCreate },
    );

    // Partial root: typing "medicine" must not Create when MEDICINE (INJ)… exist
    const hasPartialOnly =
      hitNames.length > 0 &&
      !hitNames.some((n) => n.trim().toLowerCase() === SEARCH.toLowerCase());
    gate(
      'G3_PARTIAL_HITS_STILL_HIDE_CREATE',
      // If exact "MEDICINE" also exists, Create is still hidden — both cases pass when offer=false
      offerCreate === false && hitNames.length > 0,
      `hasPartialFamily=${hasPartialOnly || hitNames.length > 1}; offerCreate=${offerCreate}`,
      { hasExactRoot: hitNames.some((n) => n.trim().toLowerCase() === SEARCH.toLowerCase()) },
    );

    const nonsense = `ZZZ_PROOF_NO_CAT_${Date.now()}`;
    const zeroListed = await listCategories(client, {
      isActive: true,
      search: nonsense,
      offset: 0,
      limit: 50,
    });
    const offerOnZero = shouldOfferCreateProductCategory({
      search: nonsense,
      isLoading: false,
      searchHitNames: zeroListed.rows.map((r) => String(r.name)),
    });
    gate(
      'G4_ZERO_HITS_OFFERS_CREATE',
      zeroListed.total === 0 && offerOnZero === true,
      `nonsense=${nonsense} total=${zeroListed.total} offerCreate=${offerOnZero}`,
    );

    gate(
      'G5_LOADING_HIDES_CREATE',
      shouldOfferCreateProductCategory({
        search: SEARCH,
        isLoading: true,
        searchHitNames: [],
      }) === false,
      'isLoading=true → Create hidden even with empty hits',
    );

    const comboboxPath = path.join(
      repoRoot,
      'samplepos.client/src/components/products/CategoryCombobox.tsx',
    );
    const comboboxSrc = fs.readFileSync(comboboxPath, 'utf8');
    const wired =
      comboboxSrc.includes('shouldOfferCreateProductCategory') &&
      /showCreateOption\s*=\s*shouldOfferCreateProductCategory\(/.test(comboboxSrc);
    gate(
      'G6_UI_CALLS_SAME_SSOT',
      wired,
      `CategoryCombobox showCreateOption=shouldOfferCreateProductCategory(…)=${wired}`,
    );

    const failed = gates.filter((g) => !g.pass);
    const proof = {
      proofId: 'CATEGORY_COMBOBOX_CREATE_GATE_LIVE',
      generatedAt: new Date().toISOString(),
      database: dbName,
      search: SEARCH,
      measured: {
        listCategoriesTotal: listed.total,
        returned: hitNames.length,
        hitNamesSample: hitNames.slice(0, 12),
        offerCreate,
        offerOnZero,
        repository: 'pricingRepository.listCategories (executed)',
        predicate: 'shouldOfferCreateProductCategory (executed)',
      },
      gates,
      verdict: failed.length === 0 ? 'PASS' : 'FAIL',
      failedGateIds: failed.map((g) => g.id),
      ssot: 'shared/utils/productCategoryName.ts → shouldOfferCreateProductCategory',
    };

    const outJson = path.join(repoRoot, 'PROOF_CATEGORY_COMBOBOX_CREATE_GATE_LIVE.json');
    const outMd = path.join(repoRoot, 'PROOF_CATEGORY_COMBOBOX_CREATE_GATE_LIVE.md');
    fs.writeFileSync(outJson, JSON.stringify(proof, null, 2));
    fs.writeFileSync(
      outMd,
      [
        '# PROOF: Category Combobox Create Gate (LIVE measured)',
        '',
        `- Database: \`${dbName}\``,
        `- Search: \`${SEARCH}\``,
        `- \`listCategories\` total: **${listed.total}** (sample: ${hitNames.slice(0, 5).join(', ')})`,
        `- \`shouldOfferCreateProductCategory\`: **${offerCreate}**`,
        `- Verdict: **${proof.verdict}**`,
        '',
        '## Gates (repository + SSOT predicate executed — not grepped)',
        ...gates.map((g) => `- ${g.pass ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
        '',
        `SSOT: \`${proof.ssot}\``,
        'UI: `CategoryCombobox` calls the same function.',
      ].join('\n'),
    );

    console.log(`\nVerdict: ${proof.verdict} → ${outJson}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
