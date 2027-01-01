/**
 * Customer default selling-price-list edit: never show or save a false Retail
 * while lists are still loading.
 */

export function customerDefaultPriceListListsReady(
  multiPriceEnabled: boolean,
  listsFetched: boolean,
): boolean {
  return !multiPriceEnabled || listsFetched;
}

export function customerDefaultPriceListViewLabel(input: {
  defaultPriceListId?: string | null;
  lists: Array<{ id: string; name: string }>;
  listsFetched: boolean;
}): string {
  if (!input.defaultPriceListId) return 'Retail';
  const match = input.lists.find((list) => list.id === input.defaultPriceListId);
  if (match) return match.name;
  if (!input.listsFetched) return '…';
  return 'Retail';
}

export function customerDefaultPriceListSavePatch(input: {
  multiPriceEnabled: boolean;
  listsReady: boolean;
  editDefaultPriceListId: string;
}): { defaultPriceListId: string | null } | Record<string, never> {
  if (!input.multiPriceEnabled || !input.listsReady) return {};
  return { defaultPriceListId: input.editDefaultPriceListId || null };
}
