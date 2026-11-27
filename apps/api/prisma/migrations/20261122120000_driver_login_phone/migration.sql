-- Номер для входа: Telegram водителя может быть на другом номере, чем профиль во Fleet.
ALTER TABLE "drivers" ADD COLUMN "loginPhone" TEXT;
ALTER TABLE "drivers" ADD COLUMN "loginPhoneHash" TEXT;
CREATE INDEX "drivers_loginPhoneHash_idx" ON "drivers"("loginPhoneHash");
