-- Required by the daily_orders REST upsert adapter:
-- on_conflict=merchant_ref,order_date
--
-- Run the preflight query first. It must return zero rows:
-- SELECT merchant_ref, order_date, COUNT(*)
-- FROM public.daily_orders
-- GROUP BY merchant_ref, order_date
-- HAVING COUNT(*) > 1;
--
-- If duplicates are returned, reconcile them before applying the index.
-- This migration is intentionally NOT applied automatically.

CREATE UNIQUE INDEX IF NOT EXISTS daily_orders_merchant_ref_order_date_uidx
  ON public.daily_orders (merchant_ref, order_date);
