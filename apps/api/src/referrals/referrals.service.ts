import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode, FraudFlag, applyBasisPoints, formatDram } from '@artax/shared';
import {
  AuditActorType,
  BonusStatus,
  BonusType,
  BonusUsage,
  DriverStatus,
  Prisma,
  ReferralStatus,
  type Driver,
} from '@prisma/client';

import { BonusesService } from '../bonuses/bonuses.service';
import { AuditAction, AuditService } from '../common/audit.service';
import { ENV, type AppEnv } from '../common/env';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';

/** Процент пригласившему с суммы заказов друга (100 bp = 1%), вниз до драма. */
export function referralAccrual(ordersTotal: number, percentBp: number): number {
  return applyBasisPoints(Math.max(0, Math.trunc(ordersTotal)), percentBp);
}

/** До какого момента идёт процент: N дней после подключения друга. */
export function referralPeriodEnd(startedAt: Date, periodDays: number): Date {
  return new Date(startedAt.getTime() + periodDays * 86_400_000);
}

/** Друг считается вышедшим на линию, начиная с этих состояний. */
const WORKING_STATUSES = new Set<ReferralStatus>([
  ReferralStatus.ON_LINE,
  ReferralStatus.CONDITION_MET,
  ReferralStatus.REWARDED,
]);

/**
 * Реферальная программа (раздел 6 ТЗ).
 *
 * Друг получает подарок сразу при подключении к парку, пригласивший —
 * процент от суммы всех заказов друга в течение года (настройка
 * referral.percent_days), порциями по мере заказов.
 * Всё это бонусы «на комиссию»: они ложатся на баланс Яндекс Про, но
 * вывести их нельзя, пока их не съедят комиссии за поездки
 * (BonusesService.consumeHeldBonuses). Обороты и заработок друга
 * пригласившему не показываются: наружу уходит только счётчик заказов
 * и накопленный бонус.
 */
