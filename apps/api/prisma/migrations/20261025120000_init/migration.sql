-- CreateEnum
CREATE TYPE "Role" AS ENUM ('DRIVER', 'CAR_OWNER', 'OPERATOR', 'PARK_OWNER');

-- CreateEnum
CREATE TYPE "Locale" AS ENUM ('hy', 'ru', 'en');

-- CreateEnum
CREATE TYPE "DriverStatus" AS ENUM ('PENDING_REVIEW', 'NEEDS_FIX', 'PENDING_LINK', 'ACTIVE', 'BLOCKED', 'FIRED');

-- CreateEnum
CREATE TYPE "PayoutProviderKind" AS ENUM ('IDRAM');

-- CreateEnum
CREATE TYPE "ApplicationKind" AS ENUM ('REGISTRATION', 'TELEGRAM_LINK');

-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('PENDING', 'NEEDS_FIX', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MediaPurpose" AS ENUM ('DRIVER_LICENSE', 'CAR_REGISTRATION', 'CAR_HANDOVER', 'RENT_CONTRACT', 'OTHER');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'PAID', 'REJECTED');

-- CreateEnum
CREATE TYPE "PayoutSource" AS ENUM ('FLEET_BALANCE', 'PARK_FUNDS');

-- CreateEnum
CREATE TYPE "PayoutMethod" AS ENUM ('MANUAL_IDRAM', 'IDRAM_API');

-- CreateEnum
CREATE TYPE "WalletKind" AS ENUM ('MONEY', 'BONUS');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('PAYOUT', 'PAYOUT_REVERSAL', 'BONUS_GRANT', 'BONUS_TRANSFER_TO_FLEET', 'BONUS_CANCEL', 'RENT_PAYMENT', 'RENT_CHARGE', 'OWNER_PAYOUT', 'PARK_FUNDS_ADVANCE', 'PARK_FUNDS_SETTLEMENT', 'CORRECTION');

-- CreateEnum
CREATE TYPE "BonusStatus" AS ENUM ('WAITING_CONDITION', 'ON_REVIEW', 'GRANTED', 'TRANSFERRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BonusType" AS ENUM ('NEWCOMER_GIFT', 'REFERRAL', 'RATING', 'MANUAL');

-- CreateEnum
CREATE TYPE "BonusUsage" AS ENUM ('COMMISSION_ONLY', 'WITHDRAWABLE');

-- CreateEnum
CREATE TYPE "ReferralStatus" AS ENUM ('REGISTERING', 'ON_LINE', 'CONDITION_MET', 'REWARDED', 'EXPIRED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "RatingPeriodType" AS ENUM ('WEEK', 'MONTH');

-- CreateEnum
CREATE TYPE "RatingNomination" AS ENUM ('MOST_ORDERS', 'BEST_RATING', 'NEWCOMER', 'GROWTH', 'RECRUITER_OF_MONTH');

-- CreateEnum
CREATE TYPE "League" AS ENUM ('FULL_DAY', 'PART_TIME');

-- CreateEnum
CREATE TYPE "RaceInviteStatus" AS ENUM ('QUEUED', 'INVITED', 'ACCEPTED', 'DECLINED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "RentPeriod" AS ENUM ('DAY', 'WEEK');

-- CreateEnum
CREATE TYPE "RentContractStatus" AS ENUM ('DRAFT', 'ACTIVE', 'FINISHED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RentInvoiceStatus" AS ENUM ('OPEN', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'WRITTEN_OFF');

-- CreateEnum
CREATE TYPE "OwnerPayoutStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "HandoverKind" AS ENUM ('PICKUP', 'RETURN');

-- CreateEnum
CREATE TYPE "AdminRole" AS ENUM ('OPERATOR', 'PARK_OWNER');

-- CreateEnum
CREATE TYPE "AuditActorType" AS ENUM ('DRIVER', 'CAR_OWNER', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "NotificationTopic" AS ENUM ('MONEY', 'RENT', 'BONUS', 'REFERRAL', 'RATING', 'RACE', 'SYSTEM', 'BROADCAST');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "telegramId" BIGINT NOT NULL,
    "telegramUsername" TEXT,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT,
    "phone" TEXT,
    "phoneHash" TEXT,
    "locale" "Locale" NOT NULL DEFAULT 'hy',
    "isBlocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "userId" TEXT NOT NULL,
    "role" "Role" NOT NULL,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("userId","role")
);

-- CreateTable
CREATE TABLE "drivers" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "fleetDriverId" TEXT,
    "status" "DriverStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "middleName" TEXT,
    "phone" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "licenseEncrypted" TEXT,
    "licenseHash" TEXT,
    "hiredAt" TIMESTAMP(3),
    "firedAt" TIMESTAMP(3),
    "referralCode" TEXT NOT NULL,
    "referredById" TEXT,
    "lastBalance" INTEGER NOT NULL DEFAULT 0,
    "lastBalanceAt" TIMESTAMP(3),
    "carId" TEXT,
    "workRuleId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "drivers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "car_owners" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "fullName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "car_owners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cars" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "plate" TEXT NOT NULL,
    "fleetCarId" TEXT,
    "ownerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cars_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_accounts" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "provider" "PayoutProviderKind" NOT NULL DEFAULT 'IDRAM',
    "accountEncrypted" TEXT NOT NULL,
    "accountHash" TEXT NOT NULL,
    "accountMasked" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdByAdminId" TEXT,

    CONSTRAINT "payout_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applications" (
    "id" TEXT NOT NULL,
    "kind" "ApplicationKind" NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'PENDING',
    "userId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "claimedPhone" TEXT,
    "claimedPlate" TEXT,
    "matchedDriverId" TEXT,
    "reviewedByAdminId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reason" TEXT,
    "callConfirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_files" (
    "id" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "purpose" "MediaPurpose" NOT NULL DEFAULT 'OTHER',
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handoverId" TEXT,

    CONSTRAINT "media_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "fleetOrderId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "carId" TEXT,
    "completedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "price" INTEGER NOT NULL DEFAULT 0,
    "parkCommission" INTEGER NOT NULL DEFAULT 0,
    "isFixedCommission" BOOLEAN NOT NULL DEFAULT false,
    "tariff" TEXT,
    "rating" DOUBLE PRECISION,
    "hasComplaint" BOOLEAN NOT NULL DEFAULT false,
    "isCancelled" BOOLEAN NOT NULL DEFAULT false,
    "raw" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "driver_days" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "onlineMinutes" INTEGER NOT NULL DEFAULT 0,
    "ordersCount" INTEGER NOT NULL DEFAULT 0,
    "earnings" INTEGER NOT NULL DEFAULT 0,
    "avgRating" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "driver_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fleet_transactions" (
    "id" TEXT NOT NULL,
    "fleetTxId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "category" TEXT,
    "happenedAt" TIMESTAMP(3) NOT NULL,
    "raw" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fleet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_rules" (
    "id" TEXT NOT NULL,
    "fleetWorkRuleId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "commissionBp" INTEGER,
    "updatedByAdminId" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "work_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fleet_sync_state" (
    "key" TEXT NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "alertSentAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fleet_sync_state_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "payouts" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'NEW',
    "source" "PayoutSource" NOT NULL DEFAULT 'FLEET_BALANCE',
    "method" "PayoutMethod" NOT NULL DEFAULT 'MANUAL_IDRAM',
    "payoutAccountId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "availabilitySnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "takenAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "operatorId" TEXT,
    "fleetTxId" TEXT,
    "externalTxId" TEXT,
    "parkFundsSettledAt" TIMESTAMP(3),

    CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" TEXT NOT NULL,
    "wallet" "WalletKind" NOT NULL,
    "type" "LedgerEntryType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "driverId" TEXT,
    "ownerId" TEXT,
    "payoutId" TEXT,
    "bonusId" TEXT,
    "rentPaymentId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "comment" TEXT,
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bonuses" (
    "id" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "type" "BonusType" NOT NULL,
    "status" "BonusStatus" NOT NULL DEFAULT 'WAITING_CONDITION',
    "usage" "BonusUsage" NOT NULL DEFAULT 'WITHDRAWABLE',
    "amount" INTEGER NOT NULL DEFAULT 0,
    "progressCurrent" INTEGER NOT NULL DEFAULT 0,
    "progressTarget" INTEGER NOT NULL DEFAULT 0,
    "fleetHeldRemaining" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "cancelReason" TEXT,
    "referralId" TEXT,
    "ratingResultId" TEXT,
    "reviewedByAdminId" TEXT,
    "grantedAt" TIMESTAMP(3),
    "transferredAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "fleetTxId" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bonuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "friendId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" "ReferralStatus" NOT NULL DEFAULT 'REGISTERING',
    "ordersCounted" INTEGER NOT NULL DEFAULT 0,
    "ordersTarget" INTEGER NOT NULL DEFAULT 100,
    "accruedBonus" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "fraudFlags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reviewedByAdminId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "blockedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_code_claims" (
    "telegramId" BIGINT NOT NULL,
    "code" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),

    CONSTRAINT "referral_code_claims_pkey" PRIMARY KEY ("telegramId")
);

-- CreateTable
CREATE TABLE "rating_periods" (
    "id" TEXT NOT NULL,
    "type" "RatingPeriodType" NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rating_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rating_results" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "nomination" "RatingNomination" NOT NULL,
    "league" "League",
    "place" INTEGER NOT NULL,
    "metricValue" DOUBLE PRECISION NOT NULL,
    "awardAmount" INTEGER NOT NULL DEFAULT 0,
    "approvedByAdminId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "skipReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rating_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "race_events" (
    "id" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "heldAt" TIMESTAMP(3),
    "place" TEXT,
    "videoUrl" TEXT,
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "winnerDriverId" TEXT,

    CONSTRAINT "race_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "race_invites" (
    "id" TEXT NOT NULL,
    "raceId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "status" "RaceInviteStatus" NOT NULL DEFAULT 'INVITED',
    "queueOrder" INTEGER NOT NULL,
    "consentAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "race_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rent_contracts" (
    "id" TEXT NOT NULL,
    "carId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "status" "RentContractStatus" NOT NULL DEFAULT 'DRAFT',
    "amount" INTEGER NOT NULL,
    "period" "RentPeriod" NOT NULL DEFAULT 'DAY',
    "dueHours" INTEGER NOT NULL DEFAULT 24,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "parkPercentBp" INTEGER,
    "contractFileId" TEXT,
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rent_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rent_invoices" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "amountDue" INTEGER NOT NULL,
    "amountPaid" INTEGER NOT NULL DEFAULT 0,
    "status" "RentInvoiceStatus" NOT NULL DEFAULT 'OPEN',
    "dueAt" TIMESTAMP(3) NOT NULL,
    "reminderSentAt" TIMESTAMP(3),
    "overdueNotifiedAt" TIMESTAMP(3),
    "operatorNotifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rent_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rent_payments" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "parkFee" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "fleetTxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "lastError" TEXT,
    "ownerPayoutId" TEXT,

    CONSTRAINT "rent_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "owner_payouts" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "parkFee" INTEGER NOT NULL DEFAULT 0,
    "status" "OwnerPayoutStatus" NOT NULL DEFAULT 'PENDING',
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "paidByAdminId" TEXT,
    "paidAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "owner_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "handovers" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "kind" "HandoverKind" NOT NULL,
    "odometer" INTEGER,
    "comment" TEXT,
    "confirmedByOwnerAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL DEFAULT 'OPERATOR',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "totpSecretEncrypted" TEXT,
    "totpEnabledAt" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedByAdminId" TEXT,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorType" "AuditActorType" NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "summary" TEXT NOT NULL,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "prevHash" TEXT,
    "hash" TEXT NOT NULL,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "responseJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "topic" "NotificationTopic" NOT NULL,
    "templateKey" TEXT NOT NULL,
    "params" JSONB,
    "sentAt" TIMESTAMP(3),
    "telegramMessageId" BIGINT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "userId" TEXT NOT NULL,
    "topic" "NotificationTopic" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("userId","topic")
);

-- CreateTable
CREATE TABLE "broadcasts" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "texts" JSONB NOT NULL,
    "audience" JSONB NOT NULL,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "broadcasts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_telegramId_key" ON "users"("telegramId");

-- CreateIndex
CREATE INDEX "users_phoneHash_idx" ON "users"("phoneHash");

-- CreateIndex
CREATE UNIQUE INDEX "drivers_userId_key" ON "drivers"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "drivers_fleetDriverId_key" ON "drivers"("fleetDriverId");

-- CreateIndex
CREATE UNIQUE INDEX "drivers_referralCode_key" ON "drivers"("referralCode");

-- CreateIndex
CREATE INDEX "drivers_status_idx" ON "drivers"("status");

-- CreateIndex
CREATE INDEX "drivers_phoneHash_idx" ON "drivers"("phoneHash");

-- CreateIndex
CREATE INDEX "drivers_licenseHash_idx" ON "drivers"("licenseHash");

-- CreateIndex
CREATE UNIQUE INDEX "car_owners_userId_key" ON "car_owners"("userId");

-- CreateIndex
CREATE INDEX "car_owners_phoneHash_idx" ON "car_owners"("phoneHash");

-- CreateIndex
CREATE UNIQUE INDEX "cars_plate_key" ON "cars"("plate");

-- CreateIndex
CREATE UNIQUE INDEX "cars_fleetCarId_key" ON "cars"("fleetCarId");

-- CreateIndex
CREATE INDEX "payout_accounts_driverId_isActive_idx" ON "payout_accounts"("driverId", "isActive");

-- CreateIndex
CREATE INDEX "payout_accounts_accountHash_idx" ON "payout_accounts"("accountHash");

-- CreateIndex
CREATE INDEX "applications_status_kind_idx" ON "applications"("status", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "media_files_storageKey_key" ON "media_files"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "orders_fleetOrderId_key" ON "orders"("fleetOrderId");

-- CreateIndex
CREATE INDEX "orders_driverId_completedAt_idx" ON "orders"("driverId", "completedAt");

-- CreateIndex
CREATE INDEX "orders_completedAt_idx" ON "orders"("completedAt");

-- CreateIndex
CREATE INDEX "driver_days_date_idx" ON "driver_days"("date");

-- CreateIndex
CREATE UNIQUE INDEX "driver_days_driverId_date_key" ON "driver_days"("driverId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "fleet_transactions_fleetTxId_key" ON "fleet_transactions"("fleetTxId");

-- CreateIndex
CREATE INDEX "fleet_transactions_driverId_happenedAt_idx" ON "fleet_transactions"("driverId", "happenedAt");

-- CreateIndex
CREATE UNIQUE INDEX "work_rules_fleetWorkRuleId_key" ON "work_rules"("fleetWorkRuleId");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_idempotencyKey_key" ON "payouts"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_fleetTxId_key" ON "payouts"("fleetTxId");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_externalTxId_key" ON "payouts"("externalTxId");

-- CreateIndex
CREATE INDEX "payouts_status_createdAt_idx" ON "payouts"("status", "createdAt");

-- CreateIndex
CREATE INDEX "payouts_driverId_createdAt_idx" ON "payouts"("driverId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_idempotencyKey_key" ON "ledger_entries"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ledger_entries_driverId_wallet_createdAt_idx" ON "ledger_entries"("driverId", "wallet", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "bonuses_ratingResultId_key" ON "bonuses"("ratingResultId");

-- CreateIndex
CREATE UNIQUE INDEX "bonuses_fleetTxId_key" ON "bonuses"("fleetTxId");

-- CreateIndex
CREATE UNIQUE INDEX "bonuses_idempotencyKey_key" ON "bonuses"("idempotencyKey");

-- CreateIndex
CREATE INDEX "bonuses_driverId_status_idx" ON "bonuses"("driverId", "status");

-- CreateIndex
CREATE INDEX "bonuses_status_type_idx" ON "bonuses"("status", "type");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_friendId_key" ON "referrals"("friendId");

-- CreateIndex
CREATE INDEX "referrals_referrerId_status_idx" ON "referrals"("referrerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "rating_periods_type_startsAt_key" ON "rating_periods"("type", "startsAt");

-- CreateIndex
CREATE INDEX "rating_results_periodId_nomination_place_idx" ON "rating_results"("periodId", "nomination", "place");

-- CreateIndex
CREATE UNIQUE INDEX "rating_results_periodId_nomination_league_driverId_key" ON "rating_results"("periodId", "nomination", "league", "driverId");

-- CreateIndex
CREATE UNIQUE INDEX "race_events_month_isFinal_key" ON "race_events"("month", "isFinal");

-- CreateIndex
CREATE UNIQUE INDEX "race_invites_raceId_driverId_key" ON "race_invites"("raceId", "driverId");

-- CreateIndex
CREATE INDEX "rent_contracts_driverId_status_idx" ON "rent_contracts"("driverId", "status");

-- CreateIndex
CREATE INDEX "rent_contracts_ownerId_status_idx" ON "rent_contracts"("ownerId", "status");

-- CreateIndex
CREATE INDEX "rent_invoices_status_dueAt_idx" ON "rent_invoices"("status", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "rent_invoices_contractId_periodStart_key" ON "rent_invoices"("contractId", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "rent_payments_idempotencyKey_key" ON "rent_payments"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "rent_payments_fleetTxId_key" ON "rent_payments"("fleetTxId");

-- CreateIndex
CREATE INDEX "rent_payments_driverId_createdAt_idx" ON "rent_payments"("driverId", "createdAt");

-- CreateIndex
CREATE INDEX "rent_payments_paidAt_idx" ON "rent_payments"("paidAt");

-- CreateIndex
CREATE UNIQUE INDEX "owner_payouts_idempotencyKey_key" ON "owner_payouts"("idempotencyKey");

-- CreateIndex
CREATE INDEX "owner_payouts_ownerId_status_idx" ON "owner_payouts"("ownerId", "status");

-- CreateIndex
CREATE INDEX "handovers_contractId_kind_idx" ON "handovers"("contractId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "admin_users_email_key" ON "admin_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_hash_key" ON "audit_log"("hash");

-- CreateIndex
CREATE INDEX "audit_log_at_idx" ON "audit_log"("at");

-- CreateIndex
CREATE INDEX "audit_log_entityType_entityId_idx" ON "audit_log"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "audit_log_action_at_idx" ON "audit_log"("action", "at");

-- CreateIndex
CREATE INDEX "idempotency_records_scope_createdAt_idx" ON "idempotency_records"("scope", "createdAt");

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "notifications_sentAt_idx" ON "notifications"("sentAt");

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_referredById_fkey" FOREIGN KEY ("referredById") REFERENCES "drivers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_carId_fkey" FOREIGN KEY ("carId") REFERENCES "cars"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_workRuleId_fkey" FOREIGN KEY ("workRuleId") REFERENCES "work_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "car_owners" ADD CONSTRAINT "car_owners_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cars" ADD CONSTRAINT "cars_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "car_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_createdByAdminId_fkey" FOREIGN KEY ("createdByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_reviewedByAdminId_fkey" FOREIGN KEY ("reviewedByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_handoverId_fkey" FOREIGN KEY ("handoverId") REFERENCES "handovers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_carId_fkey" FOREIGN KEY ("carId") REFERENCES "cars"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "driver_days" ADD CONSTRAINT "driver_days_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fleet_transactions" ADD CONSTRAINT "fleet_transactions_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_rules" ADD CONSTRAINT "work_rules_updatedByAdminId_fkey" FOREIGN KEY ("updatedByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_payoutAccountId_fkey" FOREIGN KEY ("payoutAccountId") REFERENCES "payout_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "car_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_bonusId_fkey" FOREIGN KEY ("bonusId") REFERENCES "bonuses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_rentPaymentId_fkey" FOREIGN KEY ("rentPaymentId") REFERENCES "rent_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_createdByAdminId_fkey" FOREIGN KEY ("createdByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bonuses" ADD CONSTRAINT "bonuses_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bonuses" ADD CONSTRAINT "bonuses_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bonuses" ADD CONSTRAINT "bonuses_ratingResultId_fkey" FOREIGN KEY ("ratingResultId") REFERENCES "rating_results"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bonuses" ADD CONSTRAINT "bonuses_reviewedByAdminId_fkey" FOREIGN KEY ("reviewedByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_friendId_fkey" FOREIGN KEY ("friendId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_reviewedByAdminId_fkey" FOREIGN KEY ("reviewedByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rating_results" ADD CONSTRAINT "rating_results_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "rating_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rating_results" ADD CONSTRAINT "rating_results_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rating_results" ADD CONSTRAINT "rating_results_approvedByAdminId_fkey" FOREIGN KEY ("approvedByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "race_events" ADD CONSTRAINT "race_events_winnerDriverId_fkey" FOREIGN KEY ("winnerDriverId") REFERENCES "drivers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "race_invites" ADD CONSTRAINT "race_invites_raceId_fkey" FOREIGN KEY ("raceId") REFERENCES "race_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "race_invites" ADD CONSTRAINT "race_invites_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_contracts" ADD CONSTRAINT "rent_contracts_carId_fkey" FOREIGN KEY ("carId") REFERENCES "cars"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_contracts" ADD CONSTRAINT "rent_contracts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "car_owners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_contracts" ADD CONSTRAINT "rent_contracts_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_contracts" ADD CONSTRAINT "rent_contracts_createdByAdminId_fkey" FOREIGN KEY ("createdByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_invoices" ADD CONSTRAINT "rent_invoices_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "rent_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_payments" ADD CONSTRAINT "rent_payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "rent_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_payments" ADD CONSTRAINT "rent_payments_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rent_payments" ADD CONSTRAINT "rent_payments_ownerPayoutId_fkey" FOREIGN KEY ("ownerPayoutId") REFERENCES "owner_payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "owner_payouts" ADD CONSTRAINT "owner_payouts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "car_owners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "owner_payouts" ADD CONSTRAINT "owner_payouts_paidByAdminId_fkey" FOREIGN KEY ("paidByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "handovers" ADD CONSTRAINT "handovers_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "rent_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "handovers" ADD CONSTRAINT "handovers_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settings" ADD CONSTRAINT "settings_updatedByAdminId_fkey" FOREIGN KEY ("updatedByAdminId") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

