import { ZodError } from 'zod';

/**
 * True for a ZodError thrown by any loaded copy of zod. Run from source, shared/ resolves
 * its own zod install, so `instanceof ZodError` alone misses errors from shared schemas.
 */
export function isZodError(err: unknown): err is ZodError {
  if (err instanceof ZodError) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; issues?: unknown };
  return e.name === 'ZodError' && Array.isArray(e.issues);
}
