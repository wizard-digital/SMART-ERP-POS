/**
 * Sales Department assignment guard — kept free of audit/report imports so the
 * product, category, register and station services can depend on it cheaply.
 */

import type { PoolClient } from 'pg';
import { ValidationError } from '../../middleware/errorHandler.js';
import { salesDepartmentRepository } from './salesDepartmentRepository.js';

/**
 * Call inside the same transaction as any write of a default/fallback department id.
 * The share lock makes a concurrent archive/deactivate wait and then see the new reference.
 */
export async function assertSalesDepartmentAssignable(
  client: PoolClient,
  id: string | null | undefined,
  opts: { label?: string; currentId?: string | null } = {}
): Promise<void> {
  if (!id) return;
  // Re-saving the value a row already holds is not a new assignment (legacy rows stay editable).
  if (opts.currentId && opts.currentId === id) return;
  if (!(await salesDepartmentRepository.lockAssignable(client, id))) {
    throw new ValidationError(
      `${opts.label ?? 'Default Sales Department'} must be an active Sales Department`
    );
  }
}
