import type { Request, Response, NextFunction } from 'express';
import type { Pool } from 'pg';
import { AuthorizationService } from '../authorization/authorizationService.js';
import { RbacService, RbacError } from './service.js';
import { isValidPermissionKey } from './permissions.js';
import type { AuthorizationContext } from './types.js';
import logger from '../utils/logger.js';
import { attachCostRedaction } from '../authorization/costRedaction.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express Request augmentation requires namespace
  namespace Express {
    interface Request {
      authContext?: AuthorizationContext;
      rbacService?: RbacService;
      authorizationService?: AuthorizationService;
    }
  }
}

// Fallback pool for single-tenant mode (set during initialization)
let fallbackPool: Pool | null = null;

// Per-tenant RbacService cache (keyed by pool reference)
const serviceCache = new WeakMap<Pool, RbacService>();

/**
 * Initialize RBAC with a fallback pool for single-tenant / default mode.
 * In multi-tenant mode, req.tenantPool takes precedence.
 */
export function initializeRbacMiddleware(pool: Pool): void {
  fallbackPool = pool;
}

/**
 * Get or create an RbacService for the given pool.
 * Uses WeakMap so services are garbage-collected when pools are evicted.
 */
function getOrCreateService(pool: Pool): RbacService {
  let service = serviceCache.get(pool);
  if (!service) {
    service = new RbacService(pool);
    serviceCache.set(pool, service);
  }
  return service;
}

/**
 * Resolve the correct RbacService for the current request.
 * Prefers req.tenantPool (multi-tenant), falls back to global pool (single-tenant).
 */
function resolveRbacService(req: Request): RbacService | null {
  const pool = req.tenantPool || fallbackPool;
  if (!pool) return null;
  return getOrCreateService(pool);
}

export function getRbacService(req?: Request): RbacService {
  if (req) {
    const service = resolveRbacService(req);
    if (service) return service;
  }
  if (fallbackPool) return getOrCreateService(fallbackPool);
  throw new Error('RBAC middleware not initialized. Call initializeRbacMiddleware first.');
}

export function getAuthorizationService(req: Request): AuthorizationService {
  if (req.authorizationService) return req.authorizationService;
  const rbac = getRbacService(req);
  return new AuthorizationService(rbac);
}

export function attachRbacService(req: Request, res: Response, next: NextFunction): void {
  const service = resolveRbacService(req);
  if (!service) {
    res.status(500).json({
      success: false,
      error: 'Authorization service not available',
    });
    return;
  }
  req.rbacService = service;
  next();
}

export async function loadAuthorizationContext(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user?.id) {
    next();
    return;
  }

  const service = resolveRbacService(req);
  if (!service) {
    logger.error('RBAC service not available, authorization context left empty');
    req.authContext = { userId: req.user.id, permissions: new Set(), scopedPermissions: new Map() };
    attachCostRedaction(req, res);
    next();
    return;
  }

  try {
    req.authContext = await service.buildAuthorizationContext(req.user.id);
    req.authorizationService = new AuthorizationService(service);
    attachCostRedaction(req, res);
    next();
  } catch (error) {
    logger.error('Failed to load authorization context', {
      error: (error as Error).message,
    });
    res.status(500).json({
      success: false,
      error: 'Authorization check failed',
    });
  }
}

interface RequirePermissionOptions {
  scopeType?: 'global' | 'organization' | 'branch' | 'warehouse';
  scopeIdParam?: string;
  scopeIdBody?: string;
  scopeIdQuery?: string;
}

/** Reuse the context loaded for this request; fall back to a direct lookup. */
async function requestHasPermission(
  req: Request,
  service: RbacService,
  permissionKey: string,
  scopeType: string | null,
  scopeId: string | null
): Promise<boolean> {
  const userId = req.user!.id;
  if (!scopeType && req.authContext?.userId === userId) {
    return isValidPermissionKey(permissionKey) && req.authContext.permissions.has(permissionKey);
  }
  return service.checkPermission(userId, permissionKey, scopeType, scopeId);
}

