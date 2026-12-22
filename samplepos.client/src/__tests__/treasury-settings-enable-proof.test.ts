/**
 * Client proof: Treasury Documents admin enablement lives under Settings → Tax.
 * Run: npx vitest run src/__tests__/treasury-settings-enable-proof.test.ts
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');

function readSrc(relativePath: string): string {
  return readFileSync(resolve(root, relativePath), 'utf8');
}

describe('Treasury Settings → Tax enable toggle — static proof', () => {
  it('Tax tab includes the Treasury documents toggle and saves it immediately (not via Save Tax Settings)', () => {
    const src = readSrc('pages/settings/tabs/SystemSettingsTab.tsx');
    expect(src).toContain('function TaxSettings');
    expect(src).toContain('treasuryDocumentEnabled?: boolean');

    // The catalog-driven modules panel renders after the tax form closes, so its toggles
    // save on change and are never bundled into Save Tax Settings.
    const taxStart = src.indexOf('function TaxSettings');
    const saveTax = src.indexOf('Save Tax Settings', taxStart);
    const formEnd = src.indexOf('</form>', saveTax);
    const panelAt = src.indexOf('<TenantCapabilitiesSettingsPanel', taxStart);
    expect(src.slice(taxStart, saveTax)).toContain('data-tax-settings-form');
    expect(panelAt).toBeGreaterThan(formEnd);
    expect(panelAt).toBeLessThan(src.indexOf('function AlertSettings'));

    const catalog = readSrc('../../shared/capabilities/tenantCapabilityCatalog.ts');
    const treasury = catalog.slice(catalog.indexOf("id: 'treasury_documents'"));
    expect(treasury).toContain("label: 'Treasury documents'");
    expect(treasury).toContain("settingsKey: 'treasuryDocumentEnabled'");

    const panel = readSrc('components/settings/TenantCapabilitiesSettingsPanel.tsx');
    expect(panel).toContain('const inputId = def.settingsKey');
    expect(panel).toContain('onSave(patch)');
  });

  it('Disabled notice points operators to Settings → Tax', () => {
    const notice = readSrc('components/treasury/TreasuryFeatureDisabledNotice.tsx');
    expect(notice).toContain('Settings → Tax → Modules &amp; engines → Treasury documents');
    expect(notice).not.toContain('treasury_document_enabled');
    expect(notice).not.toContain('POST /api/treasury/documents');

    const page = readSrc('pages/accounting/TreasuryDocumentsPage.tsx');
    expect(page).toContain('TreasuryFeatureDisabledNotice');
  });

  it('client API can read treasury enabled state', () => {
    const api = readSrc('utils/api.ts');
    expect(api).toMatch(/getEnabled:\s*\(\)\s*=>\s*apiClient\.get/);
    expect(api).toContain('treasury/enabled');
  });
});
