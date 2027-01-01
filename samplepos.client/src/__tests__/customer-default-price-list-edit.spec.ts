import { describe, expect, it } from 'vitest';
import {
  customerDefaultPriceListListsReady,
  customerDefaultPriceListSavePatch,
  customerDefaultPriceListViewLabel,
} from '../utils/customerDefaultPriceListEdit';

describe('customer default price list edit integrity', () => {
  it('does not treat lists as ready until the fetch completes', () => {
    expect(customerDefaultPriceListListsReady(true, false)).toBe(false);
    expect(customerDefaultPriceListListsReady(true, true)).toBe(true);
    expect(customerDefaultPriceListListsReady(false, false)).toBe(true);
  });

  it('does not save a default list while lists are still loading', () => {
    expect(
      customerDefaultPriceListSavePatch({
        multiPriceEnabled: true,
        listsReady: false,
        editDefaultPriceListId: '',
      }),
    ).toEqual({});

    expect(
      customerDefaultPriceListSavePatch({
        multiPriceEnabled: true,
        listsReady: true,
        editDefaultPriceListId: 'wholesale',
      }),
    ).toEqual({ defaultPriceListId: 'wholesale' });
  });

  it('does not label a stored default as Retail before lists load', () => {
    expect(
      customerDefaultPriceListViewLabel({
        defaultPriceListId: 'wholesale',
        lists: [],
        listsFetched: false,
      }),
    ).toBe('…');

    expect(
      customerDefaultPriceListViewLabel({
        defaultPriceListId: 'wholesale',
        lists: [{ id: 'wholesale', name: 'Wholesale' }],
        listsFetched: true,
      }),
    ).toBe('Wholesale');
  });
});
