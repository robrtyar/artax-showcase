import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DomainError, ErrorCode, maskAccount } from '@artax/shared';
import { AuditActorType, DriverStatus, WalletKind } from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { CryptoService, normalizePhone, normalizePlate } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import type { FleetDriverProfile } from '../fleet/fleet.types';

@Injectable()
export class DriversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

  /** Водитель, привязанный к этому Telegram. Ходить можно только к своим данным. */
  async requireDriverId(userId: string): Promise<string> {
    const driver = await this.prisma.driver.findUnique({
      where: { userId },
      select: { id: true, status: true },
    });
    if (!driver) throw new DomainError(ErrorCode.FORBIDDEN, 'Профиль водителя не найден');
    if (driver.status === DriverStatus.BLOCKED || driver.status === DriverStatus.FIRED) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Профиль заблокирован');
    }
    return driver.id;
  }

  /** Профиль для мини-аппа. Реквизиты — только в замаскированном виде. */
  async getProfile(driverId: string) {
    const driver = await this.prisma.driver.findUniqueOrThrow({
      where: { id: driverId },
      include: {
        car: true,
        payoutAccounts: { where: { isActive: true }, take: 1 },
        user: { include: { notificationPreferences: true } },
      },
    });

    return {
      id: driver.id,
      firstName: driver.firstName,
      lastName: driver.lastName,
      status: driver.status,
      hiredAt: driver.hiredAt?.toISOString() ?? null,
      referralCode: driver.referralCode,
      locale: driver.user?.locale ?? 'hy',
      car: driver.car
        ? { brand: driver.car.brand, model: driver.car.model, year: driver.car.year, plate: driver.car.plate }
        : null,
      payoutAccount: driver.payoutAccounts[0]
        ? { masked: driver.payoutAccounts[0].accountMasked, provider: driver.payoutAccounts[0].provider }
        : null,
      notifications: (driver.user?.notificationPreferences ?? []).map((p) => ({
        topic: p.topic,
        enabled: p.enabled,
      })),
    };
  }

  /** История: вкладка «Деньги» и вкладка «Бонусы» (раздел 3 ТЗ). */
  async getHistory(driverId: string, wallet: WalletKind, limit = 50) {
    const entries = await this.prisma.ledgerEntry.findMany({
      where: { driverId, wallet },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        payout: { select: { status: true, paidAt: true, createdAt: true, rejectionReason: true, source: true } },
        bonus: { select: { type: true, status: true, cancelReason: true } },
      },
    });

    return entries.map((e) => ({
      id: e.id,
      type: e.type,
      amount: e.amount,
      createdAt: e.createdAt.toISOString(),
      comment: e.comment,
      payout: e.payout
        ? {
            status: e.payout.status,
            source: e.payout.source,
            // Сколько минут шли деньги — показывается в истории (раздел 4 ТЗ).
            minutesToPay:
              e.payout.paidAt && e.payout.createdAt
                ? Math.max(
                    0,
                    Math.round((e.payout.paidAt.getTime() - e.payout.createdAt.getTime()) / 60_000),
                  )
                : null,
            rejectionReason: e.payout.rejectionReason,
          }
        : null,
      bonus: e.bonus ? { type: e.bonus.type, status: e.bonus.status, reason: e.bonus.cancelReason } : null,
    }));
  }

  /**
   * Смена реквизитов — только оператор и только с комментарием после звонка
   * (раздел 2 ТЗ). Старая запись не удаляется, а помечается отозванной.
   */
  async changePayoutAccount(params: {
    driverId: string;
    account: string;
    comment: string;
    admin: { id: string; name: string };
    ip?: string;
  }): Promise<{ masked: string }> {
    const masked = maskAccount(params.account);
    const accountHash = this.crypto.blindIndex(params.account);

    await this.prisma.$transaction(async (tx) => {
      const previous = await tx.payoutAccount.findFirst({
        where: { driverId: params.driverId, isActive: true },
      });

      if (previous) {
        await tx.payoutAccount.update({
          where: { id: previous.id },
          data: { isActive: false, revokedAt: new Date() },
        });
      }

      const created = await tx.payoutAccount.create({
        data: {
          driverId: params.driverId,
          accountEncrypted: this.crypto.encrypt(params.account),
          accountHash,
          accountMasked: masked,
          comment: params.comment,
          createdByAdminId: params.admin.id,
        },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: params.admin.id,
        actorName: params.admin.name,
        action: AuditAction.PAYOUT_ACCOUNT_CHANGED,
        entityType: 'PayoutAccount',
        entityId: created.id,
        summary: `Реквизиты водителя изменены на ${masked}`,
        reason: params.comment,
        before: previous ? { masked: previous.accountMasked } : null,
        after: { masked },
        ip: params.ip ?? null,
      });
    });

    return { masked };
  }

  /**
   * Водители из Fleet: новые заводятся, у известных обновляется то, что
   * поменялось (статус, увольнение, имя, телефон, машина, условия работы).
   * Раньше это делал только ручной импорт — и новичок, которого завели во
   * Fleet, видел в приложении «вы ещё не в парке».
   *
   * Пишем только изменившиеся строки: задача идёт каждые 5 минут, и
   * перезаписывать двести водителей впустую незачем.
   * Курьеров не заводим, привязку к Telegram и реквизиты не трогаем.
   */
  async syncDriversFromFleet(all: FleetDriverProfile[]): Promise<{ created: number; updated: number }> {
    const profiles = all.filter((p) => p.fleetDriverId && !p.isCourier);
    const result = { created: 0, updated: 0 };
    if (profiles.length === 0) return result;

    const [existing, workRules] = await Promise.all([
      this.prisma.driver.findMany({
        where: { fleetDriverId: { in: profiles.map((p) => p.fleetDriverId) } },
        select: {
          id: true,
          fleetDriverId: true,
          firstName: true,
          lastName: true,
          middleName: true,
          phoneHash: true,
          licenseHash: true,
          status: true,
          hiredAt: true,
          firedAt: true,
          workRuleId: true,
          car: { select: { plate: true } },
        },
      }),
      this.prisma.workRule.findMany({ select: { id: true, fleetWorkRuleId: true } }),
    ]);
    const byFleetId = new Map(existing.map((d) => [d.fleetDriverId, d]));
    const workRuleByFleetId = new Map(workRules.map((r) => [r.fleetWorkRuleId, r.id]));

    for (const p of profiles) {
      const phone = normalizePhone(p.phone);
      const phoneHash = this.crypto.blindIndex(phone);
      const licenseHash = p.licenseNumber ? this.crypto.blindIndex(p.licenseNumber) : null;
      const plate = p.car?.plate ? normalizePlate(p.car.plate) : null;
      const workRuleId = p.workRuleId ? (workRuleByFleetId.get(p.workRuleId) ?? null) : null;
      // Уволенные остаются в базе: по ним проверяются повторные регистрации.
      const status = p.firedAt ? DriverStatus.FIRED : p.isActive ? DriverStatus.ACTIVE : DriverStatus.BLOCKED;
      const firstName = p.firstName || '—';
      const lastName = p.lastName || '—';
      const middleName = p.middleName ?? null;
      const hiredAt = p.hiredAt ?? null;
      const firedAt = p.firedAt ?? null;

      const current = byFleetId.get(p.fleetDriverId);
      const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
      if (
        current &&
        current.firstName === firstName &&
        current.lastName === lastName &&
        current.middleName === middleName &&
        current.phoneHash === phoneHash &&
        current.licenseHash === licenseHash &&
        current.status === status &&
        sameTime(current.hiredAt, hiredAt) &&
        sameTime(current.firedAt, firedAt) &&
        current.workRuleId === workRuleId &&
        (current.car?.plate ?? null) === plate
      ) {
        continue;
      }

      // Машина заводится один раз на парк и переиспользуется между водителями.
      const carId = plate
        ? (
            await this.prisma.car.upsert({
              where: { plate },
              create: {
                plate,
                brand: p.car?.brand ?? '—',
                model: p.car?.model ?? '—',
                year: p.car?.year ?? 0,
                fleetCarId: p.car?.fleetCarId ?? null,
              },
              update: { fleetCarId: p.car?.fleetCarId ?? undefined },
            })
          ).id
        : null;

      const data = {
        firstName,
        lastName,
        middleName,
        phone,
        phoneHash,
        licenseEncrypted: p.licenseNumber ? this.crypto.encrypt(p.licenseNumber) : null,
        licenseHash,
        status,
        hiredAt,
        firedAt,
        carId,
        workRuleId,
      };

      if (current) {
        await this.prisma.driver.update({ where: { id: current.id }, data });
        result.updated += 1;
      } else {
        await this.prisma.driver.create({
          data: { ...data, fleetDriverId: p.fleetDriverId, referralCode: await this.newReferralCode() },
        });
        result.created += 1;
      }
    }
    return result;
  }

  /** Реферальный код выдаётся один раз и больше не меняется. */
  private async newReferralCode(): Promise<string> {
    for (let i = 0; i < 20; i++) {
      const code = randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
      if (!(await this.prisma.driver.findUnique({ where: { referralCode: code } }))) return code;
    }
    throw new DomainError(ErrorCode.INTERNAL, 'Не удалось выдать уникальный реферальный код');
  }

  /**
   * Кошельки Idram из комментариев к профилям во Fleet. Парк записывает
   * кошелёк туда — значит, и приложение должно увидеть его без ручного
   * импорта.
   *
   * Правила:
   *  • реквизиты, внесённые оператором в админке, не трогаем никогда;
   *  • появился кошелёк — заводим; сменился — старый отзываем, новый заводим;
   *  • комментарий стёрли или там уже не кошелёк — отзываем: без реквизитов
   *    выплата просто недоступна, а это безопасная сторона;
   *  • водителей, которых нет в ответе Fleet, не трогаем.
   *
   * Защита от сбоя Fleet: если API вернул ответ без комментариев, разом
   * «пропадут» все кошельки. Поэтому массовый отзыв не выполняем, а пишем
   * предупреждение — пусть посмотрит человек.
   */
  async syncWalletsFromFleet(
    profiles: Array<{ fleetDriverId: string; idramAccount?: string | null }>,
  ): Promise<{ added: number; replaced: number; revoked: number; skippedRevokes: number }> {
    const result = { added: 0, replaced: 0, revoked: 0, skippedRevokes: 0 };
    if (profiles.length === 0) return result;

    const drivers = await this.prisma.driver.findMany({
      where: { fleetDriverId: { in: profiles.map((p) => p.fleetDriverId).filter(Boolean) } },
      select: {
        id: true,
        fleetDriverId: true,
        payoutAccounts: {
          where: { isActive: true },
          take: 1,
          select: { id: true, accountHash: true, accountMasked: true, createdByAdminId: true },
        },
      },
    });
    const byFleetId = new Map(drivers.map((d) => [d.fleetDriverId, d]));

    type Change = {
      driverId: string;
      previous: { id: string; accountMasked: string } | null;
      wallet: string | null;
    };
    const changes: Change[] = [];

    for (const p of profiles) {
      const driver = byFleetId.get(p.fleetDriverId);
      if (!driver) continue;
      const active = driver.payoutAccounts[0] ?? null;
      if (active?.createdByAdminId) continue;

      const wallet = p.idramAccount ?? null;
      if (wallet) {
        if (active && active.accountHash === this.crypto.blindIndex(wallet)) continue;
        changes.push({ driverId: driver.id, previous: active, wallet });
      } else if (active) {
        changes.push({ driverId: driver.id, previous: active, wallet: null });
      }
    }

    const revokes = changes.filter((c) => c.wallet === null);
    const MAX_REVOKES_PER_PASS = 10;
    const applyRevokes = revokes.length <= MAX_REVOKES_PER_PASS;
    if (!applyRevokes) result.skippedRevokes = revokes.length;

    for (const c of changes) {
      if (c.wallet === null && !applyRevokes) continue;

      await this.prisma.$transaction(async (tx) => {
        if (c.previous) {
          await tx.payoutAccount.update({
            where: { id: c.previous.id },
            data: { isActive: false, revokedAt: new Date() },
          });
        }
        let masked: string | null = null;
        let entityId = c.previous?.id ?? c.driverId;
        if (c.wallet) {
          masked = maskAccount(c.wallet);
          const created = await tx.payoutAccount.create({
            data: {
              driverId: c.driverId,
              accountEncrypted: this.crypto.encrypt(c.wallet),
              accountHash: this.crypto.blindIndex(c.wallet),
              accountMasked: masked,
              comment: 'Из комментария к профилю во Fleet',
            },
          });
          entityId = created.id;
        }
        await this.audit.record(tx, {
          actorType: AuditActorType.SYSTEM,
          action: AuditAction.PAYOUT_ACCOUNT_CHANGED,
          entityType: 'PayoutAccount',
          entityId,
          summary: masked
            ? c.previous
              ? `Кошелёк сменён во Fleet: ${c.previous.accountMasked} → ${masked}`
              : `Кошелёк из Fleet: ${masked}`
            : `Кошелёк ${c.previous?.accountMasked ?? ''} убран из комментария во Fleet — выплаты недоступны`,
          before: c.previous ? { masked: c.previous.accountMasked } : null,
          after: masked ? { masked } : null,
        });
      });

      if (c.wallet === null) result.revoked += 1;
      else if (c.previous) result.replaced += 1;
      else result.added += 1;
    }

    return result;
  }
}
