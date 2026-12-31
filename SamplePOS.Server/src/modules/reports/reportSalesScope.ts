import type { Request } from 'express';
import { shouldRestrictSalesToOwnUser } from '@shared/authorization/salesPolicy.js';

/** Force sales reports onto the signed-in user when they cannot read org-wide sales. */
export function scopedReportCashierId(req: Request): string | undefined {
  const permissions = req.authContext?.permissions;
  if (permissions && shouldRestrictSalesToOwnUser(permissions) && req.user?.id) {
    return req.user.id;
  }
  const raw = req.query.cashier_id ?? req.query.cashierId ?? req.query.user_id;
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
}