export function requirePermission(permissionKey: string, options?: RequirePermissionOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user?.id) {
      res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
      return;
    }

    const service = resolveRbacService(req);
    if (!service) {
      res.status(500).json({
        success: false,
        error: 'Authorization service not available',
      });
      return;
    }

    const scopeType: string | null = options?.scopeType || null;
    let scopeId: string | null = null;

    if (options?.scopeIdParam && req.params[options.scopeIdParam]) {
      scopeId = req.params[options.scopeIdParam];
    } else if (options?.scopeIdBody && req.body[options.scopeIdBody]) {
      scopeId = req.body[options.scopeIdBody];
    } else if (options?.scopeIdQuery && req.query[options.scopeIdQuery]) {
      scopeId = req.query[options.scopeIdQuery] as string;
    }

    try {
      const hasPermission = await requestHasPermission(req, service, permissionKey, scopeType, scopeId);

      if (hasPermission) {
        next();
        return;
      }

      // Truly denied
      const ipAddress = req.ip || req.socket.remoteAddress || null;
      const userAgent = req.headers['user-agent'] || null;

      await service
        .logPermissionDenied(
          req.user.id,
          permissionKey,
          ipAddress ?? undefined,
          userAgent ?? undefined
        )
        .catch(() => { }); // Don't fail the request if audit logging fails

      logger.debug(
        `RBAC DENIED: user=${req.user.id} permission=${permissionKey} role=${req.user.role}`
      );
      res.status(403).json({
        success: false,
        error: 'Insufficient permissions',
        code: 'PERMISSION_DENIED',
      });
    } catch (error) {
      const errMsg = (error as Error).message || '';
      logger.error('RBAC permission check failed', { error: errMsg, permissionKey });
      res.status(500).json({
        success: false,
        error: 'Authorization check failed',
      });
    }
  };
}

export function requireAnyPermission(permissionKeys: string[], options?: RequirePermissionOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user?.id) {
      res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
      return;
    }

    const service = resolveRbacService(req);
    if (!service) {
      res.status(500).json({
        success: false,
        error: 'Authorization service not available',
      });
      return;
    }

    const scopeType: string | null = options?.scopeType || null;
    let scopeId: string | null = null;

    if (options?.scopeIdParam && req.params[options.scopeIdParam]) {
      scopeId = req.params[options.scopeIdParam];
    } else if (options?.scopeIdBody && req.body[options.scopeIdBody]) {
      scopeId = req.body[options.scopeIdBody];
    } else if (options?.scopeIdQuery && req.query[options.scopeIdQuery]) {
      scopeId = req.query[options.scopeIdQuery] as string;
    }

    try {
      for (const permissionKey of permissionKeys) {
        const hasPermission = await requestHasPermission(req, service, permissionKey, scopeType, scopeId);

        if (hasPermission) {
          next();
          return;
        }
      }

      const ipAddress = req.ip || req.socket.remoteAddress || null;
      const userAgent = req.headers['user-agent'] || null;

      await service
        .logPermissionDenied(
          req.user.id,
          permissionKeys.join(','),
          ipAddress ?? undefined,
          userAgent ?? undefined
        )
        .catch(() => { });

      res.status(403).json({
        success: false,
        error: 'Insufficient permissions',
        code: 'PERMISSION_DENIED',
      });
    } catch (error) {
      const errMsg = (error as Error).message || '';
      logger.error('RBAC permission check failed', { error: errMsg, permissionKeys });
      res.status(500).json({
        success: false,
        error: 'Authorization check failed',
      });
    }
  };
}

export function requireAllPermissions(
  permissionKeys: string[],
  options?: RequirePermissionOptions
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user?.id) {
      res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
      return;
    }

    const service = resolveRbacService(req);
    if (!service) {
      res.status(500).json({
        success: false,
        error: 'Authorization service not available',
      });
      return;
    }

    const scopeType: string | null = options?.scopeType || null;
    let scopeId: string | null = null;

    if (options?.scopeIdParam && req.params[options.scopeIdParam]) {
      scopeId = req.params[options.scopeIdParam];
    } else if (options?.scopeIdBody && req.body[options.scopeIdBody]) {
      scopeId = req.body[options.scopeIdBody];
    } else if (options?.scopeIdQuery && req.query[options.scopeIdQuery]) {
      scopeId = req.query[options.scopeIdQuery] as string;
    }

    try {
      for (const permissionKey of permissionKeys) {
        const hasPermission = await requestHasPermission(req, service, permissionKey, scopeType, scopeId);

        if (!hasPermission) {
          const ipAddress = req.ip || req.socket.remoteAddress || null;
          const userAgent = req.headers['user-agent'] || null;

          await service
            .logPermissionDenied(
              req.user.id,
              permissionKey,
              ipAddress ?? undefined,
              userAgent ?? undefined
            )
            .catch(() => { });

          res.status(403).json({
            success: false,
            error: 'Insufficient permissions',
            code: 'PERMISSION_DENIED',
          });
          return;
        }
      }

      next();
    } catch (error) {
      const errMsg = (error as Error).message || '';
      logger.error('RBAC permission check failed', { error: errMsg, permissionKeys });
      res.status(500).json({
        success: false,
        error: 'Authorization check failed',
      });
    }
  };
}
