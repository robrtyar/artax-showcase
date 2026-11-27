import { Injectable, Logger } from '@nestjs/common';
import { AuditActorType, type Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import { PrismaService } from './prisma.service';

export interface AuditInput {
  actorType: AuditActorType;
  actorId?: string | null;
  actorName?: string | null;
  /** Например PAYOUT_PAID, PAYOUT_ACCOUNT_CHANGED, BONUS_CANCELLED. */
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Строка для списка в админке: что произошло, человеческим языком. */
  summary: string;
  /** Почему: причина отклонения, комментарий оператора к смене реквизитов. */
  reason?: string | null;
  before?: Prisma.InputJsonValue | null;
  after?: Prisma.InputJsonValue | null;
  ip?: string | null;
}

/** Номер advisory-блокировки: сериализует дописывание в цепочку хэшей. */
const AUDIT_LOCK_ID = 718_234_911;

/**
 * Журнал действий с деньгами, бонусами и реквизитами.
 *
 * Записи только добавляются. Каждая хранит хэш предыдущей, так что любая
 * подмена задним числом ломает цепочку и видна при проверке. Изменение и
 * удаление дополнительно запрещены триггером в базе — даже владельцу парка.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Пишет запись. Вызывать внутри той же транзакции, что и само действие:
   * действие без записи в журнале невозможно.
   */
  async record(tx: Prisma.TransactionClient, input: AuditInput): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_LOCK_ID})`;

    const prev = await tx.auditLog.findFirst({
      orderBy: { at: 'desc' },
      select: { hash: true },
    });
    const prevHash = prev?.hash ?? null;

    const at = new Date();
    const payload = {
      at: at.toISOString(),
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      summary: input.summary,
      reason: input.reason ?? null,
      before: input.before ?? null,
      after: input.after ?? null,
    };
    const hash = createHash('sha256')
      .update(prevHash ?? '')
      .update(JSON.stringify(payload))
      .digest('hex');

    await tx.auditLog.create({
      data: {
        at,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        actorName: input.actorName ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        summary: input.summary,
        reason: input.reason ?? null,
        before: (input.before ?? undefined) as Prisma.InputJsonValue | undefined,
        after: (input.after ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: input.ip ?? null,
        prevHash,
        hash,
      },
    });
  }

  /** Запись вне транзакции — для системных событий без изменения данных. */
  async recordStandalone(input: AuditInput): Promise<void> {
    await this.prisma.$transaction((tx) => this.record(tx, input));
  }

  /**
   * Проверка цепочки: пересчитывает хэши подряд и возвращает первую запись,
   * которая не сходится. Используется отчётом «целостность журнала».
   */
  async verifyChain(limit = 10_000): Promise<{ ok: boolean; brokenAtId?: string; checked: number }> {
    const entries = await this.prisma.auditLog.findMany({
      orderBy: { at: 'asc' },
      take: limit,
    });

    let prevHash: string | null = null;
    for (const e of entries) {
      const payload = {
        at: e.at.toISOString(),
        actorType: e.actorType,
        actorId: e.actorId,
        action: e.action,
        entityType: e.entityType,
        entityId: e.entityId,
        summary: e.summary,
        reason: e.reason,
        before: e.before ?? null,
        after: e.after ?? null,
      };
      const expected: string = createHash('sha256')
        .update(prevHash ?? '')
        .update(JSON.stringify(payload))
        .digest('hex');
      if (expected !== e.hash || e.prevHash !== prevHash) {
        this.logger.error(`Цепочка журнала нарушена на записи ${e.id}`);
        return { ok: false, brokenAtId: e.id, checked: entries.length };
      }
      prevHash = e.hash;
    }
    return { ok: true, checked: entries.length };
  }
}

/** Названия действий — чтобы в журнале не было опечаток в строках. */
export const AuditAction = {
  DRIVER_REGISTERED: 'DRIVER_REGISTERED',
  DRIVER_APPROVED: 'DRIVER_APPROVED',
  DRIVER_NEEDS_FIX: 'DRIVER_NEEDS_FIX',
  DRIVER_REJECTED: 'DRIVER_REJECTED',
  DRIVER_CAR_CHANGED: 'DRIVER_CAR_CHANGED',
  DRIVER_LOGIN_PHONE_CHANGED: 'DRIVER_LOGIN_PHONE_CHANGED',
  TELEGRAM_LINK_REQUESTED: 'TELEGRAM_LINK_REQUESTED',
  TELEGRAM_LINK_APPROVED: 'TELEGRAM_LINK_APPROVED',
  TELEGRAM_LINK_REJECTED: 'TELEGRAM_LINK_REJECTED',
  TELEGRAM_UNLINKED: 'TELEGRAM_UNLINKED',
  WEB_LOGIN: 'WEB_LOGIN',

  PAYOUT_REQUESTED: 'PAYOUT_REQUESTED',
  PAYOUT_TAKEN: 'PAYOUT_TAKEN',
  PAYOUT_PAID: 'PAYOUT_PAID',
  PAYOUT_REJECTED: 'PAYOUT_REJECTED',
  PAYOUT_AUTO_FAILED: 'PAYOUT_AUTO_FAILED',
  PAYOUT_TRANSFER_NOT_SENT: 'PAYOUT_TRANSFER_NOT_SENT',
  PAYOUT_PARK_FUNDS_SETTLED: 'PAYOUT_PARK_FUNDS_SETTLED',

  PAYOUT_ACCOUNT_CHANGED: 'PAYOUT_ACCOUNT_CHANGED',

  BONUS_GRANTED: 'BONUS_GRANTED',
  BONUS_TRANSFERRED: 'BONUS_TRANSFERRED',
  BONUS_CANCELLED: 'BONUS_CANCELLED',
  BONUS_MANUAL: 'BONUS_MANUAL',

  REFERRAL_APPROVED: 'REFERRAL_APPROVED',
  REFERRAL_BLOCKED: 'REFERRAL_BLOCKED',

  RENT_CONTRACT_CREATED: 'RENT_CONTRACT_CREATED',
  RENT_PAID: 'RENT_PAID',
  OWNER_PAYOUT_PAID: 'OWNER_PAYOUT_PAID',

  RATING_AWARD_APPROVED: 'RATING_AWARD_APPROVED',
  RACE_INVITE_ANSWERED: 'RACE_INVITE_ANSWERED',
  RACE_UPDATED: 'RACE_UPDATED',

  SETTING_CHANGED: 'SETTING_CHANGED',
  FAILURE_MODE_ON: 'FAILURE_MODE_ON',
  FAILURE_MODE_OFF: 'FAILURE_MODE_OFF',
  ADMIN_LOGIN: 'ADMIN_LOGIN',
  ADMIN_CREATED: 'ADMIN_CREATED',
  BROADCAST_SENT: 'BROADCAST_SENT',

  LISTING_HIDDEN: 'LISTING_HIDDEN',
  LISTING_RESTORED: 'LISTING_RESTORED',
} as const;
export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];
