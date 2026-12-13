-- Migration 664: at most one DRAFT goods receipt per purchase order.
-- Completed receipts (partials / remainder) may still create a new GR after the previous
-- draft is finalized. Concurrent From-PO / DocInt / send-PO clicks must not spawn duplicates.
--
-- Existing duplicate DRAFTs: keep the newest, cancel the rest (no stock/GL — DRAFT never posted).

WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY purchase_order_id
           ORDER BY created_at DESC, id DESC
         ) AS rn
    FROM goods_receipts
   WHERE status = 'DRAFT'
     AND purchase_order_id IS NOT NULL
)
UPDATE goods_receipts g
   SET status = 'CANCELLED',
       notes = trim(both FROM COALESCE(g.notes, '') || E'\nCancelled as duplicate DRAFT GR (schema 664).'),
       updated_at = NOW()
  FROM ranked r
 WHERE g.id = r.id
   AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_goods_receipts_one_draft_per_po
  ON goods_receipts (purchase_order_id)
  WHERE status = 'DRAFT' AND purchase_order_id IS NOT NULL;

INSERT INTO schema_version (version) VALUES (664);
