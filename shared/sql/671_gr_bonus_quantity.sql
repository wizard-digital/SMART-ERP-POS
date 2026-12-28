-- Migration 671: supplier bonus quantity on a goods receipt line.
--
-- bonus_quantity is the free portion of received_quantity. The paid remainder
-- (received_quantity - bonus_quantity) is what stock valuation, GR/IR and the
-- supplier bill use. is_bonus stays true only when the whole line is free.
--
-- Schema version: 671

ALTER TABLE goods_receipt_items
  ADD COLUMN IF NOT EXISTS bonus_quantity NUMERIC(15, 4) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'goods_receipt_items_bonus_quantity_check'
      AND conrelid = 'goods_receipt_items'::regclass
  ) THEN
    ALTER TABLE goods_receipt_items
      ADD CONSTRAINT goods_receipt_items_bonus_quantity_check CHECK (bonus_quantity >= 0);
  END IF;
END $$;

UPDATE goods_receipt_items
   SET bonus_quantity = received_quantity
 WHERE COALESCE(is_bonus, false)
   AND bonus_quantity = 0
   AND received_quantity > 0;

CREATE OR REPLACE FUNCTION fn_validate_gr_totals()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
    v_expected_total NUMERIC;
    v_actual_total NUMERIC;
    v_tolerance NUMERIC := 0.01;
BEGIN
    IF TG_OP = 'INSERT' THEN
        RETURN NEW;
    END IF;

    IF NEW.status != 'COMPLETED' THEN
        RETURN NEW;
    END IF;

    IF NEW.total_value IS NOT DISTINCT FROM OLD.total_value THEN
        RETURN NEW;
    END IF;

    SELECT COALESCE(SUM(
             (CASE WHEN COALESCE(is_bonus, false) THEN 0
                   ELSE GREATEST(COALESCE(received_quantity, 0) - COALESCE(bonus_quantity, 0), 0)
              END) * COALESCE(cost_price, 0)
           ), 0)
    INTO v_expected_total
    FROM goods_receipt_items
    WHERE goods_receipt_id = NEW.id;

    v_actual_total := COALESCE(NEW.total_value, 0);

    IF ABS(v_expected_total - v_actual_total) > v_tolerance THEN
        RAISE EXCEPTION 'GR total validation failed: expected % but got %',
            v_expected_total, v_actual_total;
    END IF;

    RETURN NEW;
END;
$function$;

INSERT INTO schema_version (version)
SELECT 671 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 671);
