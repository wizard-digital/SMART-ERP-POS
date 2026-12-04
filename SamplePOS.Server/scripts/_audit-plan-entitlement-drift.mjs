/**
 * Drift hunter: reports hub/path/App + settings catalog vs UI/API.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const hub = read('samplepos.client/src/pages/ReportsPage.tsx');
const cat = read('shared/capabilities/planReportCatalog.ts');
const app = read('samplepos.client/src/App.tsx');
const layout = read('samplepos.client/src/components/Layout.tsx');
const inv = read('samplepos.client/src/config/inventoryReportCatalog.ts');
const settingCat = read('shared/capabilities/planSettingCatalog.ts');
const capCat = read('shared/capabilities/tenantCapabilityCatalog.ts');
const panel = read('samplepos.client/src/components/settings/TenantCapabilitiesSettingsPanel.tsx');
const sysTab = read('samplepos.client/src/pages/settings/tabs/SystemSettingsTab.tsx');
const ctrl = read('SamplePOS.Server/src/modules/system-settings/systemSettingsController.ts');
const acct = read('samplepos.client/src/components/AccountingLayout.tsx');
const resolvePathFn = cat.includes("if (!report) return true");

const opt = [...new Set([...hub.matchAll(/value:\s*'([A-Z0-9_]+)'/g)].map((m) => m[1]))];
const hubs = [...cat.matchAll(/hubKey:\s*'([A-Z0-9_]+)'/g)].map((m) => m[1]);
const nullHubs = [...cat.matchAll(/hubKey:\s*null/g)].length;
const paths = [...cat.matchAll(/path:\s*'(\/reports[^']+)'/g)].map((m) => m[1]);
const gated = [...app.matchAll(/ReportFeatureGate path="([^"]+)"/g)].map((m) => m[1]);
const hubSet = new Set(hubs);
const pathSet = new Set(paths);
const missingHubFromCat = opt.filter((v) => !hubSet.has(v));
const extraHubInCat = [...hubSet].filter((v) => !opt.includes(v));
const gatedNotInCat = gated.filter((p) => !pathSet.has(p));
const catPathNotGated = paths.filter((p) => !gated.includes(p));

const chips = [...hub.matchAll(/planAllowsPath\('([^']+)'\)/g)].map((m) => m[1]);
const usesHubFilter = hub.includes('planAllowsHub') && hub.includes('useReportHubAllows');
const stillHasOldMap = hub.includes('REPORT_OPTION_PLAN_PATH');

// ORDERS navigate without hub entitlement check on generate path?
const ordersNav = hub.includes("navigate('/reports/orders") || hub.includes('navigate(`/reports/orders');
const generateHandlerChecksHub = hub.includes('planAllowsHub(selectedReport)');
const serverGenerateGatesHub =
  read('SamplePOS.Server/src/modules/reports/reportsController.ts').includes(
    'getPlanReportByHubKey',
  ) &&
  read('SamplePOS.Server/src/modules/reports/reportsController.ts').includes('planHasReport');
const ordersPage = read('samplepos.client/src/pages/reports/OrdersReportPage.tsx');
const ordersModeGate =
  ordersPage.includes("useReportAccess('report.orders')") &&
  ordersPage.includes("useReportAccess('report.cancelled_orders_report')");
const pathFailClosed =
  /if\s*\(!report\)\s*return\s*false/.test(cat) ||
  /Fail-closed once catalog/.test(cat);
const pathAllowOpen = /if\s*\(!report\)\s*return\s*true/.test(cat);

// Inventory report cards
const invPaths = [...inv.matchAll(/path:\s*'(\/reports[^']+)'/g)].map((m) => m[1]);
const invMissing = invPaths.filter((p) => !pathSet.has(p));

// Layout report deep links
const layoutReportPaths = [...layout.matchAll(/['"](\/reports\/[^'"]+)['"]/g)].map((m) => m[1]);
const layoutUngated = layoutReportPaths.filter((p) => !pathSet.has(p.split('?')[0]));

const capsWithSettingPanel = [];
{
  const blocks = capCat.split(/\{\s*\n\s*id:/).slice(1);
  for (const b of blocks) {
    const id = b.match(/^\s*'([a-z_]+)'/)?.[1];
    const panelKind = b.match(/settingsPanel:\s*'([^']+)'/)?.[1];
    if (id && (panelKind === 'optional_modules' || panelKind === 'warehouse')) {
      capsWithSettingPanel.push({ id, panelKind });
    }
  }
}
const settingIdsExpected = capsWithSettingPanel.map((c) => `setting.${c.id}`);
const settingIdsInFile = settingCat.includes('TENANT_CAPABILITY_CATALOG.filter');

const panelFiltersPlan = panel.includes('planAllowsSetting');
const multistorePlanGate = sysTab.includes("useSettingAccess('multistore')");
const apiGate = ctrl.includes('assertPlanAllowsCapabilityEnables');

const acctReportPaths = [...acct.matchAll(/path:\s*'(\/accounting\/[^']+)'/g)]
  .map((m) => m[1])
  .filter((p) => /balance-sheet|profit-loss|financial-statements/.test(p));

const bugs = [];
if (missingHubFromCat.length) bugs.push({ id: 'HUB_MISSING_FROM_CATALOG', detail: missingHubFromCat });
if (extraHubInCat.length) bugs.push({ id: 'HUB_EXTRA_IN_CATALOG', detail: extraHubInCat });
if (gatedNotInCat.length) bugs.push({ id: 'APP_GATE_NOT_IN_CATALOG', detail: gatedNotInCat });
if (catPathNotGated.length) bugs.push({ id: 'CAT_PATH_NOT_APP_GATED', detail: catPathNotGated });
if (stillHasOldMap) bugs.push({ id: 'STALE_REPORT_OPTION_PLAN_PATH', detail: 'old partial path map still present' });
if (invMissing.length) bugs.push({ id: 'INV_CARD_PATH_NOT_IN_CATALOG', detail: invMissing });
if (!generateHandlerChecksHub)
  bugs.push({ id: 'HUB_GENERATE_NO_CLIENT_CHECK', detail: 'handleGenerateReport missing planAllowsHub' });
if (!serverGenerateGatesHub)
  bugs.push({ id: 'HUB_GENERATE_NO_SERVER_CHECK', detail: 'POST /generate missing report.* check' });
if (pathAllowOpen || !pathFailClosed)
  bugs.push({ id: 'UNCATALOGUED_PATH_ALLOW_OPEN', detail: 'resolveReportAccessByPath fail-open' });
if (!ordersModeGate)
  bugs.push({
    id: 'CANCELLED_ORDERS_PATH_ENTITLEMENT_MISMATCH',
    detail: 'Orders page mode=cancelled must check report.cancelled_orders_report',
  });
if (!panelFiltersPlan) bugs.push({ id: 'SETTINGS_PANEL_NO_PLAN_FILTER', detail: true });
if (!multistorePlanGate) bugs.push({ id: 'MULTISTORE_NO_PLAN_GATE', detail: true });
if (!apiGate) bugs.push({ id: 'SETTINGS_PATCH_NO_PLAN_GATE', detail: true });

// Labels mismatch risk: SALES_REPORT hub vs report.sales_analysis id
const salesHub = cat.includes("hubKey: 'SALES_REPORT'") && cat.includes("id: 'report.sales_analysis'");

console.log(
  JSON.stringify(
    {
      counts: {
        reportOptions: opt.length,
        catalogHubKeys: hubs.length,
        catalogNullHub: nullHubs,
        catalogPaths: paths.length,
        appGates: gated.length,
        settingCaps: capsWithSettingPanel.length,
        settingIdsExpected: settingIdsExpected.length,
      },
      missingHubFromCat,
      extraHubInCat,
      gatedNotInCat,
      catPathNotGated,
      chips,
      invPaths,
      invMissing,
      layoutReportPaths: [...new Set(layoutReportPaths)],
      layoutUngated,
      acctReportPaths,
      salesHubMappingOk: salesHub,
      settingIdsExpected,
      settingDerivedFromCaps: settingIdsInFile,
      bugs,
      bugCount: bugs.length,
    },
    null,
    2,
  ),
);
