/**
 * Bad input validated by a shared/zod schema must answer 400, never 500.
 * Run from source, shared/ resolves its own zod install, so its ZodError is not an
 * instance of the server's ZodError class. This suite runs on that real two-copy shape.
 */
import { describe, expect, it } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { z, ZodError } from 'zod';
import { POSSaleSchema } from '../../../shared/zod/pos-sale.js';
import { asyncHandler, errorHandler, ValidationError } from './errorHandler.js';
import { validate } from './validate.js';
import { isZodError } from '../utils/isZodError.js';

function sharedSchemaError(): unknown {
  const r = POSSaleSchema.safeParse({ lineItems: 'not-an-array' });
  expect(r.success).toBe(false);
  return (r as { error: unknown }).error;
}

function app() {
  const a = express();
  a.use(express.json());
  a.post('/parse', asyncHandler(async (req, res) => {
    POSSaleSchema.parse(req.body);
    res.json({ success: true });
  }));
  a.post('/validate', validate(POSSaleSchema as unknown as z.ZodSchema), (_req, res) => {
    res.json({ success: true });
  });
  a.post('/server-zod', asyncHandler(async (req, res) => {
    z.object({ name: z.string() }).parse(req.body);
    res.json({ success: true });
  }));
  a.post('/plain', asyncHandler(async () => {
    throw new Error('boom');
  }));
  a.use(errorHandler);
  return a;
}

describe('ZodError from a second zod copy', () => {
  it('the suite really runs on two zod copies (shared error is not an instance of the server class)', () => {
    const err = sharedSchemaError();
    expect(err instanceof ZodError).toBe(false);
    expect((err as Error).name).toBe('ZodError');
  });

  it('isZodError recognises both copies and nothing else', () => {
    expect(isZodError(sharedSchemaError())).toBe(true);
    expect(isZodError(z.string().safeParse(1).error)).toBe(true);
    const lookalike = Object.assign(new Error('x'), { name: 'ZodError' });
    expect(isZodError(lookalike)).toBe(false);
    expect(isZodError(new ValidationError('x'))).toBe(false);
    expect(isZodError(null)).toBe(false);
    expect(isZodError('ZodError')).toBe(false);
  });

  it('global error handler answers 400 with field details for a shared-schema parse', async () => {
    const res = await request(app()).post('/parse').send({ lineItems: 'not-an-array' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Validation failed');
    expect(res.body.error_code).toBe('ERR_VALIDATION_FIELDS');
    expect(Array.isArray(res.body.details)).toBe(true);
    expect(res.body.details.length).toBeGreaterThan(0);
    expect(res.body.details.every((d: { path: unknown; message: unknown }) => typeof d.path === 'string' && typeof d.message === 'string')).toBe(true);
  });

  it('validate() middleware answers 400 for a shared schema', async () => {
    const res = await request(app()).post('/validate').send({ lineItems: 'not-an-array' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
    expect(res.body.details.length).toBeGreaterThan(0);
  });

  it('server-copy ZodError still answers 400 and unrelated errors still answer 500', async () => {
    const zodRes = await request(app()).post('/server-zod').send({ name: 1 });
    expect(zodRes.status).toBe(400);
    expect(zodRes.body.details).toEqual([{ path: 'name', message: expect.any(String) }]);
    const plain = await request(app()).post('/plain').send({});
    expect(plain.status).toBe(500);
  });
});
