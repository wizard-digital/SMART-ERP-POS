import type { Request, Response } from 'express';
import { canViewProductCost, redactCostFields } from '@shared/authorization/costVisibility.js';

/** Strip cost/profit/margin from JSON when the signed-in user lacks inventory.cost_view. */
export function attachCostRedaction(req: Request, res: Response): void {
  const flagged = res as Response & { __costRedactionAttached?: boolean };
  if (flagged.__costRedactionAttached) return;
  flagged.__costRedactionAttached = true;

  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const permissions = req.authContext?.permissions;
    if (permissions && !canViewProductCost(permissions)) {
      return originalJson(redactCostFields(body));
    }
    return originalJson(body);
  }) as Response['json'];
}
