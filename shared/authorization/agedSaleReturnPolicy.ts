/**
 * Aged sale return policy — SSOT.
 *
 * Customer returns / exchanges on sales older than one month (30 calendar days)
 * may only be performed by a user whose role has admin.update ticked.
 *
 * Enforced server-side in salesService.refundSale (and thus guided exchange).
 * UI mirrors the rule for clarity; server is authoritative.
 */

/** Calendar days after sale_date before ADMIN-only returns apply. */
export const AGED_SALE_RETURN_DAYS = 30;

export const ERR_REFUND_AGED_ADMIN_ONLY = 'ERR_REFUND_AGED_ADMIN_ONLY';

/** RBAC tick that authorizes administrator-only overrides. */
export const ADMIN_OVERRIDE_PERMISSION = 'admin.update';

export function hasAdminOverride(permissions: Iterable<string> | null | undefined): boolean {
  if (!permissions || typeof permissions === 'string') return false;
  for (const key of permissions) {
    if (key === ADMIN_OVERRIDE_PERMISSION) return true;
  }
  return false;
}

/**
 * Whole calendar days between two YYYY-MM-DD dates (UTC date arithmetic).
 * Negative if asOfDate is before saleDate.
 */
export function calendarDaysBetween(saleDate: string, asOfDate: string): number {
  const a = String(saleDate).slice(0, 10);
  const b = String(asOfDate).slice(0, 10);
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const t0 = Date.UTC(ay, am - 1, ad);
  const t1 = Date.UTC(by, bm - 1, bd);
  return Math.floor((t1 - t0) / 86_400_000);
}

export function isAgedSaleReturn(
  saleDate: string,
  asOfDate: string,
  limitDays: number = AGED_SALE_RETURN_DAYS,
): boolean {
  return calendarDaysBetween(saleDate, asOfDate) > limitDays;
}

/**
 * Whether the actor may process a return/exchange for this sale date.
 * Non-admin blocked when sale is older than AGED_SALE_RETURN_DAYS.
 */
export function canProcessAgedSaleReturn(params: {
  saleDate: string;
  asOfDate: string;
  actorPermissions: Iterable<string> | null | undefined;
  limitDays?: number;
}): { allowed: boolean; ageDays: number; requiresAdmin: boolean } {
  const ageDays = calendarDaysBetween(params.saleDate, params.asOfDate);
  const limit = params.limitDays ?? AGED_SALE_RETURN_DAYS;
  const requiresAdmin = ageDays > limit;
  if (!requiresAdmin) {
    return { allowed: true, ageDays, requiresAdmin: false };
  }
  return {
    allowed: hasAdminOverride(params.actorPermissions),
    ageDays,
    requiresAdmin: true,
  };
}

export function agedSaleReturnDeniedMessage(ageDays: number, limitDays = AGED_SALE_RETURN_DAYS): string {
  return (
    `This sale is ${ageDays} days old. Customer returns more than ${limitDays} days after the sale ` +
    `require the ${ADMIN_OVERRIDE_PERMISSION} permission.`
  );
}
