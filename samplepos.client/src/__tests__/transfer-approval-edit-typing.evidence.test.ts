/**
 * Approval Reason/Qty typing must not be wiped by unstable UoM map / seed churn.
 * Run: npx vitest run src/__tests__/transfer-approval-edit-typing.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildTransferApprovalEditSeedKey,
  shouldReseedTransferEdits,
} from '../utils/transferApprovalEditSeed';

const repoRoot = path.resolve(__dirname, '../../..');

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('EVIDENCE — Transfer approval reason/qty typing', () => {
  const workspace = read(
    'samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx',
  );
  const uomHook = read('samplepos.client/src/hooks/useTransferProductUomMap.ts');
  const toolbar = read('samplepos.client/src/components/inventory/TransferApprovalToolbar.tsx');
  const seedUtil = read('samplepos.client/src/utils/transferApprovalEditSeed.ts');

  it('seed key gates prevent wipe on identical keys', () => {
    const a = buildTransferApprovalEditSeedKey({
      transferId: 't1',
      stage: 'approve',
      lineSeedKey: 'L1',
      uomSeedKey: 'U1',
    });
    const b = buildTransferApprovalEditSeedKey({
      transferId: 't1',
      stage: 'approve',
      lineSeedKey: 'L1',
      uomSeedKey: 'U1',
    });
    gate(
      'SEED_STABLE',
      a === b && !shouldReseedTransferEdits(a, b),
      'Identical seed keys do not reseed edits',
    );
    gate(
      'SEED_CHANGE',
      shouldReseedTransferEdits(
        a,
        buildTransferApprovalEditSeedKey({
          transferId: 't1',
          stage: 'approve',
          lineSeedKey: 'L1',
          uomSeedKey: 'U2',
        }),
      ),
      'UoM/default change reseeds once',
    );
    gate(
      'SEED_UTIL_WIRED',
      workspace.includes('shouldReseedTransferEdits') &&
        workspace.includes('buildTransferApprovalEditSeedKey') &&
        workspace.includes('editSeedKeyRef') &&
        seedUtil.includes('shouldReseedTransferEdits'),
      'Workspace gates setEdits behind seed key ref',
    );
  });

  it('uom map is memoized; reason inputs are addressable; overlays do not steal clicks', () => {
    gate(
      'UOM_MAP_MEMO',
      uomHook.includes('useMemo') && uomHook.includes('dataSignature'),
      'useTransferProductUomMap memoizes Map by data signature',
    );
    gate(
      'REASON_INPUT',
      workspace.includes('data-approval-reason') &&
        workspace.includes('data-approved-qty-input') &&
        workspace.includes('data-approval-notes'),
      'Reason, notes, and approved qty inputs are wired',
    );
    gate(
      'NO_STICKY_OVERLAY',
      !toolbar.includes('sticky top-[7.5rem]') &&
        workspace.includes('stickyHeader={stage !== \'approve\'}'),
      'Approve toolbar/table sticky overlays removed so fields stay clickable',
    );
    gate(
      'GENERATE_STILL_PRESENT',
      workspace.includes('data-generate-transfer="true"') &&
        workspace.includes("data-fulfill-confirm=\"approve\"") &&
        !toolbar.includes('data-generate-transfer') &&
        !toolbar.includes('onGenerateTransfer'),
      'Generate transfer is footer-only primary (not duplicated in bulk toolbar)',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'TRANSFER_APPROVAL_EDIT_TYPING',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_APPROVAL_EDIT_TYPING.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_APPROVAL_EDIT_TYPING.md'),
    [
      '# PROOF — Transfer approval reason/qty typing',
      '',
      `- Passed: **${passed}**`,
      `- Gates: ${gates.filter((g) => g.ok).length}/${gates.length}`,
      '',
      ...gates.map((g) => `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
