/**
 * Evidence: Internal Supply / store transfer multi-UoM SSOT.
 * Request UoM (BOX/CARTON/PACK/PCS) is snapshotted; stock stays base.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  displayQtyFromBase,
  formatBaseQtyInEntryUom,
  poLineBaseQuantity,
} from '../../../shared/utils/po-line-uom';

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

describe('TRANSFER_MUOM_SSOT', () => {
  it('schema + persistence + UI freeze request UoM; stock stays base', () => {
    const migration = read('shared/sql/652_store_transfer_line_uom.sql');
    const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');
    const types = read('shared/types/storeTransfer.ts');
    const repo = read('SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRepository.ts');
    const routes = read('SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRoutes.ts');
    const picker = read('samplepos.client/src/components/inventory/TransferProductLinePicker.tsx');
    const page = read('samplepos.client/src/pages/inventory/StoreTransfersPage.tsx');
    const workspace = read(
      'samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx',
    );
    const drawer = read(
      'samplepos.client/src/components/inventory/TransferRequestDetailDrawer.tsx',
    );
    const pdf = read('SamplePOS.Server/src/modules/documents/bodies/storeTransferBody.ts');
    const poUom = read('shared/utils/po-line-uom.ts');
    const api = read('samplepos.client/src/utils/api.ts');
    const warehouseHook = read('samplepos.client/src/hooks/useWarehouse.ts');

    gate(
      'MIG_652',
      migration.includes('uom_id') &&
        migration.includes('uom_name') &&
        migration.includes('conversion_factor') &&
        /VALUES \(652\)/.test(migration),
      'Migration 652 adds transfer line UoM snapshot columns',
    );
    gate(
      'SCHEMA_VER',
      /CURRENT_SCHEMA_VERSION\s*=\s*(65[2-9]|6[6-9]\d|[7-9]\d{2})/.test(schemaVer),
      'CURRENT_SCHEMA_VERSION >= 652 (UoM columns)',
    );
    gate(
      'TYPE_SSOT',
      types.includes('Unit of entry') &&
        types.includes('conversionFactor') &&
        types.includes('always BASE'),
      'StoreTransferLine documents base qty + entry UoM',
    );
    gate(
      'REPO_INSERT',
      repo.includes('uom_id, uom_name, conversion_factor') &&
        repo.includes('line.uomId') &&
        repo.includes('line.uomName'),
      'Repository persists UoM snapshot on insert',
    );
    gate(
      'ROUTE_DTO',
      routes.includes('uomId') &&
        routes.includes('uomName') &&
        routes.includes('conversionFactor') &&
        routes.includes('Base inventory qty'),
      'Create route accepts UoM snapshot; quantity is base',
    );
    gate(
      'PICKER_BASE',
      picker.includes('poLineBaseQuantity') &&
        picker.includes('uomId: line.selectedUomId') &&
        picker.includes('conversionFactor: line.conversionFactor'),
      'Picker converts entry→base before emit and snapshots UoM',
    );
    gate(
      'CREATE_PAYLOAD',
      page.includes('uomId: l.uomId') &&
        page.includes('uomName: l.uomName') &&
        page.includes('conversionFactor: l.conversionFactor'),
      'Create payload forwards UoM snapshot',
    );
    const createStart = api.indexOf('create:', api.indexOf('storeTransfers:'));
    const createEnd = api.indexOf('previewAssortment:', createStart);
    const createBlock = createStart >= 0 && createEnd > createStart ? api.slice(createStart, createEnd) : '';
    const schemaStart = routes.indexOf('CreateTransferSchema');
    const schemaEnd = routes.indexOf('TransferStageLineSchema', schemaStart);
    const schemaBlock =
      schemaStart >= 0 && schemaEnd > schemaStart ? routes.slice(schemaStart, schemaEnd) : '';
    const parityFields = [
      'forceWorkflowMode',
      'uomId',
      'uomName',
      'conversionFactor',
      'productLotId',
      'quantity',
    ] as const;
    const missingApi = parityFields.filter((f) => !createBlock.includes(f));
    const missingSchema = parityFields.filter((f) => !schemaBlock.includes(f));

    gate(
      'CLIENT_CREATE_TYPES',
      missingApi.length === 0 &&
        missingSchema.length === 0 &&
        createBlock.includes("forceWorkflowMode?: 'REQUEST'") &&
        warehouseHook.includes('CreateStoreTransferInput') &&
        warehouseHook.includes('Parameters<typeof api.warehouse.storeTransfers.create>') &&
        !/lines:\s*Array<\{\s*productLotId:\s*string;\s*quantity:\s*number;\s*\}>/.test(warehouseHook),
      'Create field parity route↔api + hook derives api type (no qty-only hole)',
    );
    gate(
      'APPROVE_FREEZE',
      workspace.includes('requestedConversionFactor') &&
        workspace.includes('requestedUomName') &&
        workspace.includes('line.uomId') &&
        workspace.includes('line.conversionFactor') &&
        workspace.includes('edit?.requestedConversionFactor'),
      'Approve seeds from line snapshot; Requested columns ignore Approved UoM edits',
    );
    gate(
      'DETAIL_ENTRY',
      drawer.includes('formatBaseQtyInEntryUom') &&
        drawer.includes('requestedEntryDisplay') &&
        drawer.includes('data-requested-entry'),
      'Detail drawer shows entry UoM quantities',
    );
    gate(
      'PDF_ENTRY',
      pdf.includes("header: 'UoM'") &&
        pdf.includes('displayQtyFromBase') &&
        pdf.includes('entryUomLabel') &&
        pdf.includes('conversionFactor'),
      'PDF body has UoM column + entry qty display',
    );
    gate(
      'DECIMAL_SSOT',
      poUom.includes('displayQtyFromBase') &&
        poUom.includes('poLineBaseQuantity') &&
        poUom.includes('Decimal'),
      'Shared Decimal helpers are SSOT for base↔entry',
    );

    // Runtime math proof (no assumptions)
    const base = poLineBaseQuantity(2, 24);
    gate('MATH_BASE', base === 48, `2 BOX×24 = 48 base (got ${base})`);
    gate(
      'MATH_DISPLAY',
      displayQtyFromBase(48, 24) === '2',
      '48 base ÷ 24 = 2 BOX',
    );
    gate(
      'MATH_LABEL',
      formatBaseQtyInEntryUom(48, 24, 'BOX') === '2 BOX',
      'formatBaseQtyInEntryUom labels BOX',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'TRANSFER_MUOM_SSOT',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_MUOM_SSOT.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_MUOM_SSOT.md'),
    [
      '# Transfer multi-UoM SSOT',
      '',
      `Passed: **${passed}**`,
      '',
      ...gates.map((g) => `- ${g.ok ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
