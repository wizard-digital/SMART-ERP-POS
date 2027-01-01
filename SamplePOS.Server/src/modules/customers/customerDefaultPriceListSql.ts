/**
 * Customer default price list column — defensive SQL when schema 676 is not applied yet.
 */

export const CUSTOMER_DEFAULT_PRICE_LIST_SELECT =
  'c.default_price_list_id as "defaultPriceListId"';

export const CUSTOMER_DEFAULT_PRICE_LIST_SELECT_FALLBACK =
  'NULL::uuid as "defaultPriceListId"';

export function customerDefaultPriceListSelectExpr(hasColumn: boolean): string {
  return hasColumn
    ? CUSTOMER_DEFAULT_PRICE_LIST_SELECT
    : CUSTOMER_DEFAULT_PRICE_LIST_SELECT_FALLBACK;
}

export function applyCustomerDefaultPriceListSelect(
  selectSql: string,
  hasColumn: boolean,
): string {
  if (hasColumn) return selectSql;
  return selectSql.replace(
    CUSTOMER_DEFAULT_PRICE_LIST_SELECT,
    CUSTOMER_DEFAULT_PRICE_LIST_SELECT_FALLBACK,
  );
}
