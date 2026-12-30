/**
 * Chooses the batch that receives a manual stock increase on an expiry-tracked product.
 * Stock added by hand must always land on a batch that carries an expiry date.
 */
import type { PoolClient } from 'pg';
import { normalizeLotDate } from '@shared/inventory-lot/lotRules.js';
import { validateReceiptLot } from '@shared/inventory-lot/lotValidation.js';
import { BusinessError, ValidationError } from '../../middleware/errorHandler.js';
import { getBusinessDate } from '../../utils/dateRange.js';

interface BatchRow {
  id: string;
  batch_number: string;
  remaining_quantity: string;
  cost_price: string | null;
  expiry_date: string | null;
}

function expiryRequired(message: string, details: Record<string, unknown> = {}): BusinessError {
  return new BusinessError(message, 'ERR_INVENTORY_EXPIRY_REQUIRED', details);
}

function assertValidExpiry(expiryDate: string, quantity: number): void {
  const today = getBusinessDate();
  const result = validateReceiptLot(
    { trackExpiry: true },
    quantity,
    { receivedDate: today, expiryDate },
    today,
  );
  if (!result.valid) throw new ValidationError(result.error ?? 'Invalid expiry date');
}

function costMatches(batch: BatchRow, unitCost: number | undefined): boolean {
  if (!unitCost || Number(batch.remaining_quantity) <= 0.0001) return true;
  const cost = Number(batch.cost_price ?? 0);
  return cost <= 0.02 || Math.abs(cost - unitCost) <= 0.02;
}

/**
 * Returns the batch id for the increase, or null when the product does not track expiry.
 */
export async function resolveExpiryTrackedIncreaseBatch(
  client: PoolClient,
  input: {
    productId: string;
    batchId?: string | null;
    expiryDate?: string | null;
    quantity: number;
    unitCost?: number;
    userId: string;
    targetStoreLocationId?: string | null;
  },
): Promise<string | null> {
  const product = await client.query<{ track_expiry: boolean; name: string }>(
    `SELECT COALESCE(track_expiry, false) AS track_expiry, name FROM products WHERE id = $1`,
    [input.productId],
  );
  const row = product.rows[0];
  const requested = normalizeLotDate(input.expiryDate);
  if (!row?.track_expiry) {
    if (requested) {
      throw new ValidationError('This product does not track expiry. Enable expiry tracking before entering an expiry date.');
    }
    return null;
  }
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('expiry_increase:' || $1))`, [input.productId]);
  if (requested) assertValidExpiry(requested, input.quantity);

  const { lotService } = await import('../inventory-lot/lotService.js');
  const { postgresLotRepository } = await import('../inventory-lot/postgresLotRepository.js');

  if (input.batchId) {
    const res = await client.query<BatchRow>(
      `SELECT id, batch_number, remaining_quantity, cost_price, expiry_date
       FROM inventory_batches
       WHERE id = $1 AND product_id = $2 AND COALESCE(status::text, 'ACTIVE') = 'ACTIVE'
       FOR UPDATE`,
      [input.batchId, input.productId],
    );
    const batch = res.rows[0];
    if (!batch) throw new ValidationError('Selected batch was not found or is inactive');
    const current = normalizeLotDate(batch.expiry_date);

    if (current) {
      if (requested && requested !== current) {
        throw expiryRequired(
          `Batch ${batch.batch_number} expires on ${current}. Add stock with a different expiry date as a new batch.`,
          { batchNumber: batch.batch_number, expiryDate: current },
        );
      }
      if (current < getBusinessDate()) {
        throw expiryRequired(
          `Batch ${batch.batch_number} expired on ${current}. Add the stock as a new batch with its expiry date.`,
          { batchNumber: batch.batch_number, expiryDate: current },
        );
      }
      return batch.id;
    }

    if (Number(batch.remaining_quantity) > 0.0001) {
      throw expiryRequired(
        `Batch ${batch.batch_number} has stock without an expiry date. Set its expiry in Batch Management, or add this stock as a new batch.`,
        { batchNumber: batch.batch_number },
      );
    }
    if (!requested) {
      throw expiryRequired(`Enter an expiry date for ${row.name}.`, { batchNumber: batch.batch_number });
    }
    await postgresLotRepository.updateMasterAttributes(client, batch.id, { expiryDate: requested });
    return batch.id;
  }

  const batches = (
    await client.query<BatchRow>(
      `SELECT id, batch_number, remaining_quantity, cost_price, expiry_date
       FROM inventory_batches
       WHERE product_id = $1 AND COALESCE(status::text, 'ACTIVE') = 'ACTIVE'
       ORDER BY expiry_date ASC NULLS LAST, created_at ASC
       FOR UPDATE`,
      [input.productId],
    )
  ).rows;

  if (!requested) {
    const stocked = batches.filter((b) => Number(b.remaining_quantity) > 0.0001);
    const only = stocked.length === 1 ? stocked[0] : undefined;
    const onlyExpiry = normalizeLotDate(only?.expiry_date);
    if (only && onlyExpiry && onlyExpiry >= getBusinessDate()) return only.id;
    throw expiryRequired(`Enter an expiry date for the stock being added to ${row.name}.`);
  }

  const match = batches.find(
    (b) => normalizeLotDate(b.expiry_date) === requested && costMatches(b, input.unitCost),
  );
  if (match) return match.id;

  const emptyUndated = batches.find(
    (b) => !b.expiry_date && Number(b.remaining_quantity) <= 0.0001,
  );
  if (emptyUndated) {
    await postgresLotRepository.updateMasterAttributes(client, emptyUndated.id, { expiryDate: requested });
    return emptyUndated.id;
  }

  const base = `ADJ-${requested.replace(/-/g, '')}`;
  const taken = await client.query<{ batch_number: string }>(
    `SELECT batch_number FROM inventory_batches WHERE product_id = $1 AND batch_number LIKE $2`,
    [input.productId, `${base}%`],
  );
  const used = new Set(taken.rows.map((r) => r.batch_number));
  let lotNumber = base;
  for (let n = 2; used.has(lotNumber); n++) lotNumber = `${base}-${n}`;

  const created = await lotService.receiveLot(client, {
    productId: input.productId,
    lotNumber,
    quantity: 0,
    costPrice: input.unitCost && input.unitCost > 0 ? input.unitCost : 0,
    attributes: { receivedDate: getBusinessDate(), expiryDate: requested },
    sourceType: 'ADJUSTMENT',
    targetStoreLocationId: input.targetStoreLocationId ?? undefined,
    userId: input.userId,
  });
  return created.id;
}
