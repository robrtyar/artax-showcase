-- Решение владельца парка (23.11.2026): пригласившему 1% от суммы всех заказов
-- друга в течение года после подключения, без ограничения по числу заказов.
-- Срок теперь в настройке referral.percent_days (по умолчанию 365) — старые
-- «100 заказов» и «90 дней» больше ничего не значат.
DELETE FROM "settings" WHERE "key" IN ('referral.friend_orders_target', 'referral.expire_days');

-- Связки, которые успели истечь по старому правилу (90 дней или 100 заказов),
-- возвращаем в работу: пересчёт сам определит, идёт ли ещё их год.
UPDATE "referrals" SET "status" = 'ON_LINE' WHERE "status" IN ('EXPIRED', 'CONDITION_MET', 'REWARDED')
  AND "startedAt" > NOW() - INTERVAL '365 days';
