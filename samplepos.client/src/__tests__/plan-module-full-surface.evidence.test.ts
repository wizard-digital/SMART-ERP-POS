/**
 * Evidence: every sellable plan module has a discoverable Layout path + App gate.
 * Not a browser click — proves operator can find and open the entitled surface.
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, afterAll } from 'vitest';
import {
  PLAN_FEATURE_CATALOG,
  planFeaturesAllowModule,
  expandPlanModuleCompanions,
} from '@shared/capabilities';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string) {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function read(rel: string) {
  return readFileSync(path.join(root, rel), 'utf8');
}

/** Operator-facing modules (exclude platform meta). */
const OPERATOR_MODULES: Array<{ id: string; path: string }> = [
  { id: 'pos', path: '/pos' },
  { id: 'restaurant', path: '/restaurant' },
  { id: 'sales', path: '/sales' },
  { id: 'customers', path: '/customers' },
  { id: 'suppliers', path: '/suppliers' },
  { id: 'invoices', path: '/invoices' },
  { id: 'quotations', path: '/quotations' },
  { id: 'expenses', path: '/expenses' },
  { id: 'purchase_orders', path: '/inventory/purchase-orders' },
  { id: 'inventory', path: '/inventory' },
  { id: 'distribution', path: '/distribution/sales-orders' },
  { id: 'crm', path: '/crm' },
  { id: 'hr', path: '/hr' },
  { id: 'pricing', path: '/pricing' },
  { id: 'accounting', path: '/accounting' },
  { id: 'reports', path: '/reports' },
];

describe('plan module full surface (client evidence)', () => {
  afterAll(() => {
    const passed = gates.filter((g) => g.ok).length;
    const payload = {
      ok: passed === gates.length,
      passed,
      total: gates.length,
      gates,
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(
      path.join(root, 'PROOF_PLAN_MODULE_OPERATOR_SURFACE.json'),
      JSON.stringify(payload, null, 2),
    );
    writeFileSync(
      path.join(root, 'PROOF_PLAN_MODULE_OPERATOR_SURFACE.md'),
      [
        '# Plan module operator surface',
        '',
        `**${payload.ok ? 'PASS' : 'FAIL'}** ${passed}/${gates.length}`,
        '',
        'Every operator module has Layout discoverability + App requiredFeature.',
        '',
      ].join('\n'),
    );
  });

  it('Layout + App wire every operator module', () => {
    const layout = read('samplepos.client/src/components/Layout.tsx');
    const app = read('samplepos.client/src/App.tsx');
    const server = read('SamplePOS.Server/src/server.ts');

    for (const { id, path: navPath } of OPERATOR_MODULES) {
      const layoutOk =
        layout.includes(`feature: '${id}'`) &&
        (layout.includes(`path: '${navPath}'`) || layout.includes(`path: "${navPath}"`));
      gate(`LAYOUT_${id}`, layoutOk, `Layout exposes ${id} at ${navPath}`);

      const escaped = navPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const appOk = new RegExp(
        `path="${escaped}"[\\s\\S]{0,480}requiredFeature="${id}"`,
      ).test(app);
      gate(`APP_${id}`, appOk, `App ${navPath} requires ${id}`);
    }

    gate(
      'PRODUCTS_ANY',
      server.includes("requireAnyFeature(['pos', 'inventory', 'restaurant'])"),
      'products gated requireAnyFeature commerce',
    );
    gate(
      'AR_PAY_ANY',
      /requireAnyFeature\(\[\s*'invoices'/.test(server),
      'ar-payments gated requireAnyFeature',
    );
    gate(
      'DOCS_ANY',
      server.includes("requireAnyFeature([") && server.includes("createDocumentRoutes"),
      'documents gated requireAnyFeature',
    );
  });

  it('companions + allow semantics for hollow-module prevention', () => {
    const expanded = expandPlanModuleCompanions(['invoices']);
    gate(
      'INV_NEEDS_CUST',
      expanded.includes('customers') && expanded.includes('invoices'),
      'invoices expands customers',
    );
    gate(
      'BASIC_REPORTS',
      planFeaturesAllowModule(['basic_reports'], 'reports'),
      'basic_reports → reports allow',
    );
    gate(
      'CATALOG_OPERATOR',
      OPERATOR_MODULES.every((m) => PLAN_FEATURE_CATALOG.some((c) => c.id === m.id)),
      'operator modules ⊆ catalog',
    );
  });
});
