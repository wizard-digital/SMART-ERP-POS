/**
 * Fail-closed: /api/platform only on apex (or PLATFORM_ALLOWED_HOSTS).
 * Tenant subdomains must not expose platform login or APIs.
 */
import type { Request, Response, NextFunction } from 'express';
import { isPlatformAdminHostAllowed } from '../../../shared/utils/platformHostSsot.js';
import logger from '../utils/logger.js';

export function requirePlatformHost(req: Request, res: Response, next: NextFunction): void {
  const host = req.hostname || req.headers.host || '';
  const allowList = process.env.PLATFORM_ALLOWED_HOSTS || null;
  if (isPlatformAdminHostAllowed(host, allowList)) {
    next();
    return;
  }

  logger.warn('Platform API blocked on tenant host', {
    host: String(host),
    path: req.path,
  });
  res.status(403).json({
    success: false,
    error: 'Platform administration is only available on the primary platform host.',
    code: 'PLATFORM_HOST_FORBIDDEN',
  });
}
