import { Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode, formatDram } from '@artax/shared';
import {
  AuditActorType,
  BonusStatus,
  BonusType,
  BonusUsage,
  LedgerEntryType,
  Prisma,
  WalletKind,
} from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';
import { FleetService } from '../fleet/fleet.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Бонусы (раздел 5 ТЗ).
 *
 * Бонусы копятся во внутреннем кошельке и становятся деньгами только когда
 * парк перечислит их на баланс во Fleet. Сам водитель перевести бонус в деньги
 * не может — такого эндпоинта просто нет.
 *
 * Ошибка исправляется новой записью, а не удалением: отмена бонуса — это
 * отдельное движение по журналу с причиной, видимой водителю.
 */
/**
 * Какие списания во Fleet считаются комиссиями за поездки: сервисный сбор
 * Яндекса с НДС, комиссия парка, патентный сбор и прочие сборы платформы.
 * Ручные списания парка (partner_service_manual — это и наши выплаты) сюда
 * не входят: вывод денег не должен «съедать» бонус.
 */
export function isTripFee(category: string | null | undefined): boolean {
  if (!category) return false;
  return category === 'partner_ride_fee' || category === 'state_duty' || category.startsWith('platform_');
}

/** Комиссии берём с задержкой: Fleet проводит списания не мгновенно. */
const FEES_LAG_MS = 15 * 60_000;
/** Окно одного запроса транзакций: в ответе не больше 500 строк, сутки водителя в них умещаются. */
const FEES_WINDOW_MS = 24 * 3_600_000;