@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly bonuses: BonusesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly fleet: FleetService,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  // ── Связывание ─────────────────────────────────────────────────────────────

  /**
   * Связывает новичка с пригласившим после подключения во Fleet (пункт 6.2).
   * Код берётся из того, что бот поймал при первом открытии ссылки.
   */
  async linkFriend(friendDriverId: string): Promise<void> {
    const friend = await this.prisma.driver.findUnique({
      where: { id: friendDriverId },
      include: { user: true, car: true, payoutAccounts: { where: { isActive: true }, take: 1 } },
    });
    if (!friend) return;

    const already = await this.prisma.referral.findUnique({ where: { friendId: friendDriverId } });
    if (already) return;

    const code = await this.resolveClaimedCode(friend);
    if (!code) return;

    // Приглашать можно только новичка. Водитель, который давно работает
    // в парке, перешёл по чьей-то ссылке — это не приглашение, и бонус
    // за него не положен. Заодно срок на 100 заказов не сгорает сразу.
    const linkWindowDays = await this.settings.getNumber('referral.link_window_days');
    if (friend.hiredAt && Date.now() - friend.hiredAt.getTime() > linkWindowDays * 86_400_000) return;

    const referrer = await this.prisma.driver.findUnique({
      where: { referralCode: code },
      include: { car: true, payoutAccounts: { where: { isActive: true }, take: 1 } },
    });
    if (!referrer || referrer.id === friendDriverId) return;

    const periodDays = await this.settings.getNumber('referral.percent_days');

    const flags = await this.detectFraud(friend, referrer);
    const startedAt = friend.hiredAt ?? new Date();

    await this.prisma.$transaction(async (tx) => {
      const referral = await tx.referral.create({
        data: {
          referrerId: referrer.id,
          friendId: friend.id,
          code,
          status: flags.length > 0 ? ReferralStatus.BLOCKED : ReferralStatus.REGISTERING,
          // Число заказов больше не ограничивает процент — только срок.
          ordersTarget: 0,
          startedAt,
          expiresAt: referralPeriodEnd(startedAt, periodDays),
          fraudFlags: flags,
          blockedReason: flags.length > 0 ? 'Совпадения данных — нужна проверка оператором' : null,
        },
      });

      await tx.driver.update({ where: { id: friend.id }, data: { referredById: referrer.id } });

      // Код больше не меняется: водитель уже в программе.
      if (friend.user) {
        await tx.referralCodeClaim.updateMany({
          where: { telegramId: friend.user.telegramId },
          data: { lockedAt: new Date() },
        });
      }

      await this.audit.record(tx, {
        actorType: AuditActorType.SYSTEM,
        action: flags.length > 0 ? AuditAction.REFERRAL_BLOCKED : AuditAction.REFERRAL_APPROVED,
        entityType: 'Referral',
        entityId: referral.id,
        summary:
          flags.length > 0
            ? `Связка на проверке: совпадения ${flags.join(', ')}`
            : `Новая связка: ${referrer.referralCode} → ${friend.lastName} ${friend.firstName}`,
        after: { flags, code } as Prisma.InputJsonValue,
      });
    });

    if (flags.length > 0) {
      await this.notifications.notifyOperators('Реферальная связка с совпадениями', {
        friendId: friend.id,
        referrerId: referrer.id,
        flags,
      });
    } else {
      await this.notifications.notifyDriver(referrer.id, 'REFERRAL', 'notifications.friendRegistered', {
        name: `${friend.firstName} ${friend.lastName.slice(0, 1)}.`,
      });
      // Подарок другу — сразу при подключении. Подозрительной связке —
      // только после проверки оператором (см. approve).
      await this.giveNewcomerGift(friend.id);
    }
  }

  /**
   * Связывает тех, кто пришёл по ссылке, но связки ещё нет: код пойман
   * ботом уже после первого входа, или водителя подключили позже. Раньше
   * связка создавалась только в момент привязки Telegram и такие случаи терялись.
   */
  async linkPendingClaims(): Promise<{ linked: number }> {
    const claims = await this.prisma.referralCodeClaim.findMany({
      where: { lockedAt: null },
      select: { telegramId: true },
      take: 200,
    });
    if (claims.length === 0) return { linked: 0 };

    const drivers = await this.prisma.driver.findMany({
      where: {
        user: { telegramId: { in: claims.map((c) => c.telegramId) } },
        referredById: null,
        fleetDriverId: { not: null },
      },
      select: { id: true },
    });
    let linked = 0;
    for (const d of drivers) {
      const before = await this.prisma.referral.count({ where: { friendId: d.id } });
      await this.linkFriend(d.id);
      if ((await this.prisma.referral.count({ where: { friendId: d.id } })) > before) linked += 1;
    }
    return { linked };
  }

  private async resolveClaimedCode(friend: Driver & { user: { telegramId: bigint } | null }): Promise<string | null> {
    if (!friend.user) return null;
    const claim = await this.prisma.referralCodeClaim.findUnique({
      where: { telegramId: friend.user.telegramId },
    });
    return claim?.code ?? null;
  }

  /**
   * Защита от накруток (раздел 6 ТЗ). Совпадения ищем по слепым хэшам,
   * расшифровывать персональные данные для этого не нужно.
   */
  private async detectFraud(
    friend: Driver & { car: { plate: string } | null; payoutAccounts: Array<{ accountHash: string }> },
    referrer: Driver & { car: { plate: string } | null; payoutAccounts: Array<{ accountHash: string }> },
  ): Promise<FraudFlag[]> {
    const flags: FraudFlag[] = [];

    // Друг раньше работал в парке — ищем среди всех профилей, включая уволенных.
    const sameLicense = friend.licenseHash
      ? await this.prisma.driver.findFirst({
          where: { licenseHash: friend.licenseHash, id: { not: friend.id } },
          select: { id: true },
        })
      : null;
    if (sameLicense) flags.push(FraudFlag.LICENSE_MATCH_EXISTING_DRIVER);

    const samePhone = await this.prisma.driver.findFirst({
      where: { phoneHash: friend.phoneHash, id: { not: friend.id } },
      select: { id: true },
    });
    if (samePhone) flags.push(FraudFlag.PHONE_MATCH_EXISTING_DRIVER);

    if (friend.car) {
      const samePlate = await this.prisma.driver.findFirst({
        where: { car: { plate: friend.car.plate }, id: { not: friend.id } },
        select: { id: true },
      });
      if (samePlate) flags.push(FraudFlag.PLATE_MATCH_EXISTING_DRIVER);
    }

    // Совпадения с самим пригласившим.
    if (friend.licenseHash && friend.licenseHash === referrer.licenseHash) {
      flags.push(FraudFlag.LICENSE_MATCH_REFERRER);
    }
    if (friend.phoneHash === referrer.phoneHash) {
      flags.push(FraudFlag.PHONE_MATCH_REFERRER);
    }
    if (friend.car && referrer.car && friend.car.plate === referrer.car.plate) {
      flags.push(FraudFlag.CAR_MATCH_REFERRER);
    }
    const friendAccount = friend.payoutAccounts[0]?.accountHash;
    const referrerAccount = referrer.payoutAccounts[0]?.accountHash;
    if (friendAccount && referrerAccount && friendAccount === referrerAccount) {
      flags.push(FraudFlag.PAYOUT_ACCOUNT_MATCH_REFERRER);
    }

    return flags;
  }

  // ── Пересчёт по заказам ────────────────────────────────────────────────────

  /**
   * Пересчитывает прогресс всех живых связок: сколько заказов друга зачтено,
   * сколько комиссии накоплено, пора ли выдавать подарок или бонус.
   */
  async recalculateAll(): Promise<{ processed: number }> {
    const referrals = await this.prisma.referral.findMany({
      where: {
        status: {
          in: [ReferralStatus.REGISTERING, ReferralStatus.ON_LINE, ReferralStatus.BLOCKED],
        },
      },
      take: 500,
    });

    for (const referral of referrals) {
      try {
        await this.recalculate(referral.id);
      } catch (e) {
        this.logger.warn(`Связка ${referral.id}: ${(e as Error).message}`);
      }
    }
    return { processed: referrals.length };
  }

  async recalculate(referralId: string): Promise<void> {
    const referral = await this.prisma.referral.findUniqueOrThrow({ where: { id: referralId } });
    if (referral.status === ReferralStatus.REWARDED || referral.status === ReferralStatus.EXPIRED) return;

    const [percentBp, periodDays] = await Promise.all([
      this.settings.getNumber('referral.referrer_percent_bp'),
      this.settings.getNumber('referral.percent_days'),
    ]);
    // Срок считаем от подключения друга по текущей настройке: если владелец
    // поменяет срок, он применится и к уже идущим связкам.
    const periodEnd = referralPeriodEnd(referral.startedAt, periodDays);

    // Все заказы друга за срок. Отменённые и обжалованные не засчитываются.
    const agg = await this.prisma.order.aggregate({
      where: {
        driverId: referral.friendId,
        isCancelled: false,
        hasComplaint: false,
        completedAt: { gte: referral.startedAt, lt: periodEnd },
      },
      _sum: { price: true },
      _count: true,
    });
    const counted = agg._count;
    const accrued = referralAccrual(agg._sum.price ?? 0, percentBp);
    const done = Date.now() >= periodEnd.getTime();
    const blocked = referral.status === ReferralStatus.BLOCKED;

    await this.prisma.referral.update({
      where: { id: referral.id },
      data: {
        ordersCounted: counted,
        accruedBonus: accrued,
        expiresAt: periodEnd,
        status: blocked ? ReferralStatus.BLOCKED : counted > 0 ? ReferralStatus.ON_LINE : ReferralStatus.REGISTERING,
      },
    });
    if (blocked) return;

    // Процент копится в «Друзьях» и уходит на баланс, когда пригласивший
    // сам нажмёт «Забрать» (claim). Когда срок закончился — связка закрыта,
    // накопленное по ней по-прежнему можно забрать.
    if (done) {
      await this.prisma.referral.update({ where: { id: referral.id }, data: { status: ReferralStatus.REWARDED } });
      const friend = await this.prisma.driver.findUniqueOrThrow({ where: { id: referral.friendId } });
      await this.notifications.notifyDriver(referral.referrerId, 'REFERRAL', 'notifications.friendHundredOrders', {
        name: `${friend.firstName} ${friend.lastName.slice(0, 1)}.`,
        orders: counted,
      });
    }
  }

  /**
   * Подарок другу: бонус «на комиссию», сразу на баланс Яндекс Про.
   * Один на водителя — повторный вызов ничего не делает.
   */
  private async giveNewcomerGift(friendId: string): Promise<void> {
    const existing = await this.prisma.bonus.findFirst({ where: { driverId: friendId, type: BonusType.NEWCOMER_GIFT } });
    if (existing) return;
    const referral = await this.prisma.referral.findUnique({ where: { friendId } });
    const amount = await this.settings.getNumber('bonus.newcomer_gift_amount');
    if (amount <= 0) return;

    const bonus = await this.prisma.bonus.create({
      data: {
        driverId: friendId,
        type: BonusType.NEWCOMER_GIFT,
        status: BonusStatus.WAITING_CONDITION,
        usage: BonusUsage.COMMISSION_ONLY,
        amount,
        progressCurrent: 1,
        progressTarget: 1,
        referralId: referral?.id ?? null,
        reason: 'Подарок за приход по приглашению',
      },
    });
    await this.bonuses.grant({ bonusId: bonus.id, needsReview: false, reason: 'Подарок за приход по приглашению', silent: true });
    await this.bonuses.transferIfPossible(bonus.id);
  }

  /**
   * Сколько процента накоплено и ещё не забрано — по каждой связке.
   * Забранным считается всё, что уже стало бонусом (кроме отменённых).
   */
  private async unclaimedByReferral(
    referrerId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<Array<{ referralId: string; amount: number }>> {
    const referrals = await db.referral.findMany({
      where: { referrerId, status: { not: ReferralStatus.BLOCKED }, accruedBonus: { gt: 0 } },
      select: { id: true, accruedBonus: true },
    });
    if (referrals.length === 0) return [];
    const paid = await db.bonus.groupBy({
      by: ['referralId'],
      where: {
        referralId: { in: referrals.map((r) => r.id) },
        type: BonusType.REFERRAL,
        status: { not: BonusStatus.CANCELLED },
      },
      _sum: { amount: true },
    });
    const paidBy = new Map(paid.map((p) => [p.referralId, p._sum.amount ?? 0]));
    return referrals
      .map((r) => ({ referralId: r.id, amount: r.accruedBonus - (paidBy.get(r.id) ?? 0) }))
      .filter((x) => x.amount > 0);
  }

  /**
   * Перевод накопленного за друзей на баланс Яндекс Про — деньгами, которые
   * можно вывести (не бонусом на комиссию). Строка водителя блокируется:
   * повторный запуск не переведёт дважды — переводится только разница
   * между накопленным и уже переведённым.
   */
  private async payoutToBalance(referrerId: string, reason: string): Promise<number> {
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('select id from drivers where id = $1 for update', referrerId);
      const items = await this.unclaimedByReferral(referrerId, tx);
      const total = items.reduce((sum, x) => sum + x.amount, 0);
      if (total <= 0) return { bonuses: [], total: 0 };
      const bonuses = [];
      for (const item of items) {
        bonuses.push(
          await tx.bonus.create({
            data: {
              driverId: referrerId,
              type: BonusType.REFERRAL,
              status: BonusStatus.WAITING_CONDITION,
              usage: BonusUsage.WITHDRAWABLE,
              amount: item.amount,
              progressCurrent: 1,
              progressTarget: 1,
              referralId: item.referralId,
              reason,
            },
          }),
        );
      }
      await this.audit.record(tx, {
        actorType: AuditActorType.SYSTEM,
        action: AuditAction.BONUS_GRANTED,
        entityType: 'Driver',
        entityId: referrerId,
        summary: `Ежемесячный перевод за приглашённых друзей: ${formatDram(total)}`,
      });
      return { bonuses, total };
    });

    for (const b of created.bonuses) {
      await this.bonuses.grant({ bonusId: b.id, needsReview: false, reason, silent: true });
      await this.bonuses.transferIfPossible(b.id);
    }
    return created.total;
  }

  /**
   * Раз в месяц, 1-го числа (по Еревану), всё накопленное за друзей уходит
   * на баланс. Сервер на бесплатном тарифе может спать в полночь — поэтому
   * «первый запуск в новом месяце», а не «ровно в 00:00»: перевод пройдёт,
   * как только сервер проснётся, и ровно один раз за месяц.
   */
  async monthlyPayoutIfDue(now: Date = new Date()): Promise<{ paid: number; drivers: number } | null> {
    const key = `referral-payout:${yerevanMonth(now)}`;
    const done = await this.prisma.fleetSyncState.findUnique({ where: { key } });
    if (done?.lastSuccessAt) return null;

    const percentBp = await this.settings.getNumber('referral.referrer_percent_bp');
    const reason = `${percentBp / 100}% от заказов приглашённых друзей`;
    const referrers = await this.prisma.referral.findMany({
      where: { status: { not: ReferralStatus.BLOCKED }, accruedBonus: { gt: 0 } },
      select: { referrerId: true },
      distinct: ['referrerId'],
    });

    let paid = 0;
    let drivers = 0;
    for (const { referrerId } of referrers) {
      try {
        const amount = await this.payoutToBalance(referrerId, reason);
        if (amount > 0) {
          paid += amount;
          drivers += 1;
        }
      } catch (e) {
        // Не вышло у одного — остальные получают своё; его разница уйдёт
        // при следующем переводе, ничего не теряется.
        this.logger.warn(`Перевод за друзей водителю ${referrerId} не прошёл: ${(e as Error).message}`);
      }
    }

    await this.prisma.fleetSyncState.upsert({
      where: { key },
      create: { key, lastSuccessAt: new Date(), lastAttemptAt: new Date() },
      update: { lastSuccessAt: new Date(), lastAttemptAt: new Date() },
    });
    if (paid > 0) this.logger.log(`Перевод за друзей: ${formatDram(paid)}, водителей ${drivers}`);
    return { paid, drivers };
  }

  // ── Экран «Друзья» ─────────────────────────────────────────────────────────

  async getFriendsScreen(driverId: string) {
    const driver = await this.prisma.driver.findUniqueOrThrow({
      where: { id: driverId },
      select: { referralCode: true },
    });

    const [referrals, botUsername, percentBp, periodDays, giftAmount, unclaimed] = await Promise.all([
      this.prisma.referral.findMany({
        where: { referrerId: driverId },
        orderBy: { createdAt: 'desc' },
        include: { friend: { select: { firstName: true, lastName: true } } },
      }),
      this.botUsername(),
      this.settings.getNumber('referral.referrer_percent_bp'),
      this.settings.getNumber('referral.percent_days'),
      this.settings.getNumber('bonus.newcomer_gift_amount'),
      this.unclaimedByReferral(driverId),
    ]);

    const earned = await this.prisma.bonus.aggregate({
      where: {
        driverId,
        type: BonusType.REFERRAL,
        status: { in: [BonusStatus.GRANTED, BonusStatus.TRANSFERRED] },
      },
      _sum: { amount: true },
    });

    return {
      code: driver.referralCode,
      // Ссылку на бота собирает клиент: имя бота приходит из конфигурации фронта.
      botUsername,
      rules: {
        percent: percentBp / 100,
        periodDays,
        giftAmount,
        /** Когда накопленное за друзей уйдёт на баланс: 1-е число следующего месяца. */
        nextPayoutAt: nextYerevanMonthStart().toISOString(),
      },
      counters: {
        invited: referrals.length,
        onLine: referrals.filter((r) => WORKING_STATUSES.has(r.status)).length,
        earned: earned._sum.amount ?? 0,
        /** Накоплено и ещё не переведено — уйдёт на баланс 1-го числа. */
        claimable: unclaimed.reduce((sum, x) => sum + x.amount, 0),
      },
      // Имя и первая буква фамилии. Обороты и заработок друга не показываются.
      friends: referrals.map((r) => ({
        id: r.id,
        name: `${r.friend.firstName} ${r.friend.lastName.slice(0, 1)}.`,
        status: r.status,
        ordersCounted: r.ordersCounted,
        accruedBonus: r.accruedBonus,
        startedAt: r.startedAt.toISOString(),
        until: referralPeriodEnd(r.startedAt, periodDays).toISOString(),
      })),
    };
  }

  /**
   * Имя бота для реферальной ссылки. Обычно берётся из конфигурации сервера,
   * но владелец парка может переопределить его в админке — например, если
   * парк заведёт второго бота.
   */
  private async botUsername(): Promise<string> {
    const fromSettings = (await this.settings.get<string>('general.bot_username')) ?? '';
    return (fromSettings || this.env.TELEGRAM_BOT_USERNAME || '').replace('@', '');
  }

  // ── Админка ────────────────────────────────────────────────────────────────

  async listForAdmin() {
    const referrals = await this.prisma.referral.findMany({
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      take: 200,
      include: {
        referrer: { select: { id: true, firstName: true, lastName: true, phone: true, referralCode: true } },
        friend: { select: { id: true, firstName: true, lastName: true, phone: true, status: true } },
        bonuses: { select: { id: true, amount: true, status: true, type: true } },
      },
    });

    return referrals.map((r) => ({
      id: r.id,
      status: r.status,
      code: r.code,
      ordersCounted: r.ordersCounted,
      ordersTarget: r.ordersTarget,
      accruedBonus: r.accruedBonus,
      fraudFlags: r.fraudFlags,
      blockedReason: r.blockedReason,
      startedAt: r.startedAt.toISOString(),
      expiresAt: r.expiresAt?.toISOString() ?? null,
      referrer: r.referrer,
      friend: r.friend,
      bonuses: r.bonuses,
    }));
  }

  /** Оператор снимает блокировку: совпадения объяснимы, связка настоящая. */
  async approve(referralId: string, actor: { id: string; name: string; ip?: string }): Promise<void> {
    const referral = await this.prisma.referral.findUniqueOrThrow({ where: { id: referralId } });
    if (referral.status !== ReferralStatus.BLOCKED) {
      throw new DomainError(ErrorCode.CONFLICT, 'Эта связка не заблокирована');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.referral.update({
        where: { id: referralId },
        data: {
          status: ReferralStatus.ON_LINE,
          blockedReason: null,
          reviewedByAdminId: actor.id,
          reviewedAt: new Date(),
        },
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.REFERRAL_APPROVED,
        entityType: 'Referral',
        entityId: referralId,
        summary: 'Связка подтверждена оператором',
        before: { flags: referral.fraudFlags } as Prisma.InputJsonValue,
        ip: actor.ip ?? null,
      });
    });

    await this.giveNewcomerGift(referral.friendId);
    await this.recalculate(referralId);
  }

  /** Отклонение: связка не засчитывается, бонусы по ней отменяются с причиной. */
  async block(
    referralId: string,
    reason: string,
    actor: { id: string; name: string; ip?: string },
  ): Promise<void> {
    const bonuses = await this.prisma.bonus.findMany({
      where: { referralId, status: { in: [BonusStatus.WAITING_CONDITION, BonusStatus.ON_REVIEW, BonusStatus.GRANTED] } },
      select: { id: true },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.referral.update({
        where: { id: referralId },
        data: {
          status: ReferralStatus.BLOCKED,
          blockedReason: reason,
          reviewedByAdminId: actor.id,
          reviewedAt: new Date(),
        },
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.REFERRAL_BLOCKED,
        entityType: 'Referral',
        entityId: referralId,
        summary: 'Связка отклонена оператором',
        reason,
        ip: actor.ip ?? null,
      });
    });

    for (const bonus of bonuses) {
      await this.bonuses.cancel(bonus.id, reason, actor);
    }
  }

  /** Сообщение пригласившему, когда друг добрался до подарочной отметки. */
  async notifyGiftMilestone(friendDriverId: string, orders: number): Promise<void> {
    const referral = await this.prisma.referral.findUnique({
      where: { friendId: friendDriverId },
      include: { friend: true },
    });
    if (!referral) return;
    await this.notifications.notifyDriver(referral.referrerId, 'REFERRAL', 'notifications.friendTenOrders', {
      name: `${referral.friend.firstName} ${referral.friend.lastName.slice(0, 1)}.`,
      orders,
    });
  }

  /** Сводка для отчёта: сколько стоят рефералы против дохода парка с них. */
  async costReport() {
    const [bonusAgg, commissionAgg] = await Promise.all([
      this.prisma.bonus.aggregate({
        where: { type: { in: [BonusType.REFERRAL, BonusType.NEWCOMER_GIFT] }, status: BonusStatus.TRANSFERRED },
        _sum: { amount: true },
      }),
      this.prisma.referral.aggregate({ _sum: { accruedBonus: true } }),
    ]);

    return {
      paidOut: bonusAgg._sum.amount ?? 0,
      accrued: commissionAgg._sum.accruedBonus ?? 0,
      activeDrivers: await this.prisma.driver.count({ where: { status: DriverStatus.ACTIVE } }),
      summary: `Выплачено бонусами ${formatDram(bonusAgg._sum.amount ?? 0)}`,
    };
  }
}

const YEREVAN_OFFSET_MS = 4 * 3_600_000;

/** Месяц по ереванскому времени: «2026-12». */
export function yerevanMonth(now: Date = new Date()): string {
  return new Date(now.getTime() + YEREVAN_OFFSET_MS).toISOString().slice(0, 7);
}

/** 00:00 по Еревану первого числа следующего месяца. */
export function nextYerevanMonthStart(now: Date = new Date()): Date {
  const local = new Date(now.getTime() + YEREVAN_OFFSET_MS);
  const firstNext = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1);
  return new Date(firstNext - YEREVAN_OFFSET_MS);
}
