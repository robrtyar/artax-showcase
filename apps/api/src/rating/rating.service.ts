import { Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode, formatDram } from '@artax/shared';
import {
  AuditActorType,
  BonusStatus,
  BonusType,
  BonusUsage,
  DriverStatus,
  League,
  Prisma,
  RatingNomination,
  RatingPeriodType,
  ReferralStatus,
} from '@prisma/client';

import { BonusesService } from '../bonuses/bonuses.service';
import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import {
  assignLeague,
  awardForPlace,
  buildStandings,
  hintToPlace,
  monthBounds,
  previousMonth,
  previousWeek,
  weekBounds,
  type DriverWeekStat,
  type RewardTable,
  type StandingRow,
  type WeekBounds,
} from './rating.math';

/** Сколько строк рейтинга храним и показываем. */
const STANDINGS_LIMIT = 50;
/** До какого места подсказываем «ещё N заказов». */
const HINT_TARGET_PLACE = 10;

/** Лига делит только номинацию «Больше заказов» (таблица раздела 7 ТЗ). */
const LEAGUE_NOMINATIONS: RatingNomination[] = [RatingNomination.MOST_ORDERS];

/**
 * Недельные номинации. «Рекрутер месяца» подводится раз в месяц.
 *
 * «Лучшая оценка» отключена: Fleet не отдаёт оценки пассажиров в заказах,
 * считать номинацию не из чего. Код расчёта остался — чтобы вернуть её,
 * достаточно добавить BEST_RATING обратно в этот список, когда появится
 * источник оценок.
 */
const WEEKLY_NOMINATIONS: RatingNomination[] = [
  RatingNomination.MOST_ORDERS,
  RatingNomination.NEWCOMER,
  RatingNomination.GROWTH,
];

/** Месячные итоги: те же номинации плюс «Рекрутер месяца». */
const MONTHLY_NOMINATIONS: RatingNomination[] = [
  ...WEEKLY_NOMINATIONS,
  RatingNomination.RECRUITER_OF_MONTH,
];

/**
 * Рейтинг и награды (раздел 7 ТЗ).
 *
 * Считается по неделям, с несколькими номинациями и лигами, чтобы шанс был
 * не только у тех, кто ездит больше всех. Итоги подводятся автоматически,
 * а награды уходят на проверку оператору — сами деньги начисляет он.
 *
 * Заработок водителей в рейтинге нигде не участвует и наружу не уходит.
 */
