-- Решение владельца (24.11.2026): процент за друзей — деньги, которые можно
-- вывести; на баланс уходят раз в месяц, 1-го числа, без кнопки.
DELETE FROM "settings" WHERE "key" = 'referral.min_portion';

-- Ноябрь считаем уже пройденным: первый перевод — 1 декабря, а не сразу после выкладки.
INSERT INTO "fleet_sync_state" ("key", "lastSuccessAt", "lastAttemptAt", "consecutiveFailures", "updatedAt")
VALUES ('referral-payout:2026-11', NOW(), NOW(), 0, NOW())
ON CONFLICT ("key") DO NOTHING;
