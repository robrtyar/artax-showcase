-- AlterEnum
ALTER TYPE "PayoutMethod" ADD VALUE 'CASH';

-- DropForeignKey
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_payoutAccountId_fkey";

-- AlterTable
ALTER TABLE "payouts" ALTER COLUMN "payoutAccountId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_payoutAccountId_fkey" FOREIGN KEY ("payoutAccountId") REFERENCES "payout_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

