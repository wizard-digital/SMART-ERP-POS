/**
 * Accurate reverify: Internal Supply client surface — no mismatch / no duplicate.
 * Proves live SSOT membership, create-field parity (server↔api↔hook↔page), and
 * scans for forked open-status sets / legacy issue aliases.
 *
 * Run: npx vitest run src/__tests__/internal-supply-client-surface-reverify.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  OPEN_STORE_TRANSFER_STATUSES,
  OPEN_STORE_TRANSFER_STATUS_SET,
} from '../../../shared/utils/storeTransferStatusSsot';
import { STORE_TRANSFER_STATUSES } from '../../../shared/types/storeTransfer';

const repoRoot = path.resolve(__dirname, '../../..');

type Gate = { id: string; ok: boolean; detail: string; evidence?: Record<string, unknown> };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string, evidence?: Record<string, unknown>): void {
  gates.push({ id, ok, detail, evidence });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'build') continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkTsFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function extractStoreTransfersCreateBlock(apiSrc: string): string {
  const start = apiSrc.indexOf('storeTransfers:');
  expect(start, 'api.warehouse.storeTransfers missing').toBeGreaterThanOrEqual(0);
  const create = apiSrc.indexOf('create:', start);
  expect(create, 'storeTransfers.create missing').toBeGreaterThanOrEqual(0);
  const preview = apiSrc.indexOf('previewAssortment:', create);
  expect(preview, 'previewAssortment marker missing').toBeGreaterThan(create);
  return apiSrc.slice(create, preview);
}

function extractCreateTransferSchemaBlock(routesSrc: string): string {
  const start = routesSrc.indexOf('CreateTransferSchema');
  expect(start, 'CreateTransferSchema missing').toBeGreaterThanOrEqual(0);
  const next = routesSrc.indexOf('TransferStageLineSchema', start);
  expect(next, 'TransferStageLineSchema marker missing').toBeGreaterThan(start);
  return routesSrc.slice(start, next);
}

describe('EVIDENCE — Internal Supply client surface reverify (no mismatch/duplicate)', () => {
  const api = read('samplepos.client/src/utils/api.ts');
  const warehouseHook = read('samplepos.client/src/hooks/useWarehouse.ts');
  const transfersPage = read('samplepos.client/src/pages/inventory/StoreTransfersPage.tsx');
  const routes = read('SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRoutes.ts');
  const server = read('SamplePOS.Server/src/server.ts');
  const reqRoutes = read('SamplePOS.Server/src/modules/requisition/requisitionRoutes.ts');
  const kpRoutes = read('SamplePOS.Server/src/modules/kitchen-production/kitchenProductionRoutes.ts');
  const commandCenter = read('samplepos.client/src/hooks/useInventoryCommandCenter.ts');
  const networkKpis = read('samplepos.client/src/hooks/useWarehouseNetworkKpis.ts');
  const storeDashboard = read('samplepos.client/src/hooks/useStoreDashboard.ts');
  const reqEnabled = read('samplepos.client/src/hooks/useRequisitionEngineEnabled.ts');
  const issueEnabled = read('samplepos.client/src/hooks/useInternalIssueEngineEnabled.ts');
  const issuePage = read('samplepos.client/src/pages/kitchen/KitchenStoreIssuePage.tsx');
  const picker = read('samplepos.client/src/components/kitchen/StoreIssueLinePicker.tsx');

  it('OPEN status SSOT: runtime set matches catalog and includes PARTIAL*', () => {
    const requiredOpen = [
      'DRAFT',
      'APPROVED',
      'PARTIALLY_APPROVED',
      'DISPATCHED',
      'PARTIALLY_DISPATCHED',
      'IN_TRANSIT',
      'PARTIALLY_RECEIVED',
    ] as const;
    const missing = requiredOpen.filter((s) => !OPEN_STORE_TRANSFER_STATUS_SET.has(s));
    const notInCatalog = OPEN_STORE_TRANSFER_STATUSES.filter(
      (s) => !STORE_TRANSFER_STATUSES.includes(s),
    );
    const closedLeak = (['RECEIVED', 'CANCELLED'] as const).filter((s) =>
      OPEN_STORE_TRANSFER_STATUS_SET.has(s),
    );

    gate(
      'OPEN_SET_RUNTIME',
      missing.length === 0 &&
        notInCatalog.length === 0 &&
        closedLeak.length === 0 &&
        OPEN_STORE_TRANSFER_STATUS_SET.size === OPEN_STORE_TRANSFER_STATUSES.length,
      'OPEN_STORE_TRANSFER_STATUS_SET runtime matches catalog; PARTIAL* in; RECEIVED/CANCELLED out',
      {
        size: OPEN_STORE_TRANSFER_STATUS_SET.size,
        missing,
        notInCatalog,
        closedLeak,
        open: [...OPEN_STORE_TRANSFER_STATUSES],
      },
    );

    const consumers = [
      { name: 'commandCenter', src: commandCenter },
      { name: 'networkKpis', src: networkKpis },
      { name: 'storeDashboard', src: storeDashboard },
    ];
    const forked = consumers.filter(
      (c) =>
        !c.src.includes('OPEN_STORE_TRANSFER_STATUS_SET') ||
        /new Set\(\[\s*'DRAFT'\s*,\s*'APPROVED'\s*,\s*'DISPATCHED'\s*,\s*'IN_TRANSIT'\s*\]\)/.test(
          c.src,
        ),
    );
    gate(
      'OPEN_SET_CONSUMERS',
      forked.length === 0,
      'KPI/dashboard hooks import OPEN_STORE_TRANSFER_STATUS_SET; no qty-only forked Set',
      { forked: forked.map((f) => f.name) },
    );
  });

  it('create payload parity: server zod ↔ api create ↔ hook ↔ page (no field mismatch)', () => {
    const createBlock = extractStoreTransfersCreateBlock(api);
    const schemaBlock = extractCreateTransferSchemaBlock(routes);

    const requiredFields = [
      'destinationStoreId',
      'notes',
      'overrideReason',
      'overrideComments',
      'forceWorkflowMode',
      'assortmentExpansions',
      'productLotId',
      'quantity',
      'uomId',
      'uomName',
      'conversionFactor',
    ] as const;

    const missingInApi = requiredFields.filter((f) => !createBlock.includes(f));
    const missingInSchema = requiredFields.filter((f) => !schemaBlock.includes(f));
    const missingInPage = (['forceWorkflowMode', 'uomId', 'uomName', 'conversionFactor'] as const).filter(
      (f) => !transfersPage.includes(f),
    );

    gate(
      'CREATE_FIELD_PARITY',
      missingInApi.length === 0 &&
        missingInSchema.length === 0 &&
        missingInPage.length === 0 &&
        createBlock.includes("forceWorkflowMode?: 'REQUEST'") &&
        schemaBlock.includes("z.literal('REQUEST')") &&
        createBlock.includes('uomId?:') &&
        schemaBlock.includes('uomId:') &&
        createBlock.includes('conversionFactor?:') &&
        schemaBlock.includes('conversionFactor:'),
      'Create fields aligned across route schema, api.create, and StoreTransfersPage',
      { missingInApi, missingInSchema, missingInPage },
    );

    gate(
      'HOOK_DERIVES_API_TYPE',
      warehouseHook.includes(
        'export type CreateStoreTransferInput = Parameters<typeof api.warehouse.storeTransfers.create>[0]',
      ) &&
        warehouseHook.includes('(data: CreateStoreTransferInput) => api.warehouse.storeTransfers.create(data)') &&
        !/lines:\s*Array<\{\s*productLotId:\s*string;\s*quantity:\s*number;\s*\}>/.test(warehouseHook),
      'useCreateStoreTransfer derives CreateStoreTransferInput from api (no qty-only fork)',
    );
  });

  it('no duplicate write surfaces: requisitions flag-only; store-issues single client; no legacy issue aliases', () => {
    gate(
      'REQUISITION_MOUNT_FLAG_ONLY',
      server.includes("app.use('/api/requisitions'") &&
        reqRoutes.includes("writeSurface: 'inventory/store-transfers'") &&
        reqEnabled.includes('api.requisitions.getEnabled') &&
        api.includes("('requisitions/enabled')") &&
        !api.includes("apiClient.post<ApiResponse>('requisitions'") &&
        !/api\.requisitions\.(create|approve|dispatch|receive)/.test(
          [reqEnabled, transfersPage, warehouseHook].join('\n'),
        ),
      'Requisitions: /api/requisitions flag only; REQUEST writes stay on store-transfers',
    );

    gate(
      'STORE_ISSUE_SINGLE_CLIENT',
      server.includes("app.use('/api/store-issues'") &&
        api.includes('storeIssues:') &&
        api.includes("('store-issues/enabled')") &&
        api.includes("('store-issues/post-now'") &&
        issueEnabled.includes('api.storeIssues.getEnabled') &&
        issuePage.includes('api.storeIssues.') &&
        picker.includes('api.storeIssues.availability') &&
        !api.includes('listIssues:') &&
        !api.includes('createIssue:') &&
        !api.includes('listIssueStockProducts:') &&
        !api.includes("'kitchen-production/issues") &&
        !issuePage.includes('api.kitchenProduction.') &&
        !picker.includes('api.kitchenProduction.'),
      'Client Store Issue uses api.storeIssues → /api/store-issues only (no kitchenProduction issue aliases)',
    );

    // Server may still mount issues under kitchen-production for legacy; client must not call it.
    gate(
      'NO_CLIENT_LEGACY_ISSUE_PATH',
      kpRoutes.includes("router.use('/issues'") &&
        !api.includes("'kitchen-production/issues") &&
        !issuePage.includes('kitchen-production/issues') &&
        !picker.includes('kitchen-production/issues'),
      'Legacy kitchen-production/issues mount may exist server-side; client never addresses it',
    );
  });

  it('repo scan: no forked open-status Sets and no duplicate issue client calls under samplepos.client/src', () => {
    const root = path.join(repoRoot, 'samplepos.client', 'src');
    const files = walkTsFiles(root);
    const openForkHits: string[] = [];
    const legacyIssueHits: string[] = [];
    const forkedLabelHits: string[] = [];

    const openForkRe =
      /new Set\(\[\s*['"]DRAFT['"]\s*,\s*['"]APPROVED['"]\s*,\s*['"]DISPATCHED['"]\s*,\s*['"]IN_TRANSIT['"]\s*\]\)/;
    const legacyIssueRe =
      /api\.kitchenProduction\.(listIssues|createIssue|postIssue|listIssueStockProducts|getIssue)\b/;
    const forkedLabelRe = /function\s+internalSupplyStatusLabel\b|const\s+internalSupplyStatusLabel\b/;

    for (const file of files) {
      const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
      if (rel.includes('/__tests__/')) continue;
      const src = readFileSync(file, 'utf8');
      if (openForkRe.test(src)) openForkHits.push(rel);
      if (legacyIssueRe.test(src)) legacyIssueHits.push(rel);
      if (forkedLabelRe.test(src)) forkedLabelHits.push(rel);
    }

    gate(
      'SCAN_NO_OPEN_STATUS_FORK',
      openForkHits.length === 0,
      'No client source redefines DRAFT/APPROVED/DISPATCHED/IN_TRANSIT open Set',
      { openForkHits },
    );
    gate(
      'SCAN_NO_LEGACY_ISSUE_CLIENT',
      legacyIssueHits.length === 0,
      'No client source calls api.kitchenProduction issue aliases',
      { legacyIssueHits },
    );
    gate(
      'SCAN_NO_FORKED_STATUS_LABEL',
      forkedLabelHits.length === 0,
      'No parallel internalSupplyStatusLabel; storeTransferStatusLabel is SSOT',
      { forkedLabelHits },
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'INTERNAL_SUPPLY_CLIENT_SURFACE_REVERIFY',
    passed,
    accuracy:
      'Runtime OPEN set membership + create-field parity (route↔api↔hook↔page) + repo scan for forks/duplicates',
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_CLIENT_SURFACE_REVERIFY.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_CLIENT_SURFACE_REVERIFY.md'),
    [
      '# PROOF — Internal Supply client surface reverify',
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
});
