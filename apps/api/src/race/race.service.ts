import { Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';
import {
  AuditActorType,
  League,
  Prisma,
  RaceInviteStatus,
  RatingNomination,
  RatingPeriodType,
} from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RatingService } from '../rating/rating.service';
import { SettingsService } from '../settings/settings.service';
import { assignLeague, buildStandings, monthBounds } from '../rating/rating.math';

/** До какого места в месяце считается, что водитель близок к отбору. */
const QUALIFICATION_PLACE = 3;

/**
 * Гонка месяца на картинге (раздел 7 ТЗ).
 *
 * Отбор — победители номинаций месяца. Приглашение требует согласия на съёмку
 * и правила безопасности: без согласия участия нет. Отказ или молчание
 * передают место следующему в очереди, поэтому все отобранные хранятся
 * сразу, а не ищутся заново при каждом отказе.
 */
@Injectable()
export class RaceService {
  private readonly logger = new Logger(RaceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly rating: RatingService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Отбор ──────────────────────────────────────────────────────────────────

  /**
   * Готовит гонку за прошедший месяц: подводит месячные итоги, строит очередь
   * из победителей и рассылает приглашения первым N.
   */
  async runSelection(now = new Date()): Promise<{ invited: number }> {
    const current = monthBounds(now);
    const lastMonth = monthBounds(new Date(current.start.getFullYear(), current.start.getMonth() - 1, 1));

    const period = await this.prisma.ratingPeriod.findUnique({
      where: { type_startsAt: { type: RatingPeriodType.MONTH, startsAt: lastMonth.start } },
    });
    // Пока месяц не подведён, отбирать не из чего.
    if (!period?.finalizedAt) return { invited: 0 };

    const race = await this.ensureRace(lastMonth.start, false);

    const existing = await this.prisma.raceInvite.count({ where: { raceId: race.id } });
    if (existing > 0) return { invited: 0 };

    const participants = await this.settings.getNumber('race.participants_count');
    // Резерв берём с запасом: отказы должны кому-то передаваться.
    const queue = await this.rating.monthWinners(period.id, participants * 3);
    if (queue.length === 0) return { invited: 0 };

    await this.prisma.raceInvite.createMany({
      data: queue.map((row, index) => ({
        raceId: race.id,
        driverId: row.driverId,
        queueOrder: index + 1,
        status: RaceInviteStatus.QUEUED,
      })),
      skipDuplicates: true,
    });

    const invited = await this.fillOpenSeats(race.id);
    this.logger.log(`Гонка ${race.id}: разослано приглашений ${invited}`);
    return { invited };
  }

  async ensureRace(month: Date, isFinal: boolean) {
    return this.prisma.raceEvent.upsert({
      where: { month_isFinal: { month, isFinal } },
      create: { month, isFinal },
      update: {},
    });
  }

  /**
   * Добирает приглашения до нужного числа участников: берёт из резерва тех,
   * кто стоит ближе всех по итогам месяца.
   */
  private async fillOpenSeats(raceId: string): Promise<number> {
    const [participants, responseHours] = await Promise.all([
      this.settings.getNumber('race.participants_count'),
      this.settings.getNumber('race.invite_response_hours'),
    ]);

    const taken = await this.prisma.raceInvite.count({
      where: { raceId, status: { in: [RaceInviteStatus.INVITED, RaceInviteStatus.ACCEPTED] } },
    });

    const seats = participants - taken;
    if (seats <= 0) return 0;

    const next = await this.prisma.raceInvite.findMany({
      where: { raceId, status: RaceInviteStatus.QUEUED },
      orderBy: { queueOrder: 'asc' },
      take: seats,
    });

    const expiresAt = new Date(Date.now() + responseHours * 3600_000);
    for (const invite of next) {
      await this.prisma.raceInvite.update({
        where: { id: invite.id },
        data: { status: RaceInviteStatus.INVITED, expiresAt },
      });
      await this.notifications.notifyDriver(invite.driverId, 'RACE', 'notifications.raceInvite');
    }
    return next.length;
  }

  /**
   * Приглашения, на которые не ответили в срок, сгорают, а место уходит
   * следующему в рейтинге.
   */
  async expireInvites(now = new Date()): Promise<{ expired: number }> {
    const stale = await this.prisma.raceInvite.findMany({
      where: { status: RaceInviteStatus.INVITED, expiresAt: { lt: now } },
      select: { id: true, raceId: true },
      take: 100,
    });
    if (stale.length === 0) return { expired: 0 };

    await this.prisma.raceInvite.updateMany({
      where: { id: { in: stale.map((s) => s.id) } },
      data: { status: RaceInviteStatus.EXPIRED, respondedAt: now },
    });

    for (const raceId of new Set(stale.map((s) => s.raceId))) {
      await this.fillOpenSeats(raceId);
    }
    return { expired: stale.length };
  }

  // ── Ответ водителя ─────────────────────────────────────────────────────────

  /**
   * Подтверждение участия. Согласие на съёмку и правила безопасности
   * обязательно: без него приглашение считается отклонённым.
   */
  async respond(params: {
    driverId: string;
    accept: boolean;
    consent: boolean;
    ip?: string;
  }): Promise<{ status: RaceInviteStatus }> {
    const invite = await this.prisma.raceInvite.findFirst({
      where: { driverId: params.driverId, status: RaceInviteStatus.INVITED },
      orderBy: { createdAt: 'desc' },
    });
    if (!invite) throw new DomainError(ErrorCode.NOT_FOUND, 'Активного приглашения нет');

    if (invite.expiresAt && invite.expiresAt < new Date()) {
      throw new DomainError(ErrorCode.CONFLICT, 'Срок ответа на приглашение истёк');
    }
    if (params.accept && !params.consent) {
      throw new DomainError(
        ErrorCode.VALIDATION_FAILED,
        'Без согласия на съёмку и правила безопасности участие невозможно',
      );
    }

    const status = params.accept ? RaceInviteStatus.ACCEPTED : RaceInviteStatus.DECLINED;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.raceInvite.update({
        where: { id: invite.id },
        data: {
          status,
          respondedAt: now,
          consentAt: params.accept ? now : null,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.DRIVER,
        actorId: params.driverId,
        action: AuditAction.RACE_INVITE_ANSWERED,
        entityType: 'RaceInvite',
        entityId: invite.id,
        summary: params.accept
          ? 'Участие в гонке подтверждено, согласие на съёмку принято'
          : 'Отказ от участия в гонке',
        ip: params.ip ?? null,
      });
    });

    // Освободившееся место сразу уходит следующему.
    if (!params.accept) await this.fillOpenSeats(invite.raceId);

    return { status };
  }

