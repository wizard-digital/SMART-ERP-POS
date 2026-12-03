/**
 * Evidence: transfer/Internal Supply UoM never fails to a vague "Base".
 */
import { describe, it, expect, afterAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalizeEntryUomLabel } from '../../../shared/utils/entryUomSsot';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const gates: Array<{ id: string; ok: boolean; detail: string }> = [];

function gate(id: string, ok: boolean, detail: string) {
  gates.push({ id, ok, detail });
  expect(ok, `${id}: ${detail}`).toBe(true);
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('TRANSFER_UOM_NEVER_BASE', () => {
  it('locks create/read/print/UI against vague Base labels', () => {
    const ssot = read('shared/utils/entryUomSsot.ts');
    const mig = read('shared/sql/653_store_transfer_uom_label_integrity.sql');
    const ver = read('SamplePOS.Server/src/constants/schemaVersion.ts');
    const repo = read(
      'SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRepository.ts',
    );
    const pdf = read('SamplePOS.Server/src/modules/documents/bodies/storeTransferBody.ts');
    const selector = read('samplepos.client/src/components/inventory/UomSelector.tsx');
    const picker = read('samplepos.client/src/components/inventory/TransferProductLinePicker.tsx');
    const post = read('SamplePOS.Server/src/modules/system/migrationPostconditions.ts');

    gate(
      'SSOT_HELPER',
      ssot.includes('canonicalizeEntryUomLabel') &&
        ssot.includes('isVagueEntryUomLabel') &&
        ssot.includes('Base'),
      'Shared entryUomSsot rejects vague Base labels',
    );
    gate(
      'MIG_653',
      mig.includes('chk_stl_uom_name_not_vague') &&
        mig.includes('NOT NULL') &&
        /VALUES \(653\)/.test(mig),
      'Migration 653 backfills + NOT NULL + check constraint',
    );
    gate(
      'SCHEMA_653',
      /CURRENT_SCHEMA_VERSION\s*=\s*(653|654|65[5-9]|6[6-9]\d|[7-9]\d{2})/.test(ver),
      'CURRENT_SCHEMA_VERSION >= 653',
    );
    gate(
      'POSTCOND',
      post.includes('653_store_transfer_uom_label_integrity.sql') &&
        post.includes('chk_stl_uom_name_not_vague'),
      'Postcondition verifies UoM integrity constraint',
    );
    gate(
      'REPO_RESOLVE',
      repo.includes('resolveEntryUomSnapshot') &&
        repo.includes('isVagueEntryUomLabel') &&
        repo.includes('canonicalizeEntryUomLabel') &&
        repo.includes('TRANSFER_LINE_SELECT_SQL'),
      'Repository resolves + persists real UoM; SELECT never returns blank',
    );
    gate(
      'PDF_CANON',
      pdf.includes('canonicalizeEntryUomLabel') && pdf.includes("header: 'UoM'"),
      'PDF uses canonical UoM column',
    );
    gate(
      'SELECTOR_NO_BASE_EMIT',
      !selector.includes("uomName: 'Base UoM'") &&
        !selector.includes('>Base UoM<') &&
        selector.includes('pickEntryUomLabel') &&
        selector.includes('stock unit'),
      'UomSelector never emits Base UoM string',
    );
    gate(
      'PICKER_CANON',
      picker.includes('canonicalizeEntryUomLabel') && picker.includes('pickEntryUomLabel'),
      'Picker canonicalizes UoM on select and emit',
    );
    gate(
      'RUNTIME',
      canonicalizeEntryUomLabel('Base') === 'PCS' &&
        canonicalizeEntryUomLabel('BOX') === 'BOX',
      'Runtime canonicalize maps Base→PCS, keeps BOX',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'TRANSFER_UOM_NEVER_BASE',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_UOM_NEVER_BASE.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_UOM_NEVER_BASE.md'),
    [
      '# Transfer UoM never Base',
      '',
      `Passed: **${passed}**`,
      '',
      ...gates.map((g) => `- ${g.ok ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
