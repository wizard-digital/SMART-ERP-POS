/**
 * Approval workspace: editable qty + single primary Generate transfer (footer).
 * Complete immediately is override-only (confirm), not a twin primary.
 * Run: npx vitest run src/__tests__/transfer-approval-qty-manage.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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

describe('EVIDENCE — Transfer approval qty manage + Generate transfer', () => {
  const toolbar = read('samplepos.client/src/components/inventory/TransferApprovalToolbar.tsx');
  const workspace = read(
    'samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx',
  );

  it('one primary finalize path; override is secondary + confirm', () => {
    gate(
      'TOOLBAR_QTY_ONLY',
      toolbar.includes('data-approval-bulk-actions') &&
        toolbar.includes('Set full qty') &&
        toolbar.includes('Set available') &&
        !toolbar.includes('data-generate-transfer') &&
        !toolbar.includes('data-complete-transfer') &&
        !toolbar.includes('onGenerateTransfer') &&
        !toolbar.includes('onCompleteTransfer') &&
        !toolbar.includes('Complete immediately') &&
        !toolbar.includes('Complete transfer'),
      'Bulk toolbar is qty helpers only — no finalize CTAs',
    );
    gate(
      'SET_QTY_NOT_APPROVE_LABEL',
      toolbar.includes('Set full qty') &&
        toolbar.includes('Set available') &&
        !toolbar.includes('Approve all'),
      'Bulk qty buttons are not labeled as Approve',
    );
    gate(
      'FOOTER_GENERATE_PRIMARY',
      workspace.includes("data-fulfill-confirm=\"approve\"") &&
        workspace.includes('data-generate-transfer="true"') &&
        workspace.includes("'Generate transfer'"),
      'Footer exposes single primary Generate transfer',
    );
    gate(
      'OVERRIDE_SECONDARY_CONFIRM',
      workspace.includes('data-complete-transfer-override="true"') &&
        workspace.includes('Complete immediately') &&
        workspace.includes('window.confirm') &&
        workspace.includes('skips dispatch/receive'),
      'Complete immediately is footer override with confirm, not twin primary',
    );
    gate(
      'NO_DUPLICATE_GENERATE_IN_TOOLBAR',
      (workspace.match(/data-generate-transfer="true"/g) || []).length === 1,
      'Generate transfer CTA appears once (footer only)',
    );
  });

  it('DRAFT badges are proposals; qty is editable', () => {
    gate(
      'DRAFT_BADGE_NOT_APPROVED',
      workspace.includes("transferStatus === 'DRAFT'") &&
        workspace.includes("'Full qty'") &&
        workspace.includes("NONE: 'Reject'") &&
        workspace.includes('approvalStillDraft'),
      'DRAFT approve stage shows Full qty / Partial / Reject — not Approved',
    );
    gate(
      'QTY_INPUT',
      workspace.includes('data-approved-qty-input') &&
        workspace.includes("header: 'Approved Qty'"),
      'Approved Qty input is editable per line',
    );
    gate(
      'SET_FULL_NOT_FAKE_APPROVE',
      workspace.includes('data-line-set-full') &&
        workspace.includes('Set full') &&
        workspace.includes('displayQtyFromBase(line.quantity, edit.conversionFactor)') &&
        workspace.includes('requestedConversionFactor'),
      'Row action sets full qty locally; finalize via Generate transfer',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'TRANSFER_APPROVAL_QTY_MANAGE',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_APPROVAL_QTY_MANAGE.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_APPROVAL_QTY_MANAGE.md'),
    [
      '# PROOF — Transfer approval qty manage',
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
