-- Новые правила приглашений (решение владельца парка, 19.11.2026):
-- другу 2000 ֏ сразу при подключении, пригласившему 1% от суммы заказов друга.
-- Подарок поднимаем, только если его никто не менял в админке.
UPDATE "settings"
SET "value" = '2000'::jsonb, "updatedAt" = NOW()
WHERE "key" = 'bonus.newcomer_gift_amount' AND "updatedByAdminId" IS NULL;

-- Бесплатного периода больше нет, ставка комиссии парка для приглашений не нужна:
-- эти настройки удалены из кода, их строки в базе больше ничего не значат.
DELETE FROM "settings"
WHERE "key" IN (
  'bonus.newcomer_gift_orders',
  'referral.park_commission_bp',
  'referral.free_period_enabled',
  'referral.free_period_days',
  'referral.free_period_counts_orders'
);
