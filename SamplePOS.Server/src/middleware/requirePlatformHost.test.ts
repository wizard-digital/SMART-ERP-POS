import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { requirePlatformHost } from './requirePlatformHost.js';
import type { Request, Response, NextFunction } from 'express';

function mockRes() {
  const res: Partial<Response> & { statusCode?: number; body?: unknown } = {};
  res.status = ((code: number) => {
    res.statusCode = code;
    return res as Response;
  }) as Response['status'];
  res.json = ((body: unknown) => {
    res.body = body;
    return res as Response;
  }) as Response['json'];
  return res as Response & { statusCode?: number; body?: unknown };
}

describe('requirePlatformHost', () => {
  const prev = process.env.PLATFORM_ALLOWED_HOSTS;

  afterEach(() => {
    if (prev === undefined) delete process.env.PLATFORM_ALLOWED_HOSTS;
    else process.env.PLATFORM_ALLOWED_HOSTS = prev;
  });

  it('allows apex host', () => {
    delete process.env.PLATFORM_ALLOWED_HOSTS;
    const req = { hostname: 'wizarddigital-inv.com', headers: {}, path: '/auth/login' } as Request;
    const res = mockRes();
    const next = jest.fn() as NextFunction;
    requirePlatformHost(req, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('blocks tenant subdomain with 403 PLATFORM_HOST_FORBIDDEN', () => {
    delete process.env.PLATFORM_ALLOWED_HOSTS;
    const req = {
      hostname: 'jrs.wizarddigital-inv.com',
      headers: { host: 'jrs.wizarddigital-inv.com' },
      path: '/auth/login',
    } as Request;
    const res = mockRes();
    const next = jest.fn() as NextFunction;
    requirePlatformHost(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect((res.body as { code?: string })?.code).toBe('PLATFORM_HOST_FORBIDDEN');
  });

  it('honors PLATFORM_ALLOWED_HOSTS allow-list', () => {
    process.env.PLATFORM_ALLOWED_HOSTS = 'wizarddigital-inv.com';
    const deny = mockRes();
    const nextDeny = jest.fn() as NextFunction;
    requirePlatformHost(
      { hostname: 'www.wizarddigital-inv.com', headers: {}, path: '/' } as Request,
      deny,
      nextDeny,
    );
    expect(nextDeny).not.toHaveBeenCalled();
    expect(deny.statusCode).toBe(403);

    const allow = mockRes();
    const nextAllow = jest.fn() as NextFunction;
    requirePlatformHost(
      { hostname: 'wizarddigital-inv.com', headers: {}, path: '/' } as Request,
      allow,
      nextAllow,
    );
    expect(nextAllow).toHaveBeenCalled();
  });
});