@Injectable()
export class BonusesService {
  private readonly logger = new Logger(BonusesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fleet: FleetService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Перевод бонуса из «ждёт условия» в «начислен» или «на проверке».
   * На проверку отправляем, когда по связке есть подозрения на накрутку.
   */
  async grant(params: {
    bonusId: string;
    needsReview: boolean;
    reason?: string;
    actor?: { id: string; name: string };
    /** Не писать водителю «начислен» — сразу придёт «зачислен на баланс». */
    silent?: boolean;
  }): Promise<void> {
    const bonus = await this.prisma.bonus.findUniqueOrThrow({ where: { id: params.bonusId } });
    if (bonus.status !== BonusStatus.WAITING_CONDITION) return;

    const status = params.needsReview ? BonusStatus.ON_REVIEW : BonusStatus.GRANTED;

    await this.prisma.$transaction(async (tx) => {
      await tx.bonus.update({
        where: { id: bonus.id },
        data: {
          status,
          reason: params.reason ?? bonus.reason,
          grantedAt: status === BonusStatus.GRANTED ? new Date() : null,
        },
      });

      if (status === BonusStatus.GRANTED) {
        await tx.ledgerEntry.create({
          data: {
            wallet: WalletKind.BONUS,
            type: LedgerEntryType.BONUS_GRANT,
            amount: bonus.amount,
            driverId: bonus.driverId,
            bonusId: bonus.id,
            idempotencyKey: `bonus:${bonus.id}:granted`,
            comment: params.reason ?? null,
          },
        });
      }

      await this.audit.record(tx, {
        actorType: params.actor ? AuditActorType.ADMIN : AuditActorType.SYSTEM,
        actorId: params.actor?.id ?? null,
        actorName: params.actor?.name ?? null,
        action: AuditAction.BONUS_GRANTED,
        entityType: 'Bonus',
        entityId: bonus.id,
        summary:
          status === BonusStatus.GRANTED
            ? `Начислен бонус ${formatDram(bonus.amount)}`
            : `Бонус ${formatDram(bonus.amount)} отправлен на проверку`,
        reason: params.reason ?? null,
        after: { status, amount: bonus.amount } as Prisma.InputJsonValue,
      });
    });

    if (status === BonusStatus.GRANTED && !params.silent) {
      await this.notifications.notifyDriver(bonus.driverId, 'BONUS', 'notifications.bonusGranted', {
        amount: formatDram(bonus.amount),
        reason: params.reason ?? '',
      });
    } else if (status === BonusStatus.ON_REVIEW) {
      await this.notifications.notifyOperators('Бонус на проверке', { bonusId: bonus.id });
    }
  }

  /**
   * Перечисление бонуса на баланс во Fleet — только этот шаг делает бонус
   * деньгами. Для бонусов «только на комиссии» запоминаем остаток, который
   * нужно вычитать из «Доступно к выводу».
   */
  async transferToFleet(
    bonusId: string,
    /** null — перечисляет сама система (бонусы по приглашениям). */
    actor: { id: string; name: string; ip?: string } | null,
  ): Promise<{ fleetTxId: string }> {
    const bonus = await this.prisma.bonus.findUniqueOrThrow({
      where: { id: bonusId },
      include: { driver: true },
    });

    if (bonus.status === BonusStatus.TRANSFERRED) {
      return { fleetTxId: bonus.fleetTxId as string };
    }
    if (bonus.status !== BonusStatus.GRANTED && bonus.status !== BonusStatus.ON_REVIEW) {
      throw new DomainError(ErrorCode.CONFLICT, 'Этот бонус нельзя перечислить');
    }
    if (!bonus.driver.fleetDriverId) {
      throw new DomainError(ErrorCode.DRIVER_NOT_FOUND_IN_FLEET, 'У водителя нет профиля во Fleet');
    }

    // externalRef — id бонуса: повторная попытка не начислит второй раз.
    const credited = await this.fleet.credit({
      fleetDriverId: bonus.driver.fleetDriverId,
      amount: bonus.amount,
      externalRef: `bonus:${bonus.id}`,
      description: `ARTAX bonus ${bonus.type}`,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.bonus.update({
        where: { id: bonus.id },
        data: {
          status: BonusStatus.TRANSFERRED,
          transferredAt: new Date(),
          fleetTxId: credited.fleetTxId,
          reviewedByAdminId: actor?.id ?? null,
          // «Не для вывода» — помним остаток: его съедают комиссии,
          // а мы вычитаем его из доступной к выводу суммы.
          fleetHeldRemaining: bonus.usage === BonusUsage.COMMISSION_ONLY ? bonus.amount : 0,
          grantedAt: bonus.grantedAt ?? new Date(),
        },
      });

      await tx.ledgerEntry.create({
        data: {
          wallet: WalletKind.BONUS,
          type: LedgerEntryType.BONUS_TRANSFER_TO_FLEET,
          amount: -bonus.amount,
          driverId: bonus.driverId,
          bonusId: bonus.id,
          idempotencyKey: `bonus:${bonus.id}:transferred`,
        },
      });

      await this.audit.record(tx, {
        actorType: actor ? AuditActorType.ADMIN : AuditActorType.SYSTEM,
        actorId: actor?.id ?? null,
        actorName: actor?.name ?? null,
        action: AuditAction.BONUS_TRANSFERRED,
        entityType: 'Bonus',
        entityId: bonus.id,
        summary: `Бонус ${formatDram(bonus.amount)} перечислен на баланс платформы`,
        after: { fleetTxId: credited.fleetTxId, usage: bonus.usage } as Prisma.InputJsonValue,
        ip: actor?.ip ?? null,
      });
    });

    // «На комиссию» — сначала съедят комиссии; обычный — можно сразу выводить.
    const message =
      bonus.usage === BonusUsage.COMMISSION_ONLY ? 'notifications.bonusTransferred' : 'notifications.bonusTransferredMoney';
    await this.notifications.notifyDriver(bonus.driverId, 'BONUS', message, {
      amount: formatDram(bonus.amount),
    });

    return { fleetTxId: credited.fleetTxId };
  }

  /**
   * Перечислить начисленный бонус на баланс Яндекс Про без оператора.
   * Не вышло (водитель ещё не во Fleet, Fleet молчит) — бонус остаётся
   * начисленным, повторит transferPendingAuto.
   */
  async transferIfPossible(bonusId: string): Promise<boolean> {
    const bonus = await this.prisma.bonus.findUnique({ where: { id: bonusId }, include: { driver: true } });
    if (!bonus || bonus.status !== BonusStatus.GRANTED || !bonus.driver.fleetDriverId) return false;
    try {
      await this.transferToFleet(bonusId, null);
      return true;
    } catch (e) {
      this.logger.warn(`Бонус ${bonusId} не перечислился во Fleet: ${(e as Error).message}`);
      return false;
    }
  }

  /** Повтор для бонусов по приглашениям, которые не перечислились сразу. */
  async transferPendingAuto(): Promise<{ transferred: number }> {
    const pending = await this.prisma.bonus.findMany({
      where: {
        status: BonusStatus.GRANTED,
        type: { in: [BonusType.NEWCOMER_GIFT, BonusType.REFERRAL] },
        driver: { fleetDriverId: { not: null } },
      },
      select: { id: true },
      take: 50,
    });
    let transferred = 0;
    for (const b of pending) if (await this.transferIfPossible(b.id)) transferred += 1;
    return { transferred };
  }

  /**
   * Бонус «на комиссию» лежит на балансе Яндекс Про вместе с деньгами
   * водителя. Fleet, как обычно, списывает с баланса комиссии за поездки,
   * а мы считаем, что эти списания в первую очередь съедают бонус: уменьшаем
   * его остаток (fleetHeldRemaining), и на столько же растёт «Доступно к выводу».
   *
   * Старый бонус съедается раньше нового; комиссия, списанная до зачисления
   * бонуса, его не трогает. Для каждого водителя помним, до какого момента
   * комиссии уже учтены, — повторная обработка ничего не задваивает.
   */
  async consumeHeldBonuses(): Promise<{ drivers: number; consumed: number }> {
    const held = await this.prisma.bonus.findMany({
      where: { usage: BonusUsage.COMMISSION_ONLY, status: BonusStatus.TRANSFERRED, fleetHeldRemaining: { gt: 0 } },
      select: { id: true, driverId: true, transferredAt: true, fleetHeldRemaining: true, driver: { select: { fleetDriverId: true } } },
      orderBy: { transferredAt: 'asc' },
    });
    const byDriver = new Map<string, typeof held>();
    for (const b of held) {
      if (!b.driver.fleetDriverId || !b.transferredAt) continue;
      byDriver.set(b.driverId, [...(byDriver.get(b.driverId) ?? []), b]);
    }

    const to = new Date(Date.now() - FEES_LAG_MS);
    let consumed = 0;
    for (const [driverId, bonuses] of byDriver) {
      const key = `bonus-fees:${driverId}`;
      try {
        const state = await this.prisma.fleetSyncState.findUnique({ where: { key } });
        // С момента, до которого уже учли, но не раньше зачисления самого
        // старого из живых бонусов: старые комиссии их не касаются.
        const first = bonuses[0]!.transferredAt!;
        const from = state?.lastSuccessAt && state.lastSuccessAt > first ? state.lastSuccessAt : first;
        if (from >= to) continue;

        const fees: Array<{ at: Date; amount: number }> = [];
        for (let start = from.getTime(); start < to.getTime(); start += FEES_WINDOW_MS) {
          const end = Math.min(start + FEES_WINDOW_MS, to.getTime());
          const txs = await this.fleet.listTransactions({
            from: new Date(start),
            to: new Date(end),
            fleetDriverId: bonuses[0]!.driver.fleetDriverId!,
          });
          for (const t of txs) {
            // Границы окна полуоткрытые: транзакция ровно на границе учтётся один раз.
            if (t.happenedAt.getTime() >= end || t.happenedAt.getTime() < start) continue;
            if (t.amount < 0 && isTripFee(t.category)) fees.push({ at: t.happenedAt, amount: -t.amount });
          }
        }
        fees.sort((a, b) => a.at.getTime() - b.at.getTime());

        const remaining = new Map(bonuses.map((b) => [b.id, b.fleetHeldRemaining]));
        for (const fee of fees) {
          let left = fee.amount;
          for (const b of bonuses) {
            if (left <= 0) break;
            if (b.transferredAt! > fee.at) continue;
            const r = remaining.get(b.id)!;
            const take = Math.min(r, left);
            remaining.set(b.id, r - take);
            left -= take;
          }
        }

        await this.prisma.$transaction(async (tx) => {
          for (const b of bonuses) {
            const r = remaining.get(b.id)!;
            if (r !== b.fleetHeldRemaining) {
              consumed += b.fleetHeldRemaining - r;
              await tx.bonus.update({ where: { id: b.id }, data: { fleetHeldRemaining: r } });
            }
          }
          await tx.fleetSyncState.upsert({
            where: { key },
            create: { key, lastSuccessAt: to, lastAttemptAt: new Date() },
            update: { lastSuccessAt: to, lastAttemptAt: new Date(), lastError: null, consecutiveFailures: 0 },
          });
        });
      } catch (e) {
        this.logger.warn(`Комиссии водителя ${driverId} не учлись: ${(e as Error).message}`);
      }
    }
    return { drivers: byDriver.size, consumed };
  }

  /** Отмена с причиной, которую видит водитель. Запись не удаляется. */
  async cancel(
    bonusId: string,
    reason: string,
    actor?: { id: string; name: string; ip?: string },
  ): Promise<void> {
    const bonus = await this.prisma.bonus.findUniqueOrThrow({ where: { id: bonusId } });
    if (bonus.status === BonusStatus.TRANSFERRED) {
      throw new DomainError(ErrorCode.CONFLICT, 'Бонус уже перечислен во Fleet');
    }
    if (bonus.status === BonusStatus.CANCELLED) return;

    await this.prisma.$transaction(async (tx) => {
      await tx.bonus.update({
        where: { id: bonus.id },
        data: {
          status: BonusStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: reason,
          reviewedByAdminId: actor?.id ?? null,
        },
      });

      // Если бонус уже лежал в кошельке — снимаем его встречной записью.
      if (bonus.status === BonusStatus.GRANTED) {
        await tx.ledgerEntry.create({
          data: {
            wallet: WalletKind.BONUS,
            type: LedgerEntryType.BONUS_CANCEL,
            amount: -bonus.amount,
            driverId: bonus.driverId,
            bonusId: bonus.id,
            idempotencyKey: `bonus:${bonus.id}:cancelled`,
            comment: reason,
          },
        });
      }

      await this.audit.record(tx, {
        actorType: actor ? AuditActorType.ADMIN : AuditActorType.SYSTEM,
        actorId: actor?.id ?? null,
        actorName: actor?.name ?? null,
        action: AuditAction.BONUS_CANCELLED,
        entityType: 'Bonus',
        entityId: bonus.id,
        summary: `Бонус ${formatDram(bonus.amount)} отменён`,
        reason,
      });
    });

    await this.notifications.notifyDriver(bonus.driverId, 'BONUS', 'notifications.bonusCancelled', {
      reason,
    });
  }

  /** Ручное начисление оператором с комментарием (раздел 5 ТЗ). */
  async grantManual(params: {
    driverId: string;
    amount: number;
    usage: BonusUsage;
    reason: string;
    actor: { id: string; name: string; ip?: string };
  }): Promise<{ id: string }> {
    const bonus = await this.prisma.$transaction(async (tx) => {
      const created = await tx.bonus.create({
        data: {
          driverId: params.driverId,
          type: BonusType.MANUAL,
          status: BonusStatus.GRANTED,
          usage: params.usage,
          amount: params.amount,
          reason: params.reason,
          grantedAt: new Date(),
          reviewedByAdminId: params.actor.id,
        },
      });

      await tx.ledgerEntry.create({
        data: {
          wallet: WalletKind.BONUS,
          type: LedgerEntryType.BONUS_GRANT,
          amount: params.amount,
          driverId: params.driverId,
          bonusId: created.id,
          idempotencyKey: `bonus:${created.id}:granted`,
          comment: params.reason,
          createdByAdminId: params.actor.id,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: params.actor.id,
        actorName: params.actor.name,
        action: AuditAction.BONUS_MANUAL,
        entityType: 'Bonus',
        entityId: created.id,
        summary: `Ручное начисление ${formatDram(params.amount)}`,
        reason: params.reason,
        ip: params.actor.ip ?? null,
      });

      return created;
    });

    await this.notifications.notifyDriver(params.driverId, 'BONUS', 'notifications.bonusGranted', {
      amount: formatDram(params.amount),
      reason: params.reason,
    });

    return { id: bonus.id };
  }

  /** Очередь «Бонусы на проверке» для оператора. */
  async listForReview() {
    return this.prisma.bonus.findMany({
      where: { status: { in: [BonusStatus.ON_REVIEW, BonusStatus.GRANTED] } },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        driver: { select: { id: true, firstName: true, lastName: true, phone: true } },
        referral: {
          include: { friend: { select: { firstName: true, lastName: true } } },
        },
      },
    });
  }
}
