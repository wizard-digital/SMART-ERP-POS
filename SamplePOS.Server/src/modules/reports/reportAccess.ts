import type { NextFunction, Request, Response } from 'express';
import { requireAnyPermission, requirePermission } from '../../rbac/middleware.js';
import {
  isReportExportFormat,
  REPORT_VIEW_PERMISSIONS,
  reportPathPermissions,
  reportTypePermission,
  canViewReportPath,
  canViewReportType,
} from '@shared/authorization/reportPermissions.js';

const requireExport = requirePermission('reports.export');

function withExportCheck(
  guard: (req: Request, res: Response, next: NextFunction) => Promise<void>,
  formatOf: (req: Request) => unknown,
  alwaysExport = false,
) {
  return (req: Request, res: Response, next: NextFunction) =>
    guard(req, res, (err?: unknown) => {
      if (err) return next(err);
      if (alwaysExport || isReportExportFormat(formatOf(req))) {
        void requireExport(req, res, next);
        return;
      }
      next();
    });
}

export const requireAnyReportView = requireAnyPermission([...REPORT_VIEW_PERMISSIONS]);

export function requireReportPath(path: string) {
  const alwaysExport = path.endsWith('/pdf') || path.endsWith('/csv');
  const permissionGuard = requireAnyPermission(reportPathPermissions(path));
  const scopedGuard = (req: Request, res: Response, next: NextFunction) =>
    permissionGuard(req, res, (err?: unknown) => {
      if (err) return next(err);
      const permissions = req.authContext?.permissions ?? new Set<string>();
      if (!canViewReportPath(permissions, path)) {
        res.status(403).json({ success: false, error: 'You do not have permission to view this report.' });
        return;
      }
      next();
    });
  return withExportCheck(scopedGuard, (req) => req.query.format, alwaysExport);
}

export async function requireGeneratedReport(req: Request, res: Response, next: NextFunction): Promise<void> {
  const reportType = req.body?.reportType;
  const key = typeof reportType === 'string' ? reportTypePermission(reportType) : null;
  if (!key) {
    // Let the controller report a missing or unknown type, but only to report users.
    await requireAnyReportView(req, res, next);
    return;
  }
  await withExportCheck(requirePermission(key), (r) => r.body?.format)(req, res, (err?: unknown) => {
    if (err) return next(err);
    const permissions = req.authContext?.permissions ?? new Set<string>();
    if (typeof reportType === 'string' && !canViewReportType(permissions, reportType)) {
      res.status(403).json({ success: false, error: 'You do not have permission to view this report.' });
      return;
    }
    next();
  });
}
