import { Inject, Injectable } from '@nestjs/common';
import {
  DomainError,
  ErrorCode,
  availableForPayout,
  type AvailableForPayoutResult,
  type MoneyScreen,
} from '@artax/shared';
import { BonusStatus, BonusUsage, PayoutSource, PayoutStatus, Prisma, RentInvoiceStatus } from '@prisma/client';

import { ENV, type AppEnv } from '../common/env';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { SettingsService } from '../settings/settings.service';

export interface Availability extends AvailableForPayoutResult {
  fleetBalanceUpdatedAt: Date;
  fleetBalanceIsStale: boolean;
  /** Просроченная аренда — отдельно от резерва: по ней может блокироваться вывод. */
  rentDebt: number;
}

/**
 * Расчёт «Доступно к выводу» (раздел 3 ТЗ).
 *
 * Доступно = Баланс Fleet − заявки в обработке − бонусы, лежащие во Fleet
 *            − резерв на аренду, и не меньше нуля.
 *
 * Считается только здесь, на сервере. Клиент присылает сумму, но она всегда
 * проверяется заново этим же расчётом.
 */
@Injectable()
export class MoneyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fleet: FleetService,
    private readonly settings: SettingsService,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  /**
   * Сколько водитель ещё может вывести сегодня сразу, без оператора.
   *
   * Ноль, когда автовыплата не может пройти честно: Idram не подключён,
   * включён его тестовый режим (деньги не уйдут, а с баланса спишутся) или
   * режим сбоя — тогда платит парк из своих денег, и решать должен человек.
   *
   * В лимит идут все выплаты за день, и автоматические, и через оператора:
   * лимит ограничивает, сколько денег может уйти без глаз человека, если
   * телефон водителя окажется в чужих руках.
   *
   * `db` — чтобы считать внутри транзакции под блокировкой водителя.
   */
  async instantAllowance(
    driverId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<number> {
    if (this.env.PAYOUT_PROVIDER !== 'idram') return 0;

    const [enabled, testMode, failureMode, limit] = await Promise.all([
      this.settings.getBool('payout.auto_enabled'),
      this.settings.getBool('payout.idram_test_mode'),
      this.settings.getBool('failure.enabled'),
      this.settings.getNumber('payout.auto_daily_limit'),
    ]);
    if (!enabled || testMode || failureMode) return 0;

    const today = await db.payout.aggregate({
      where: {
        driverId,
        createdAt: { gte: startOfYerevanDay() },
        status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS, PayoutStatus.PAID] },
      },
      _sum: { amount: true },
    });
    return Math.max(0, limit - (today._sum.amount ?? 0));
  }

  async getAvailability(driverId: string, opts: { forceRefresh?: boolean } = {}): Promise<Availability> {
    const balance = await this.fleet.getBalance(driverId, opts);

    const [pendingPayouts, bonusesHeldInFleet, rent] = await Promise.all([
      this.sumPendingPayouts(driverId),
      this.sumBonusesHeldInFleet(driverId),
      this.getRentAmounts(driverId),
    ]);

    const reserveEnabled = await this.settings.getBool('rent.reserve_enabled');

    const result = availableForPayout({
      fleetBalance: balance.balance,
      pendingPayouts,
      bonusesHeldInFleet,
      rentReserve: reserveEnabled ? rent.unpaidCurrentPeriod : 0,
    });

    return {
      ...result,
      fleetBalanceUpdatedAt: balance.updatedAt,
      fleetBalanceIsStale: balance.isStale,
      rentDebt: rent.overdue,
    };
  }

  /** Заявки, которые ещё не выплачены и не отклонены, уже «заняли» деньги. */
  private async sumPendingPayouts(driverId: string): Promise<number> {
    const agg = await this.prisma.payout.aggregate({
      where: {
        driverId,
        OR: [
          { status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] } },
          // Выплачено из средств парка, но во Fleet ещё не списано. Деньги
          // водитель уже получил, а баланс их пока показывает: без этой
          // строки он выведет одну и ту же сумму дважды.
          {
            status: PayoutStatus.PAID,
            source: PayoutSource.PARK_FUNDS,
            parkFundsSettledAt: null,
          },
        ],
      },
      _sum: { amount: true },
    });
    return agg._sum.amount ?? 0;
  }

  /**
   * Бонусы, лежащие во Fleet с пометкой «не для вывода». В Яндекс Про водитель
   * видит их как обычные деньги, поэтому мы помним их сами и вычитаем.
   * Списания комиссий сначала уменьшают именно эту часть — за остатком
   * следит поле fleetHeldRemaining.
   */
  private async sumBonusesHeldInFleet(driverId: string): Promise<number> {
    const agg = await this.prisma.bonus.aggregate({
      where: {
        driverId,
        usage: BonusUsage.COMMISSION_ONLY,
        status: BonusStatus.TRANSFERRED,
        fleetHeldRemaining: { gt: 0 },
      },
      _sum: { fleetHeldRemaining: true },
    });
    return agg._sum.fleetHeldRemaining ?? 0;
  }

  /** Неоплаченная аренда: текущий период отдельно, просрочка отдельно. */
  private async getRentAmounts(driverId: string): Promise<{ unpaidCurrentPeriod: number; overdue: number }> {
    const invoices = await this.prisma.rentInvoice.findMany({
      where: {
        contract: { driverId, status: 'ACTIVE' },
        status: { in: [RentInvoiceStatus.OPEN, RentInvoiceStatus.PARTIALLY_PAID, RentInvoiceStatus.OVERDUE] },
      },
      select: { amountDue: true, amountPaid: true, dueAt: true, status: true },
    });

    const now = Date.now();
    let unpaidCurrentPeriod = 0;
    let overdue = 0;
    for (const inv of invoices) {
      const left = Math.max(0, inv.amountDue - inv.amountPaid);
      if (inv.status === RentInvoiceStatus.OVERDUE || inv.dueAt.getTime() < now) overdue += left;
      else unpaidCurrentPeriod += left;
    }
    // Просроченное тоже остаётся неоплаченным за текущий период владения машиной.
    return { unpaidCurrentPeriod: unpaidCurrentPeriod + overdue, overdue };
  }

  /** Данные для главного экрана «Деньги». */
  async getMoneyScreen(driverId: string): Promise<MoneyScreen> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      include: { payoutAccounts: { where: { isActive: true }, take: 1 } },
    });
    if (!driver) throw new DomainError(ErrorCode.NOT_FOUND, 'Водитель не найден');

    const availability = await this.getAvailability(driverId);

    const [grantedAgg, waiting, onBalance, activePayout, quickAmounts, minAmount, failureEnabled, blockOnDebt] =
      await Promise.all([
        this.prisma.bonus.aggregate({
          where: { driverId, status: BonusStatus.GRANTED },
          _sum: { amount: true },
        }),
        this.prisma.bonus.findMany({
          where: { driverId, status: { in: [BonusStatus.WAITING_CONDITION, BonusStatus.ON_REVIEW] } },
          orderBy: { createdAt: 'desc' },
          take: 10,
        }),
        this.prisma.bonus.findMany({
          where: {
            driverId,
            status: BonusStatus.TRANSFERRED,
            usage: BonusUsage.COMMISSION_ONLY,
            fleetHeldRemaining: { gt: 0 },
          },
          orderBy: { transferredAt: 'asc' },
          take: 10,
        }),
        this.prisma.payout.findFirst({
          where: { driverId, status: { in: [PayoutStatus.NEW, PayoutStatus.IN_PROGRESS] } },
          orderBy: { createdAt: 'desc' },
        }),
        this.settings.get<number[]>('payout.quick_amounts'),
        this.settings.getNumber('payout.min_amount'),
        this.settings.getBool('failure.enabled'),
        this.settings.getBool('rent.block_payout_on_debt'),
      ]);

    const blockedReason = this.payoutBlockedReason({
      hasAccount: driver.payoutAccounts.length > 0,
      hasActivePayout: activePayout !== null,
      available: availability.available,
      minAmount,
      balance: availability.breakdown.fleetBalance,
      rentDebt: availability.rentDebt,
      blockOnDebt,
    });

    return {
      available: availability.available,
      breakdown: availability.breakdown,
      fleetBalanceUpdatedAt: availability.fleetBalanceUpdatedAt.toISOString(),
      fleetBalanceIsStale: availability.fleetBalanceIsStale,
      bonusWallet: {
        granted: grantedAgg._sum.amount ?? 0,
        waiting: waiting.map((b) => ({
          id: b.id,
          type: b.type,
          amount: b.amount,
          progressCurrent: b.progressCurrent,
          progressTarget: b.progressTarget,
          label: b.reason ?? '',
        })),
        onBalance: onBalance.map((b) => ({
          id: b.id,
          type: b.type,
          amount: b.amount,
          remaining: b.fleetHeldRemaining,
        })),
      },
      activePayout: activePayout
        ? {
            id: activePayout.id,
            amount: activePayout.amount,
            status: activePayout.status,
            createdAt: activePayout.createdAt.toISOString(),
          }
        : null,
      payoutLimits: {
        min: minAmount,
        max: availability.available,
        quickAmounts,
        blockedReason,
        operatorPhone: (await this.settings.get<string>('general.operator_phone')) || null,
        instantMax: Math.min(availability.available, await this.instantAllowance(driverId)),
      },
      failureMode: {
        enabled: failureEnabled,
        // В интерфейсе водителя — только «платформа», без имени и логотипа Яндекса.
        bannerKey: failureEnabled ? 'failureMode.banner' : null,
      },
    };
  }

  private payoutBlockedReason(p: {
    hasAccount: boolean;
    hasActivePayout: boolean;
    available: number;
    minAmount: number;
    balance: number;
    rentDebt: number;
    blockOnDebt: boolean;
  }): string | null {
    if (!p.hasAccount) return ErrorCode.PAYOUT_NO_ACCOUNT;

    if (p.hasActivePayout) return ErrorCode.PAYOUT_ACTIVE_REQUEST_EXISTS;
    if (p.balance < 0) return ErrorCode.PAYOUT_NEGATIVE_BALANCE;
    if (p.blockOnDebt && p.rentDebt > 0) return ErrorCode.PAYOUT_BLOCKED_BY_RENT_DEBT;
    if (p.available < p.minAmount) return ErrorCode.PAYOUT_AMOUNT_TOO_SMALL;
    return null;
  }
}

/**
 * Полночь по Еревану. Сервер живёт в UTC, а «день» для водителя — местный:
 * без этого лимит обнулялся бы в четыре утра.
 * В Армении нет перехода на летнее время, смещение всегда +4 часа.
 */
export function startOfYerevanDay(now: Date = new Date()): Date {
  const offset = 4 * 3_600_000;
  const day = 86_400_000;
  return new Date(Math.floor((now.getTime() + offset) / day) * day - offset);
}
