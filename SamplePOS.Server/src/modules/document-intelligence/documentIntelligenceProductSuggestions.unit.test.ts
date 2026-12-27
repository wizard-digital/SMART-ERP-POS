import type { Pool } from 'pg';
import {
  productDescriptionConflicts,
  rankProductSuggestions,
  reviewProductSuggestions,
} from '../../../../shared/domain/documentIntelligenceProductSuggestions.js';
import type { DocCatalogueCandidate } from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import { runDocumentMatching } from './documentIntelligenceMatchingService.js';

const product = (name: string, i = 0, extra: Partial<DocCatalogueCandidate> = {}): DocCatalogueCandidate => ({
  productId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  sku: `SKU-${i + 1}`,
  barcode: null,
  name,
  baseUomName: 'EA',
  isActive: true,
  ...extra,
});

const names = [
  'Unicast 10mg', 'Unicast 5mg', 'Unicast 4mg',
  'Sediproct cream 20g', 'Sediproct Suppositories 6s',
  'Zycel 100', 'Zycel 200',
  'AMOXICLAV-DENK 500/62.5 MG 16s',
  'Gutta Percha 15-40', 'Gutta Percha 45-80',
  'Ruby Flow A2', 'Ruby Flow A3',
  'Osteocare tabs', 'Osteocure', 'Osteocure K2 30S',
  'Trap tablet', 'Actrapid Insulin Inj 100IU 10ML', 'Ultrapore 9x15cm',
  'Salbutamol 4mg tabs india', 'Salbutamol nebules', 'Salbutamol syrup 100ml india',
  'KY Jelly 50g', 'KY JELLY 50g',
  'Face Mask', 'Face Mask Black',
  'Arbitel-H 80 30s', 'Arbitel 40mg', 'Arbitel AM 40mg/5mg tablets 30s',
  'Flucap caps', 'Cefix 100mg/5ml 30ML', 'Cefix Syrup 100mg/5ml 60ml',
];
const catalogue = names.map((n, i) => product(n, i));
const suggest = (description: string) => {
  const ranked = rankProductSuggestions(description, catalogue);
  return reviewProductSuggestions(description, {
    status: 'AMBIGUOUS',
    candidates: ranked.map((c) => ({ ...c, matchedOn: 'DESCRIPTION' })),
  });
};

describe('precise Document Intelligence product suggestions', () => {
  it.each([
    ['Unicast 10mg Tablet', 'Unicast 10mg'],
    ['Sediproct Suppositories 1x6', 'Sediproct Suppositories 6s'],
    ['Zycel 200mg Caps 10x10 (Celecoxib)', 'Zycel 200'],
    ['Denk - Amoxiclav 500/62.5mg Tab 1x16', 'AMOXICLAV-DENK 500/62.5 MG 16s'],
    ['Gutta Percha 15-40', 'Gutta Percha 15-40'],
    ['Ruby Flow A2', 'Ruby Flow A2'],
    ['Osteocure 3x10', 'Osteocure'],
    ['Trap', 'Trap tablet'],
    ['Face Mask', 'Face Mask'],
    ['Arbitel Am 1x30', 'Arbitel AM 40mg/5mg tablets 30s'],
    ['Flucap 10x10.', 'Flucap caps'],
    ['Cefix 100mg/5ml Syp 30ml', 'Cefix 100mg/5ml 30ML'],
  ])('suggests the corresponding catalogue product for %s', (description, expected) => {
    const result = suggest(description);
    expect(result.suggestion?.name).toBe(expected);
    expect(result.candidates.map((c) => c.name)).toEqual([expected]);
  });

  it.each([
    'Unicast 20mg',
    'Sediproct cream 30g',
    'Ruby Flow A4',
    'Salbutamol 10x10',
    'Cefix 200mg/5ml Syp 30ml',
    'Immodium 10x10',
    '',
  ])('does not suggest a product when %s has no precise match', (description) => {
    expect(suggest(description).suggestion).toBeUndefined();
    expect(suggest(description).candidates).toEqual([]);
  });

  it('requires a choice between duplicate catalogue products', () => {
    const result = suggest('KY Jelly 50g');
    expect(result.suggestion).toBeUndefined();
    expect(result.ambiguous).toBe(true);
    expect(result.candidates).toHaveLength(2);
  });

  it('excludes inactive products and filters stale stored suggestions', () => {
    expect(rankProductSuggestions('Unicast 10mg', [product('Unicast 10mg', 0, { isActive: false })])).toEqual([]);
    const stale = reviewProductSuggestions('Trap', {
      status: 'AMBIGUOUS',
      candidates: [
        { ...product('Actrapid Insulin Inj 100IU 10ML', 0), matchedOn: 'DESCRIPTION', score: 1 },
        { ...product('Trap tablet', 1), matchedOn: 'DESCRIPTION', score: 1 },
      ],
    });
    expect(stale.candidates.map((c) => c.name)).toEqual(['Trap tablet']);
  });

  it('detects conflicting product details', () => {
    expect(productDescriptionConflicts('Gutta Percha 15-40', 'Gutta Percha 45-80')).toContain('size');
    expect(productDescriptionConflicts('Ruby Flow A2', 'Ruby Flow A3')).toContain('variant');
    expect(productDescriptionConflicts('Levocet M Sus 100ml', 'Levocet M Tabs')).toContain('dosage form');
    expect(productDescriptionConflicts('Drez powder 10gm', 'Drez powder 10g')).toEqual([]);
  });

  it('does not automatically match a supplier code to a conflicting product', async () => {
    const rows = catalogue.map((c) => ({
      product_id: c.productId,
      sku: c.sku,
      barcode: c.barcode,
      name: c.name,
      is_active: true,
      track_expiry: false,
      base_uom_name: 'EA',
      purchase_uom_name: null,
    }));
    const wrong = rows.find((r) => r.name === 'Ruby Flow A3')!;
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM suppliers')) return { rows: [] };
        if (sql.includes('p.supplier_product_code')) return { rows: params[0] === 'SHARED' ? [wrong] : [] };
        if (sql.includes('FROM products p') && sql.includes('ORDER BY p.id') && !params.length) return { rows };
        return { rows: [] };
      },
    } as unknown as Pool;
    const result = await runDocumentMatching(pool, {} as never, [
      { sourceLineNumber: 1, description: 'Ruby Flow A2', supplierProductCode: 'SHARED', uom: 'EA' },
      { sourceLineNumber: 2, description: 'Ruby Flow A3', supplierProductCode: 'SHARED', uom: 'EA' },
    ] as never);
    expect(result.lines[0]).toMatchObject({
      localProductId: null,
      status: 'AMBIGUOUS',
      candidates: [expect.objectContaining({ name: 'Ruby Flow A2' })],
    });
    expect(result.lines[0]!.reason).toContain('The product code refers to "Ruby Flow A3"');
    expect(result.lines[1]).toMatchObject({
      localProductId: wrong.product_id,
      status: 'MATCHED_SUPPLIER_CODE',
    });

    const batch = await runDocumentMatching(pool, {} as never, [
      {
        sourceLineNumber: 1,
        description: 'Ruby Flow A2',
        supplierProductCode: 'SHARED',
        uom: 'EA',
        proposedLots: [{ batchNumber: 'SHARED' }],
      },
    ] as never);
    expect(batch.lines[0]).toMatchObject({
      localProductId: null,
      status: 'AMBIGUOUS',
      matchedOn: null,
      candidates: [expect.objectContaining({ name: 'Ruby Flow A2' })],
      reason: 'Description similarity produced candidates only — no automatic selection',
    });
  });
});
