import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AuditActorType } from '@prisma/client';
import { DomainError, ErrorCode, SETTINGS, SETTINGS_BY_KEY, type SettingDefinition } from '@artax/shared';

import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';

/**
 * Настройки парка. Все суммы, пороги и сроки из ТЗ живут здесь, а не в коде:
 * владелец меняет их в админке, перезапуск не нужен.
 *
 * Значения держим в памяти и обновляем раз в минуту, чтобы не ходить в базу
 * на каждый расчёт «Доступно к выводу».
 */
@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);
  private cache = new Map<string, unknown>();
  private loadedAt = 0;
  private readonly ttlMs = 60_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureDefaults();
    await this.reload();
  }

  /** Добавляет в базу настройки, которых там ещё нет. Существующие не трогает. */
  async ensureDefaults(): Promise<void> {
    const existing = new Set((await this.prisma.setting.findMany({ select: { key: true } })).map((s) => s.key));
    const missing = SETTINGS.filter((s) => !existing.has(s.key));
    if (missing.length === 0) return;

    await this.prisma.setting.createMany({
      data: missing.map((s) => ({ key: s.key, value: s.default as never })),
      skipDuplicates: true,
    });
    this.logger.log(`Добавлены настройки по умолчанию: ${missing.length}`);
  }

  async reload(): Promise<void> {
    const rows = await this.prisma.setting.findMany();
    this.cache = new Map(rows.map((r) => [r.key, r.value]));
    this.loadedAt = Date.now();
  }

  private async ensureFresh(): Promise<void> {
    if (Date.now() - this.loadedAt > this.ttlMs) await this.reload();
  }

  async get<T>(key: string): Promise<T> {
    await this.ensureFresh();
    if (this.cache.has(key)) return this.cache.get(key) as T;
    const def = SETTINGS_BY_KEY.get(key);
    if (!def) throw new DomainError(ErrorCode.NOT_FOUND, `Неизвестная настройка: ${key}`);
    return def.default as T;
  }

  async getNumber(key: string): Promise<number> {
    const value = await this.get<unknown>(key);
    const n = Number(value);
    if (!Number.isFinite(n)) {
      throw new DomainError(ErrorCode.INTERNAL, `Настройка ${key} не число: ${String(value)}`);
    }
    return n;
  }

  async getBool(key: string): Promise<boolean> {
    return Boolean(await this.get<unknown>(key));
  }

  /** Все настройки с описаниями — для экрана настроек в админке. */
  async listForAdmin(): Promise<Array<SettingDefinition & { value: unknown }>> {
    await this.ensureFresh();
    return SETTINGS.map((def) => ({ ...def, value: this.cache.get(def.key) ?? def.default }));
  }

  /**
   * Смена значения. Пишется в журнал: кто, когда, что было и что стало.
   * Переключение режима сбоя логируется отдельным действием — это событие,
   * о котором уведомляются все водители.
   */
  async set(params: {
    key: string;
    value: unknown;
    adminId: string;
    adminName: string;
    isOwner: boolean;
    ip?: string;
  }): Promise<void> {
    const def = SETTINGS_BY_KEY.get(params.key);
    if (!def) throw new DomainError(ErrorCode.NOT_FOUND, `Неизвестная настройка: ${params.key}`);
    if (def.ownerOnly && !params.isOwner) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Эту настройку меняет только владелец парка');
    }

    const value = coerce(def, params.value);
    const before = await this.get<unknown>(params.key);
    if (JSON.stringify(before) === JSON.stringify(value)) return;

    await this.prisma.$transaction(async (tx) => {
      await tx.setting.upsert({
        where: { key: params.key },
        create: { key: params.key, value: value as never, updatedByAdminId: params.adminId },
        update: { value: value as never, updatedByAdminId: params.adminId },
      });

      const action =
        params.key === 'failure.enabled'
          ? value
            ? AuditAction.FAILURE_MODE_ON
            : AuditAction.FAILURE_MODE_OFF
          : AuditAction.SETTING_CHANGED;

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: params.adminId,
        actorName: params.adminName,
        action,
        entityType: 'Setting',
        entityId: params.key,
        summary: `${def.label}: ${JSON.stringify(before)} → ${JSON.stringify(value)}`,
        before: { value: before } as never,
        after: { value } as never,
        ip: params.ip ?? null,
      });
    });

    await this.reload();
  }
}

/** Приводит значение к типу настройки и отсекает мусор до записи в базу. */
function coerce(def: SettingDefinition, raw: unknown): unknown {
  switch (def.type) {
    case 'bool':
      return Boolean(raw);
    case 'int':
    case 'money':
    case 'percent': {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0) {
        throw new DomainError(ErrorCode.VALIDATION_FAILED, `${def.label}: нужно целое неотрицательное число`);
      }
      return n;
    }
    case 'string':
      return String(raw ?? '');
    case 'json':
      return raw;
    default:
      return raw;
  }
}
