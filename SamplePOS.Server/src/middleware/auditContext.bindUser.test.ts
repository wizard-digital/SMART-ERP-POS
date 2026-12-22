import { describe, it, expect, jest } from '@jest/globals';
import type { Request, Response, NextFunction } from 'express';
import { auditContextMiddleware, bindAuditUser } from './auditContext.js';
import { generateToken, optionalAuth } from './auth.js';

const SYSTEM_USER = '00000000-0000-0000-0000-000000000000';

function newReq(headers: Record<string, string> = {}): Request {
  return { headers, socket: {}, cookies: {} } as unknown as Request;
}

const res = { setHeader: jest.fn() } as unknown as Response;

describe('audit context user binding (app-wide middleware runs before route auth)', () => {
  it('starts as the system user, then carries the authenticated user once auth runs', () => {
    const user = {
      id: '7aa55a55-db98-4a9d-a743-d877c7d8dd21',
      email: 'admin@samplepos.com',
      fullName: 'System Administrator',
      role: 'ADMIN' as const,
    };
    const req = newReq({ authorization: `Bearer ${generateToken(user)}` });
    const next = jest.fn() as NextFunction;

    auditContextMiddleware(req, res, next);
    expect(req.auditContext?.userId).toBe(SYSTEM_USER);
    const requestId = req.auditContext?.requestId;

    optionalAuth(req, res, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(req.auditContext).toMatchObject({
      userId: user.id,
      userName: user.fullName,
      userRole: user.role,
      requestId,
    });
  });

  it('keeps the system user when no token is sent', () => {
    const req = newReq();
    const next = jest.fn() as NextFunction;
    auditContextMiddleware(req, res, next);
    optionalAuth(req, res, next);
    expect(req.auditContext?.userId).toBe(SYSTEM_USER);
  });

  it('is a no-op without an audit context', () => {
    const req = newReq();
    (req as unknown as { user: unknown }).user = { id: 'u1', email: 'a@b.c', fullName: '', role: 'ADMIN' };
    bindAuditUser(req);
    expect(req.auditContext).toBeUndefined();
  });

  it('falls back to email when the user has no full name', () => {
    const req = newReq();
    auditContextMiddleware(req, res, jest.fn() as NextFunction);
    (req as unknown as { user: unknown }).user = { id: 'u2', email: 'cashier@x.com', fullName: '', role: 'CASHIER' };
    bindAuditUser(req);
    expect(req.auditContext).toMatchObject({ userId: 'u2', userName: 'cashier@x.com', userRole: 'CASHIER' });
  });
});