@Injectable()
export class RatingService {
  private readonly logger = new Logger(RatingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly bonuses: BonusesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Сбор статистики ────────────────────────────────────────────────────────

  /**
   * Статистика всех активных водителей за период. Один проход по заказам,
   * чтобы не дёргать базу на каждого.
   */
  async collectStats(bounds: WeekBounds, previousBounds?: WeekBounds): Promise<DriverWeekStat[]> {
    // Для месячных итогов «прошлый период» — прошлый месяц, а не прошлая неделя.
    const prev = previousBounds ?? previousWeek(bounds);
    const window = { gte: bounds.start, lt: bounds.end };

    const [drivers, counted, complaints, previous, days, recruited] = await Promise.all([
      this.prisma.driver.findMany({
        where: { status: DriverStatus.ACTIVE },
        select: { id: true, firstName: true, lastName: true, hiredAt: true },
      }),
      // В зачёт идут только завершённые заказы без жалоб.
      this.prisma.order.groupBy({
        by: ['driverId'],
        where: { completedAt: window, isCancelled: false, hasComplaint: false },
        _count: { _all: true },
        _avg: { rating: true },
      }),
      this.prisma.order.groupBy({
        by: ['driverId'],
        where: { completedAt: window, hasComplaint: true },
        _count: { _all: true },
      }),
      this.prisma.order.groupBy({
        by: ['driverId'],
        where: {
          completedAt: { gte: prev.start, lt: prev.end },
          isCancelled: false,
          hasComplaint: false,
        },
        _count: { _all: true },
      }),
      this.prisma.driverDay.groupBy({
        by: ['driverId'],
        where: { date: window },
        _sum: { onlineMinutes: true },
      }),
      // «Рекрутер месяца» — друзья, добравшиеся до цели в этом периоде.
      this.prisma.referral.groupBy({
        by: ['referrerId'],
        where: {
          status: { in: [ReferralStatus.CONDITION_MET, ReferralStatus.REWARDED] },
          updatedAt: window,
        },
        _count: { _all: true },
      }),
    ]);

    const countedBy = new Map(counted.map((r) => [r.driverId, r]));
    const complaintsBy = new Map(complaints.map((r) => [r.driverId, r._count._all]));
    const previousBy = new Map(previous.map((r) => [r.driverId, r._count._all]));
    const minutesBy = new Map(days.map((r) => [r.driverId, r._sum.onlineMinutes ?? 0]));
    const recruitedBy = new Map(recruited.map((r) => [r.referrerId, r._count._all]));

    const now = Date.now();
    return drivers.map((d) => {
      const row = countedBy.get(d.id);
      return {
        driverId: d.id,
        // Имя и первая буква фамилии — фамилию целиком не показываем.
        name: `${d.firstName} ${d.lastName.slice(0, 1)}.`,
        orders: row?._count._all ?? 0,
        avgRating: row?._avg.rating ?? null,
        complaints: complaintsBy.get(d.id) ?? 0,
        onlineMinutes: minutesBy.get(d.id) ?? 0,
        previousOrders: previousBy.get(d.id) ?? 0,
        tenureDays: d.hiredAt ? Math.floor((now - d.hiredAt.getTime()) / 86_400_000) : 0,
        recruited: recruitedBy.get(d.id) ?? 0,
      };
    });
  }

  private async rules() {
    const [bestRatingMinOrders, growthMinPreviousOrders, newbieDays, minRatingForAward, boundary, weekStart] =
      await Promise.all([
        this.settings.getNumber('rating.best_rating_min_orders'),
        this.settings.getNumber('rating.growth_min_prev_orders'),
        this.settings.getNumber('rating.newbie_days'),
        this.settings.getNumber('rating.min_rating_for_award'),
        this.settings.getNumber('rating.league_boundary_orders'),
        this.settings.getNumber('rating.week_start_day'),
      ]);
    return { bestRatingMinOrders, growthMinPreviousOrders, newbieDays, minRatingForAward, boundary, weekStart };
  }

  /** Расстановка мест в номинации, при необходимости — внутри лиги. */
  private standingsFor(
    stats: DriverWeekStat[],
    nomination: RatingNomination,
    league: League | null,
    rules: Awaited<ReturnType<RatingService['rules']>>,
  ): StandingRow[] {
    const pool =
      league !== null && LEAGUE_NOMINATIONS.includes(nomination)
        ? stats.filter((s) => assignLeague(s, rules.boundary) === league)
        : stats;

    return buildStandings(pool, {
      nomination,
      bestRatingMinOrders: rules.bestRatingMinOrders,
      growthMinPreviousOrders: rules.growthMinPreviousOrders,
      newbieDays: rules.newbieDays,
      minRatingForAward: rules.minRatingForAward,
    });
  }

  // ── Экран водителя ─────────────────────────────────────────────────────────

  async getRatingScreen(params: {
    driverId: string;
    nomination?: string;
    league?: string;
  }) {
    const rules = await this.rules();
    const bounds = weekBounds(new Date(), rules.weekStart);
    const stats = await this.collectStats(bounds);

    const nomination = toNomination(params.nomination);
    const me = stats.find((s) => s.driverId === params.driverId);
    // Если лига не выбрана, показываем ту, в которой водитель сейчас сам.
    const league = LEAGUE_NOMINATIONS.includes(nomination)
      ? toLeague(params.league) ?? (me ? assignLeague(me, rules.boundary) : League.FULL_DAY)
      : null;

    const standings = this.standingsFor(stats, nomination, league, rules);
    const rewards = await this.settings.get<RewardTable>('rating.rewards');

    const myRow = standings.find((s) => s.driverId === params.driverId) ?? null;
    const hint = hintToPlace(standings, params.driverId, HINT_TARGET_PLACE, nomination);

    return {
      nomination,
      league,
      /** Доступные переключатели — чтобы фронт не хардкодил список. */
      nominations: WEEKLY_NOMINATIONS,
      leagues: LEAGUE_NOMINATIONS.includes(nomination) ? [League.FULL_DAY, League.PART_TIME] : [],
      periodEndsAt: bounds.end.toISOString(),
      rewards,
      podium: standings.slice(0, 3).map((row) => ({
        ...row,
        award: row.awardEligible ? awardForPlace(row.place, rewards) : 0,
      })),
      standings: standings.slice(0, STANDINGS_LIMIT).map((row) => ({
        driverId: row.driverId,
        name: row.name,
        place: row.place,
        metric: round2(row.metric),
        orders: row.orders,
        avgRating: row.avgRating === null ? null : round2(row.avgRating),
      })),
      me: myRow
        ? {
            place: myRow.place,
            metric: round2(myRow.metric),
            orders: myRow.orders,
            avgRating: myRow.avgRating === null ? null : round2(myRow.avgRating),
            awardEligible: myRow.awardEligible,
            skipReason: myRow.skipReason,
          }
        : null,
      hint,
    };
  }

  /** Архив прошлых недель и личные награды водителя. */
  async getArchive(driverId: string) {
    const results = await this.prisma.ratingResult.findMany({
      where: { driverId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: { period: true, bonus: { select: { status: true, amount: true } } },
    });

    return {
      awards: results.map((r) => ({
        id: r.id,
        nomination: r.nomination,
        league: r.league,
        place: r.place,
        metric: round2(r.metricValue),
        awardAmount: r.awardAmount,
        approvedAt: r.approvedAt?.toISOString() ?? null,
        skipReason: r.skipReason,
        bonusStatus: r.bonus?.status ?? null,
        periodStart: r.period.startsAt.toISOString(),
        periodEnd: r.period.endsAt.toISOString(),
      })),
    };
  }

  // ── Подведение итогов ──────────────────────────────────────────────────────

  /**
   * Закрывает все недели, которые уже закончились, но ещё не подведены.
   * Вызывается планировщиком: отдельного «ровно в понедельник» не нужно,
   * и пропущенная неделя подведётся при следующем запуске.
   */
  async finalizeDueWeeks(now = new Date()): Promise<{ finalized: number }> {
    const rules = await this.rules();
    const current = weekBounds(now, rules.weekStart);

    let finalized = 0;
    // Оглядываемся на 4 недели назад: если сервер стоял, итоги не потеряются.
    for (let i = 1; i <= 4; i++) {
      const start = new Date(current.start);
      start.setDate(start.getDate() - 7 * i);
      const bounds = weekBounds(start, rules.weekStart);

      const existing = await this.prisma.ratingPeriod.findUnique({
        where: { type_startsAt: { type: RatingPeriodType.WEEK, startsAt: bounds.start } },
      });
      if (existing?.finalizedAt) continue;

      await this.finalizeWeek(bounds);
      finalized += 1;
    }
    return { finalized };
  }

  /**
   * Подводит месячные итоги. Их победители и есть отбор на гонку (раздел 7 ТЗ),
   * поэтому месяц закрывается отдельно от недель и со своей номинацией
   * «Рекрутер месяца».
   */
  async finalizeDueMonths(now = new Date()): Promise<{ finalized: number }> {
    const current = monthBounds(now);

    let finalized = 0;
    for (let i = 1; i <= 2; i++) {
      const start = new Date(current.start.getFullYear(), current.start.getMonth() - i, 1);
      const bounds = monthBounds(start);

      const existing = await this.prisma.ratingPeriod.findUnique({
        where: { type_startsAt: { type: RatingPeriodType.MONTH, startsAt: bounds.start } },
      });
      if (existing?.finalizedAt) continue;

      await this.finalizeMonth(bounds);
      finalized += 1;
    }
    return { finalized };
  }

  async finalizeMonth(bounds: WeekBounds): Promise<string> {
    const rules = await this.rules();
    const rewards = await this.settings.get<RewardTable>('rating.rewards');
    const stats = await this.collectStats(bounds, previousMonth(bounds));

    const period = await this.prisma.ratingPeriod.upsert({
      where: { type_startsAt: { type: RatingPeriodType.MONTH, startsAt: bounds.start } },
      create: { type: RatingPeriodType.MONTH, startsAt: bounds.start, endsAt: bounds.end },
      update: {},
    });

    for (const nomination of MONTHLY_NOMINATIONS) {
      const leagues = LEAGUE_NOMINATIONS.includes(nomination)
        ? [League.FULL_DAY, League.PART_TIME]
        : [null];

      for (const league of leagues) {
        const standings = this.standingsFor(stats, nomination, league, rules);
        // За месяц награды деньгами не начисляем: месячные итоги нужны
        // только для отбора на гонку, недельные награды уже выданы.
        await this.saveResults(period.id, nomination, league, standings, rewards, { withAwards: false });
      }
    }

    await this.prisma.ratingPeriod.update({
      where: { id: period.id },
      data: { finalizedAt: new Date() },
    });

    this.logger.log(`Итоги месяца ${bounds.start.toISOString().slice(0, 7)} подведены`);
    return period.id;
  }

  /** Победители месяца по порядку: сначала все первые места, потом вторые. */
  async monthWinners(periodId: string, limit: number): Promise<Array<{ driverId: string; place: number }>> {
    const results = await this.prisma.ratingResult.findMany({
      where: { periodId, place: { lte: 3 } },
      orderBy: [{ place: 'asc' }, { metricValue: 'desc' }],
      select: { driverId: true, place: true },
    });

    // Один водитель может победить в нескольких номинациях — в очередь
    // он попадает один раз, по лучшему месту.
    const seen = new Set<string>();
    const queue: Array<{ driverId: string; place: number }> = [];
    for (const r of results) {
      if (seen.has(r.driverId)) continue;
      seen.add(r.driverId);
      queue.push(r);
      if (queue.length >= limit) break;
    }
    return queue;
  }

  async finalizeWeek(bounds: WeekBounds): Promise<void> {
    const rules = await this.rules();
    const rewards = await this.settings.get<RewardTable>('rating.rewards');
    const stats = await this.collectStats(bounds);

    const period = await this.prisma.ratingPeriod.upsert({
      where: { type_startsAt: { type: RatingPeriodType.WEEK, startsAt: bounds.start } },
      create: { type: RatingPeriodType.WEEK, startsAt: bounds.start, endsAt: bounds.end },
      update: {},
    });

    for (const nomination of WEEKLY_NOMINATIONS) {
      const leagues = LEAGUE_NOMINATIONS.includes(nomination)
        ? [League.FULL_DAY, League.PART_TIME]
        : [null];

      for (const league of leagues) {
        const standings = this.standingsFor(stats, nomination, league, rules);
        await this.saveResults(period.id, nomination, league, standings, rewards);
      }
    }

    await this.prisma.ratingPeriod.update({
      where: { id: period.id },
      data: { finalizedAt: new Date() },
    });

    await this.audit.recordStandalone({
      actorType: AuditActorType.SYSTEM,
      action: AuditAction.RATING_AWARD_APPROVED,
      entityType: 'RatingPeriod',
      entityId: period.id,
      summary: `Подведены итоги недели ${bounds.start.toLocaleDateString()} — награды ждут проверки`,
    });

    this.logger.log(`Итоги недели ${bounds.start.toISOString().slice(0, 10)} подведены`);
  }

  private async saveResults(
    periodId: string,
    nomination: RatingNomination,
    league: League | null,
    standings: StandingRow[],
    rewards: RewardTable,
    opts: { withAwards: boolean } = { withAwards: true },
  ): Promise<void> {
    for (const row of standings.slice(0, STANDINGS_LIMIT)) {
      const award = opts.withAwards && row.awardEligible ? awardForPlace(row.place, rewards) : 0;

      // Не upsert: в составном уникальном ключе league бывает пустой,
      // а искать по null через compound unique Prisma не умеет.
      const existing = await this.prisma.ratingResult.findFirst({
        where: { periodId, nomination, league, driverId: row.driverId },
        select: { id: true },
      });

      // Почему награды нет, хотя место призовое.
      const skipReason = row.place <= 3 && !row.awardEligible ? row.skipReason : null;
      const data = {
        place: row.place,
        metricValue: row.metric,
        awardAmount: award,
        skipReason,
      };

      const result = existing
        ? await this.prisma.ratingResult.update({ where: { id: existing.id }, data })
        : await this.prisma.ratingResult.create({
            data: { periodId, driverId: row.driverId, nomination, league, ...data },
          });

      if (award > 0) await this.ensureAwardBonus(result.id, row, nomination, award);
    }
  }

  /** Награда становится бонусом, который ждёт подтверждения оператором. */
  private async ensureAwardBonus(
    resultId: string,
    row: StandingRow,
    nomination: RatingNomination,
    award: number,
  ): Promise<void> {
    const existing = await this.prisma.bonus.findUnique({ where: { ratingResultId: resultId } });
    if (existing) return;

    const bonus = await this.prisma.bonus.create({
      data: {
        driverId: row.driverId,
        type: BonusType.RATING,
        status: BonusStatus.WAITING_CONDITION,
        usage: BonusUsage.WITHDRAWABLE,
        amount: award,
        ratingResultId: resultId,
        reason: `${nomination}, ${row.place} место за неделю`,
      },
    });

    // Итоги автоматические, но деньги начисляет человек.
    await this.bonuses.grant({
      bonusId: bonus.id,
      needsReview: true,
      reason: `${nomination}, ${row.place} место за неделю`,
    });

    await this.notifications.notifyDriver(row.driverId, 'RATING', 'notifications.weekResults', {
      place: row.place,
      amount: formatDram(award),
    });
  }

  // ── Админка ────────────────────────────────────────────────────────────────

  async listPeriods() {
    return this.prisma.ratingPeriod.findMany({
      orderBy: { startsAt: 'desc' },
      take: 20,
      include: { _count: { select: { results: true } } },
    });
  }

  async listResults(periodId: string) {
    const results = await this.prisma.ratingResult.findMany({
      where: { periodId, place: { lte: 3 } },
      orderBy: [{ nomination: 'asc' }, { league: 'asc' }, { place: 'asc' }],
      include: {
        driver: { select: { id: true, firstName: true, lastName: true, phone: true } },
        bonus: { select: { id: true, status: true, amount: true } },
      },
    });

    return results.map((r) => ({
      id: r.id,
      nomination: r.nomination,
      league: r.league,
      place: r.place,
      metric: round2(r.metricValue),
      awardAmount: r.awardAmount,
      skipReason: r.skipReason,
      approvedAt: r.approvedAt?.toISOString() ?? null,
      driver: r.driver,
      bonus: r.bonus,
    }));
  }

  /**
   * Подтверждение награды оператором: отмечаем результат и перечисляем бонус
   * на баланс во Fleet — только после этого награда становится деньгами.
   */
  async approveAward(
    resultId: string,
    actor: { id: string; name: string; ip?: string },
  ): Promise<{ transferred: boolean }> {
    const result = await this.prisma.ratingResult.findUniqueOrThrow({
      where: { id: resultId },
      include: { bonus: true },
    });
    if (result.awardAmount <= 0) {
      throw new DomainError(ErrorCode.CONFLICT, 'По этому месту награды нет');
    }
    if (result.approvedAt) return { transferred: true };

    await this.prisma.$transaction(async (tx) => {
      await tx.ratingResult.update({
        where: { id: resultId },
        data: { approvedAt: new Date(), approvedByAdminId: actor.id },
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.RATING_AWARD_APPROVED,
        entityType: 'RatingResult',
        entityId: resultId,
        summary: `Награда ${formatDram(result.awardAmount)} подтверждена (${result.nomination}, ${result.place} место)`,
        ip: actor.ip ?? null,
      });
    });

    if (result.bonus && result.bonus.status !== BonusStatus.TRANSFERRED) {
      await this.bonuses.transferToFleet(result.bonus.id, actor);
      return { transferred: true };
    }
    return { transferred: false };
  }

  /** Отказ в награде с причиной: бонус отменяется, место остаётся в архиве. */
  async rejectAward(
    resultId: string,
    reason: string,
    actor: { id: string; name: string; ip?: string },
  ): Promise<void> {
    const result = await this.prisma.ratingResult.findUniqueOrThrow({
      where: { id: resultId },
      include: { bonus: true },
    });

    await this.prisma.ratingResult.update({
      where: { id: resultId },
      data: { awardAmount: 0, skipReason: reason, approvedByAdminId: actor.id },
    });

    if (result.bonus) await this.bonuses.cancel(result.bonus.id, reason, actor);

    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: actor.id,
      actorName: actor.name,
      action: AuditAction.RATING_AWARD_APPROVED,
      entityType: 'RatingResult',
      entityId: resultId,
      summary: 'Награда отклонена оператором',
      reason,
      ip: actor.ip ?? null,
    });
  }
}

function toNomination(value?: string): RatingNomination {
  return value && value in RatingNomination
    ? (value as RatingNomination)
    : RatingNomination.MOST_ORDERS;
}

function toLeague(value?: string): League | null {
  return value && value in League ? (value as League) : null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