  // ── Блок в рейтинге ────────────────────────────────────────────────────────

  /**
   * Что показать водителю в рейтинге: дата и место гонки, кто уже прошёл
   * отбор, его собственное приглашение и — если он не отобран — насколько
   * он близок к квалификации.
   */
  async getRaceBlock(driverId: string) {
    const race = await this.prisma.raceEvent.findFirst({
      orderBy: { month: 'desc' },
      include: {
        winner: { select: { firstName: true, lastName: true } },
        invites: {
          where: { status: { in: [RaceInviteStatus.ACCEPTED, RaceInviteStatus.INVITED] } },
          orderBy: { queueOrder: 'asc' },
          include: { driver: { select: { firstName: true, lastName: true } } },
        },
      },
    });
    if (!race) return null;

    const myInvite = await this.prisma.raceInvite.findFirst({
      where: { raceId: race.id, driverId },
      orderBy: { createdAt: 'desc' },
    });

    return {
      raceId: race.id,
      month: race.month.toISOString(),
      heldAt: race.heldAt?.toISOString() ?? null,
      place: race.place,
      videoUrl: race.videoUrl,
      isFinal: race.isFinal,
      champion: race.winner ? shortName(race.winner) : null,
      isChampion: race.winnerDriverId === driverId,
      qualified: race.invites
        .filter((i) => i.status === RaceInviteStatus.ACCEPTED)
        .map((i) => shortName(i.driver)),
      seatsTaken: race.invites.filter((i) => i.status === RaceInviteStatus.ACCEPTED).length,
      seatsTotal: await this.settings.getNumber('race.participants_count'),
      myInvite: myInvite
        ? {
            status: myInvite.status,
            expiresAt: myInvite.expiresAt?.toISOString() ?? null,
            queueOrder: myInvite.queueOrder,
          }
        : null,
      qualification: myInvite ? null : await this.qualificationHint(driverId),
    };
  }

  /** Насколько водитель близок к отбору по текущему месяцу. */
  private async qualificationHint(
    driverId: string,
  ): Promise<{ place: number; ordersNeeded: number } | null> {
    const bounds = monthBounds(new Date());
    const stats = await this.rating.collectStats(bounds);
    const me = stats.find((s) => s.driverId === driverId);
    if (!me || me.orders === 0) return null;

    const boundary = await this.settings.getNumber('rating.league_boundary_orders');
    const league = assignLeague(me, boundary);

    const standings = buildStandings(
      stats.filter((s) => assignLeague(s, boundary) === league),
      {
        nomination: RatingNomination.MOST_ORDERS,
        bestRatingMinOrders: await this.settings.getNumber('rating.best_rating_min_orders'),
        growthMinPreviousOrders: await this.settings.getNumber('rating.growth_min_prev_orders'),
        newbieDays: await this.settings.getNumber('rating.newbie_days'),
        minRatingForAward: await this.settings.getNumber('rating.min_rating_for_award'),
      },
    );

    const myRow = standings.find((s) => s.driverId === driverId);
    if (!myRow) return null;
    if (myRow.place <= QUALIFICATION_PLACE) return { place: myRow.place, ordersNeeded: 0 };

    const target = standings[QUALIFICATION_PLACE - 1];
    if (!target) return { place: myRow.place, ordersNeeded: 0 };

    return {
      place: myRow.place,
      ordersNeeded: Math.max(1, target.orders - myRow.orders + 1),
    };
  }

