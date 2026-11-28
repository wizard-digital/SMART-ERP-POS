/**
 * SSOT unit proof: Create gate for product category combobox.
 * Run: npx vitest run src/__tests__/productCategoryComboboxCreateGate.test.ts
 */
import { describe, expect, it } from 'vitest';
import {
  productCategoryNamesEqual,
  shouldOfferCreateProductCategory,
} from '../../../shared/utils/productCategoryName';

describe('shouldOfferCreateProductCategory — measured SSOT', () => {
  it('does NOT offer Create when ILIKE hits exist for "medicine"', () => {
    const hits = [
      'MEDICINE A',
      'MEDICINE B',
      'MEDICINE (INJ) ANTIBIOTICS',
    ];
    expect(
      shouldOfferCreateProductCategory({
        search: 'medicine',
        isLoading: false,
        searchHitNames: hits,
      }),
    ).toBe(false);
  });

  it('offers Create only when search returns zero rows', () => {
    expect(
      shouldOfferCreateProductCategory({
        search: 'BrandNewCategoryXyz',
        isLoading: false,
        searchHitNames: [],
      }),
    ).toBe(true);
  });

  it('does not offer Create while loading', () => {
    expect(
      shouldOfferCreateProductCategory({
        search: 'medicine',
        isLoading: true,
        searchHitNames: [],
      }),
    ).toBe(false);
  });

  it('exact CI match is equal; Create still hidden when that name is in hits', () => {
    expect(productCategoryNamesEqual('Medicine A', 'medicine a')).toBe(true);
    expect(
      shouldOfferCreateProductCategory({
        search: 'Medicine A',
        searchHitNames: ['MEDICINE A'],
      }),
    ).toBe(false);
  });
});
