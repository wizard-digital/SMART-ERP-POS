-- Migration 654: Store transfer Movement History SSOT backfill.
-- Forward path (storeTransferService.recordTransferLegMovement) writes TRANSFER_OUT/IN
-- on dispatch/receive. Historical transfers only moved inventory_balances — backfill
-- audit rows so Movement History matches Internal Supply.
-- Also removes auto-quarantine DAMAGE scars from the retired under-receive bug
-- (notes: "Transfer receive shortage → DAMAGE (quarantine)").
-- Idempotent.

-- 1) Drop bogus receive-shortage quarantine DAMAGE rows (balances already healed separately).
DELETE FROM stock_movements
WHERE movement_type = 'DAMAGE'
  AND COALESCE(economic_event, '') = 'QUARANTINE_TRANSFER'
  AND COALESCE(reference_type, '') = 'STORE_TRANSFER'
  AND notes ILIKE 'Transfer receive shortage%';

-- 2) Keep movement sequence ahead of MAX before bulk insert.
DO $$
DECLARE
  m integer;
BEGIN
  SELECT COALESCE(MAX(CAST(substring(movement_number FROM '[0-9]+$') AS INTEGER)), 0)
    INTO m
  FROM stock_movements
  WHERE movement_number ~ '^MOV-[0-9]{4}-[0-9]+$';
  IF m > 0 THEN
    PERFORM setval('doc_movement_number_seq', m, true);
  END IF;
END $$;

-- 3) TRANSFER_OUT for dispatched qty (one per transfer line / product / batch).
INSERT INTO stock_movements (
  movement_number,
  product_id,
  batch_id,
  movement_type,
  quantity,
  unit_cost,
  reference_type,
  reference_id,
  notes,
  created_by_id,
  created_at,
  economic_event,
  posts_gl
)
SELECT
  'MOV-' || to_char(COALESCE(tr.dispatched_at, tr.created_at, now()), 'YYYY')
    || '-' || lpad(nextval('doc_movement_number_seq')::text, 4, '0'),
  stl.product_id,
  pl.inventory_batch_id,
  'TRANSFER_OUT',
  stl.quantity_dispatched,
  pl.cost_price,
  'STORE_TRANSFER',
  tr.id,
  'Store transfer ' || tr.transfer_number || ' dispatch [backfill]',
  COALESCE(tr.dispatched_by_id, tr.created_by_id),
  COALESCE(tr.dispatched_at, tr.created_at, now()),
  'STORE_TRANSFER',
  false
FROM store_transfers tr
JOIN store_transfer_lines stl ON stl.store_transfer_id = tr.id
JOIN product_lots pl ON pl.id = stl.product_lot_id
WHERE COALESCE(stl.quantity_dispatched, 0) > 0
  AND NOT EXISTS (
    SELECT 1
    FROM stock_movements sm
    WHERE sm.reference_type = 'STORE_TRANSFER'
      AND sm.reference_id = tr.id
      AND sm.product_id = stl.product_id
      AND sm.movement_type = 'TRANSFER_OUT'
      AND sm.batch_id IS NOT DISTINCT FROM pl.inventory_batch_id
  );

-- 4) TRANSFER_IN for received qty.
INSERT INTO stock_movements (
  movement_number,
  product_id,
  batch_id,
  movement_type,
  quantity,
  unit_cost,
  reference_type,
  reference_id,
  notes,
  created_by_id,
  created_at,
  economic_event,
  posts_gl
)
SELECT
  'MOV-' || to_char(COALESCE(tr.received_at, tr.dispatched_at, tr.created_at, now()), 'YYYY')
    || '-' || lpad(nextval('doc_movement_number_seq')::text, 4, '0'),
  stl.product_id,
  pl.inventory_batch_id,
  'TRANSFER_IN',
  stl.quantity_received,
  pl.cost_price,
  'STORE_TRANSFER',
  tr.id,
  'Store transfer ' || tr.transfer_number || ' receive [backfill]',
  COALESCE(tr.received_by_id, tr.dispatched_by_id, tr.created_by_id),
  COALESCE(tr.received_at, tr.dispatched_at, tr.created_at, now()),
  'STORE_TRANSFER',
  false
FROM store_transfers tr
JOIN store_transfer_lines stl ON stl.store_transfer_id = tr.id
JOIN product_lots pl ON pl.id = stl.product_lot_id
WHERE COALESCE(stl.quantity_received, 0) > 0
  AND NOT EXISTS (
    SELECT 1
    FROM stock_movements sm
    WHERE sm.reference_type = 'STORE_TRANSFER'
      AND sm.reference_id = tr.id
      AND sm.product_id = stl.product_id
      AND sm.movement_type = 'TRANSFER_IN'
      AND sm.batch_id IS NOT DISTINCT FROM pl.inventory_batch_id
  );

INSERT INTO schema_version (version) VALUES (654) ON CONFLICT DO NOTHING;