  // ── Админка ────────────────────────────────────────────────────────────────

  async listRaces() {
    const races = await this.prisma.raceEvent.findMany({
      orderBy: { month: 'desc' },
      take: 24,
      include: {
        winner: { select: { id: true, firstName: true, lastName: true } },
        invites: {
          orderBy: { queueOrder: 'asc' },
          include: { driver: { select: { id: true, firstName: true, lastName: true, phone: true } } },
        },
      },
    });

    return races.map((race) => ({
      id: race.id,
      month: race.month.toISOString(),
      heldAt: race.heldAt?.toISOString() ?? null,
      place: race.place,
      videoUrl: race.videoUrl,
      isFinal: race.isFinal,
      winner: race.winner,
      invites: race.invites.map((i) => ({
        id: i.id,
        status: i.status,
        queueOrder: i.queueOrder,
        consentAt: i.consentAt?.toISOString() ?? null,
        respondedAt: i.respondedAt?.toISOString() ?? null,
        expiresAt: i.expiresAt?.toISOString() ?? null,
        driver: i.driver,
      })),
    }));
  }

  /** Оператор проставляет дату, место, ссылку на видео и чемпиона. */
  async updateRace(
    raceId: string,
    input: { heldAt?: string; place?: string; videoUrl?: string; winnerDriverId?: string },
    actor: { id: string; name: string; ip?: string },
  ): Promise<void> {
    const before = await this.prisma.raceEvent.findUniqueOrThrow({ where: { id: raceId } });

    if (input.winnerDriverId) {
      // Чемпионом может стать только тот, кто подтвердил участие.
      const accepted = await this.prisma.raceInvite.findFirst({
        where: {
          raceId,
          driverId: input.winnerDriverId,
          status: RaceInviteStatus.ACCEPTED,
        },
      });
      if (!accepted) {
        throw new DomainError(ErrorCode.CONFLICT, 'Этот водитель не подтверждал участие в гонке');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.raceEvent.update({
        where: { id: raceId },
        data: {
          heldAt: input.heldAt ? new Date(input.heldAt) : undefined,
          place: input.place ?? undefined,
          videoUrl: input.videoUrl ?? undefined,
          winnerDriverId: input.winnerDriverId ?? undefined,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.RACE_UPDATED,
        entityType: 'RaceEvent',
        entityId: raceId,
        summary: input.winnerDriverId
          ? 'Назначен чемпион месяца'
          : 'Обновлены данные гонки',
        before: { place: before.place, heldAt: before.heldAt?.toISOString() ?? null } as Prisma.InputJsonValue,
        after: input as Prisma.InputJsonValue,
        ip: actor.ip ?? null,
      });
    });

    if (input.winnerDriverId) {
      await this.notifications.notifyDriver(input.winnerDriverId, 'RACE', 'notifications.raceChampion');
    }
  }

  /** Раз в квартал — финал среди победителей месяцев (раздел 7 ТЗ). */
  async createQuarterFinal(now = new Date()): Promise<{ raceId: string; candidates: number }> {
    const month = monthBounds(now).start;
    const race = await this.ensureRace(month, true);

    const since = new Date(month.getFullYear(), month.getMonth() - 3, 1);
    const champions = await this.prisma.raceEvent.findMany({
      where: { isFinal: false, month: { gte: since, lt: month }, winnerDriverId: { not: null } },
      select: { winnerDriverId: true },
    });

    const existing = await this.prisma.raceInvite.count({ where: { raceId: race.id } });
    if (existing === 0 && champions.length > 0) {
      await this.prisma.raceInvite.createMany({
        data: champions.map((c, index) => ({
          raceId: race.id,
          driverId: c.winnerDriverId as string,
          queueOrder: index + 1,
          status: RaceInviteStatus.QUEUED,
        })),
        skipDuplicates: true,
      });
      await this.fillOpenSeats(race.id);
    }

    return { raceId: race.id, candidates: champions.length };
  }

  /** Значок «Чемпион месяца» для профиля. */
  async championBadges(driverId: string): Promise<Array<{ month: string; isFinal: boolean }>> {
    const wins = await this.prisma.raceEvent.findMany({
      where: { winnerDriverId: driverId },
      orderBy: { month: 'desc' },
      select: { month: true, isFinal: true },
    });
    return wins.map((w) => ({ month: w.month.toISOString(), isFinal: w.isFinal }));
  }
}

/** Имя и первая буква фамилии — как и везде в рейтинге. */
function shortName(driver: { firstName: string; lastName: string }): string {
  return `${driver.firstName} ${driver.lastName.slice(0, 1)}.`;
}
