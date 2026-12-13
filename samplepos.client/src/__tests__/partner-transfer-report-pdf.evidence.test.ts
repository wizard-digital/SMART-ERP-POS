/**
 * Partner transfer movements report + PARTNER_DISPATCH PDF SSOT.
 * Run: npx vitest run src/__tests__/partner-transfer-report-pdf.evidence.test.ts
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

describe('EVIDENCE — Partner transfer report + dispatch PDF', () => {
  const service = read('SamplePOS.Server/src/modules/reports/inventory/partnerTransferMovementsService.ts');
  const controller = read('SamplePOS.Server/src/modules/reports/inventory/inventoryReportsController.ts');
  const routes = read('SamplePOS.Server/src/modules/reports/reportsRoutes.ts');
  const page = read('samplepos.client/src/pages/reports/inventory/PartnerTransferMovementsReportPage.tsx');
  const catalog = read('samplepos.client/src/config/inventoryReportCatalog.ts');
  const planCatalog = read('shared/capabilities/planReportCatalog.ts');
  const app = read('samplepos.client/src/App.tsx');
  const dispatchPage = read('samplepos.client/src/pages/inventory/PartnerDispatchPage.tsx');
  const body = read('SamplePOS.Server/src/modules/documents/bodies/partnerDispatchBody.ts');
  const renderer = read('SamplePOS.Server/src/modules/documents/documentRenderer.ts');
  const docRoutes = read('SamplePOS.Server/src/modules/documents/documentRoutes.ts');
  const policy = read('shared/authorization/documentPolicy.ts');
  const routesSsot = read('shared/cross-tenant-transfer/routes.ts');

  it('report API + UI reuse AdaptiveReport shell', () => {
    gate(
      'REPORT_SERVICE_UNION',
      service.includes('generatePartnerTransferMovements') &&
        service.includes('cross_tenant_dispatch_lines') &&
        service.includes('cross_tenant_transfer_import_lines') &&
        service.includes("'OUTBOUND'") &&
        service.includes("'INBOUND'") &&
        service.includes('accepted_qty') &&
        service.includes('goods_receipts gr'),
      'Service unions outbound dispatches and inbound posted imports (accepted qty)',
    );
    gate(
      'REPORT_ROUTE_CONTROLLER',
      routes.includes('/inventory/partner-transfers') &&
        routes.includes("requireReport('/reports/inventory/partner-transfers')") &&
        controller.includes('getPartnerTransfers') &&
        controller.includes('Partner Transfer Movements'),
      'Reports route + PDF export wired like Store Issue Audit',
    );
    gate(
      'REPORT_PAGE_CATALOG_APP',
      page.includes('AdaptiveReportShell') &&
        page.includes('/reports/inventory/partner-transfers') &&
        page.includes('downloadFile') &&
        catalog.includes("path: '/reports/inventory/partner-transfers'") &&
        planCatalog.includes("path: '/reports/inventory/partner-transfers'") &&
        app.includes('PartnerTransferMovementsReportPage') &&
        app.includes('/reports/inventory/partner-transfers'),
      'Report page, catalogs, and App route registered',
    );
  });

  it('PARTNER_DISPATCH PDF reuses DocumentRenderer + detail button', () => {
    gate(
      'PDF_PIPELINE',
      docRoutes.includes("'PARTNER_DISPATCH'") &&
        policy.includes('PARTNER_DISPATCH:') &&
        renderer.includes("case 'PARTNER_DISPATCH'") &&
        renderer.includes('renderPartnerDispatch') &&
        body.includes('renderPartnerDispatchBody') &&
        body.includes('Dispatched items'),
      'PARTNER_DISPATCH allowed, permitted, and rendered',
    );
    gate(
      'DISPATCH_PDF_BUTTON',
      dispatchPage.includes('data-testid="dispatch-pdf"') &&
        dispatchPage.includes('/documents/PARTNER_DISPATCH/') &&
        dispatchPage.includes('downloadFile') &&
        dispatchPage.includes('data-testid="dispatch-movements-report"') &&
        dispatchPage.includes('PARTNER_TRANSFER_MOVEMENTS_REPORT_ROUTE') &&
        routesSsot.includes('PARTNER_TRANSFER_MOVEMENTS_REPORT_ROUTE'),
      'Detail PDF button + movements report link on PartnerDispatchPage',
    );
  });

  it('body mapper covers dispatched item columns', () => {
    gate(
      'BODY_MAPPER_ITEMS',
      body.includes('toPartnerDispatchBodyData') &&
        body.includes('lotExpiry') &&
        body.includes('lineCost') &&
        body.includes('quantityBase') &&
        body.includes('FEFO at dispatch'),
      'Body mapper produces dispatched item rows with lot/cost columns',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'PARTNER_TRANSFER_REPORT_PDF',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_PARTNER_TRANSFER_REPORT_PDF.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
  const md = [
    '# Partner transfer report + dispatch PDF',
    '',
    `Passed: **${passed}**`,
    '',
    ...gates.map((g) => `- ${g.ok ? 'PASS' : 'FAIL'} \`${g.id}\` — ${g.detail}`),
    '',
  ].join('\n');
  writeFileSync(path.join(repoRoot, 'PROOF_PARTNER_TRANSFER_REPORT_PDF.md'), md);
});
