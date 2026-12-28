/**
 * SQL form of shared/domain/grReceiptBonusSsot.ts for goods_receipt_items.
 * Keep in step with fn_validate_gr_totals in shared/sql/671_gr_bonus_quantity.sql.
 */
export function grBillableQuantitySql(alias?: string): string {
  const p = alias ? `${alias}.` : '';
  return `(CASE WHEN COALESCE(${p}is_bonus, false) THEN 0 ELSE GREATEST(COALESCE(${p}received_quantity, 0) - COALESCE(${p}bonus_quantity, 0), 0) END)`;
}

export function grBillableValueSql(alias?: string): string {
  const p = alias ? `${alias}.` : '';
  return `(CASE WHEN ${p}received_quantity IS NULL THEN NULL ELSE ${grBillableQuantitySql(alias)} * COALESCE(${p}cost_price, 0) END)`;
}

export function grBonusQuantitySql(alias?: string): string {
  const p = alias ? `${alias}.` : '';
  return `(CASE WHEN COALESCE(${p}is_bonus, false) THEN COALESCE(${p}received_quantity, 0) ELSE LEAST(GREATEST(COALESCE(${p}bonus_quantity, 0), 0), COALESCE(${p}received_quantity, 0)) END)`;
}
