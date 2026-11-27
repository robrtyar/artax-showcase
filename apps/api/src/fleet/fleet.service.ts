import { Inject, Injectable, Logger } from '@nestjs/common';
import { DomainError, ErrorCode } from '@artax/shared';

import { AuditActorType } from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';
import { SettingsService } from '../settings/settings.service';
import {
  FLEET_PROVIDER,
  type FleetCapability,
  type FleetNewCar,
  type FleetNewDriver,
  type FleetProvider,
} from './fleet.types';

export interface CachedBalance {
  balance: number;
  updatedAt: Date;
  /** Данные старше порога — водителю показывается отметка времени и предупреждение. */
  isStale: boolean;
  /** Fleet сейчас не отвечает: показываем последнее известное значение. */
  fromCache: boolean;
}

const SYNC_KEY_BALANCES = 'balances';
const SYNC_KEY_ORDERS = 'orders';
/** Первая загрузка заказов — за столько дней назад: хватает на рейтинг месяца и свежие приглашения. */
const ORDERS_BACKFILL_DAYS = 35;
/** Перекрытие окна: заказ, закрытый с опозданием, не должен проскочить между загрузками. */
const ORDERS_OVERLAP_MS = 6 * 3_600_000;
/** Окно одного запроса к Fleet — сутки, чтобы ответы были небольшими. */
const ORDERS_WINDOW_MS = 24 * 3_600_000;

/**
 * Единая точка доступа к Fleet.
 *
 * Правило из ТЗ: «Когда Fleet не отвечает, приложение не ломается: показывает
 * последние данные с временем обновления». Поэтому все чтения идут через кэш
 * в базе (Driver.lastBalance / lastBalanceAt), а провайдер только обновляет его.
 */
@Injectable()
export class FleetService {
  private readonly logger = new Logger(FleetService.name);

  constructor(
    @Inject(FLEET_PROVIDER) private readonly provider: FleetProvider,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  get providerName(): string {
    return this.provider.name;
  }

  /**
   * Баланс водителя. Сначала пытаемся обновить из Fleet; если платформа молчит —
   * отдаём последнее известное значение с его временем.
   */
  async getBalance(driverId: string, opts: { forceRefresh?: boolean } = {}): Promise<CachedBalance> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      select: { fleetDriverId: true, lastBalance: true, lastBalanceAt: true },
    });
    if (!driver) throw new DomainError(ErrorCode.NOT_FOUND, 'Водитель не найден');

    const staleMinutes = await this.settings.getNumber('fleet.stale_balance_warning_minutes');
    const staleMs = staleMinutes * 60_000;
    const cachedAge = driver.lastBalanceAt ? Date.now() - driver.lastBalanceAt.getTime() : Infinity;

    if (!driver.fleetDriverId) {
      // Водитель ещё не подключён во Fleet — баланса нет, и это не ошибка.
      return { balance: 0, updatedAt: driver.lastBalanceAt ?? new Date(0), isStale: true, fromCache: true };
    }

    if (!opts.forceRefresh && cachedAge < staleMs) {
      return {
        balance: driver.lastBalance,
        updatedAt: driver.lastBalanceAt as Date,
        isStale: false,
        fromCache: true,
      };
    }

    try {
      const balances = await this.provider.getBalances([driver.fleetDriverId]);
      await this.markSyncSuccess(SYNC_KEY_BALANCES);
      // Берём не первый элемент, а строго свой: Fleet уже показывал, что
      // молча игнорирует непонятый фильтр и отдаёт чужие профили. Так мы
      // однажды привязали человека к чужому водителю; здесь ценой ошибки
      // был бы чужой баланс и выплата в его размере.
      const fresh = balances.find((b) => b.fleetDriverId === driver.fleetDriverId);
      if (!fresh) throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet не вернул баланс');

      await this.prisma.driver.update({
        where: { id: driverId },
        data: { lastBalance: fresh.balance, lastBalanceAt: fresh.fetchedAt },
      });
      return { balance: fresh.balance, updatedAt: fresh.fetchedAt, isStale: false, fromCache: false };
    } catch (e) {
      await this.markSyncFailure(SYNC_KEY_BALANCES, e);
      this.logger.warn(`Баланс водителя ${driverId}: берём из кэша, Fleet недоступен`);
      return {
        balance: driver.lastBalance,
        updatedAt: driver.lastBalanceAt ?? new Date(0),
        isStale: true,
        fromCache: true,
      };
    }
  }

  /** Обновляет балансы всех активных водителей. Вызывается планировщиком. */
  async refreshAllBalances(): Promise<{ updated: number }> {
    const drivers = await this.prisma.driver.findMany({
      where: { fleetDriverId: { not: null }, status: { in: ['ACTIVE', 'BLOCKED'] } },
      select: { id: true, fleetDriverId: true },
    });
    if (drivers.length === 0) return { updated: 0 };

    try {
      const balances = await this.provider.getBalances(
        drivers.map((d) => d.fleetDriverId as string),
      );
      const byFleetId = new Map(balances.map((b) => [b.fleetDriverId, b]));

      let updated = 0;
      for (const d of drivers) {
        const b = byFleetId.get(d.fleetDriverId as string);
        if (!b) continue;
        await this.prisma.driver.update({
          where: { id: d.id },
          data: { lastBalance: b.balance, lastBalanceAt: b.fetchedAt },
        });
        updated += 1;
      }
      await this.markSyncSuccess(SYNC_KEY_BALANCES);
      return { updated };
    } catch (e) {
      await this.markSyncFailure(SYNC_KEY_BALANCES, e);
      return { updated: 0 };
    }
  }

  /** Списание с баланса водителя. externalRef защищает от двойного списания. */
  async charge(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    const result = await this.provider.chargeDriver(params);
    await this.refreshAfterTransaction(params.fleetDriverId, -Math.abs(params.amount));
    return result;
  }

  /** Умеет ли подключённый Fleet заводить водителей и машины сам. */
  canCreateProfiles(): boolean {
    return Boolean(this.provider.createDriver && this.provider.createCar && this.provider.bindCar);
  }

  /** Завести машину в парке. Ключ постоянный — повтор не создаст дубль. */
  async createCar(params: FleetNewCar & { idempotencyKey: string }): Promise<{ fleetCarId: string }> {
    if (!this.provider.createCar) throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet не умеет заводить машины');
    return this.provider.createCar(params);
  }

  /**
   * Машина с этим номером во Fleet или новая. Сначала ищем: машина парка
   * или уже заведённая кем-то другим не должна появиться во Fleet второй раз.
   */
  async findOrCreateCar(params: FleetNewCar & { idempotencyKey: string }): Promise<{ fleetCarId: string; created: boolean }> {
    const existing = this.provider.findCarByPlate ? await this.provider.findCarByPlate(params.plate) : null;
    if (existing) return { fleetCarId: existing, created: false };
    const { fleetCarId } = await this.createCar(params);
    return { fleetCarId, created: true };
  }

  /** Закрепить машину за водителем. */
  async bindCar(params: { fleetDriverId: string; fleetCarId: string }): Promise<void> {
    if (!this.provider.bindCar) throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet не умеет менять машину');
    await this.provider.bindCar(params);
  }

  /** Завести водителя в парке. */
  async createDriver(params: FleetNewDriver & { idempotencyKey: string }): Promise<{ fleetDriverId: string }> {
    if (!this.provider.createDriver) throw new DomainError(ErrorCode.FLEET_UNAVAILABLE, 'Fleet не умеет заводить водителей');
    return this.provider.createDriver(params);
  }

  /** Начисление на баланс Яндекс Про (перечисление бонуса, возврат списания). */
  async credit(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    const result = await this.provider.creditDriver(params);
    await this.refreshAfterTransaction(params.fleetDriverId, Math.abs(params.amount));
    return result;
  }

  /**
   * Сохранённый баланс — сразу после списания или начисления, не дожидаясь
   * планового обновления раз в две минуты. Иначе после выплаты заявка уже
   * не вычитается из «Доступно», а баланс ещё старый — и водитель видит,
   * будто деньги вернулись.
   *
   * Берём свежий баланс из Fleet. Если он не изменился — Fleet ещё не учёл
   * операцию, и сдвигаем сохранённый сами; плановое обновление потом
   * поставит точное значение. Сбой здесь выплату не ломает: деньги уже
   * списаны, это только отображение.
   */
  private async refreshAfterTransaction(fleetDriverId: string, delta: number): Promise<void> {
    try {
      const driver = await this.prisma.driver.findUnique({
        where: { fleetDriverId },
        select: { id: true, lastBalance: true },
      });
      if (!driver) return;

      const fresh = (await this.provider.getBalances([fleetDriverId]).catch(() => [])).find(
        (b) => b.fleetDriverId === fleetDriverId,
      );
      const balance = fresh && fresh.balance !== driver.lastBalance ? fresh.balance : driver.lastBalance + delta;
      await this.prisma.driver.update({
        where: { id: driver.id },
        data: { lastBalance: balance, lastBalanceAt: fresh?.fetchedAt ?? new Date() },
      });
    } catch (e) {
      this.logger.warn(`Не удалось обновить баланс после операции: ${(e as Error).message}`);
    }
  }

  /**
   * Курьеры приходят из Fleet в том же списке, что и водители такси, но
   * продукт рассчитан не на них: у них нет госномера, аренды и рейтинга
   * по заказам. Поэтому наружу они не попадают — решение владельца парка.
   */
  async findDriverByPhone(phone: string) {
    const profile = await this.provider.findDriverByPhone(phone);
    return profile && !profile.isCourier ? profile : null;
  }

  async listDrivers() {
    const all = await this.provider.listDrivers();
    return all.filter((d) => !d.isCourier);
  }

  /** Полный список вместе с курьерами — только для отчётов и диагностики. */
  async listDriversIncludingCouriers() {
    return this.provider.listDrivers();
  }

  async listOrders(params: { from: Date; to: Date; fleetDriverId?: string }) {
    return this.provider.listOrders(params);
  }

  /** Транзакции водителя во Fleet за период — из них берутся комиссии за поездки. */
  async listTransactions(params: { from: Date; to: Date; fleetDriverId: string }) {
    return this.provider.listTransactions(params);
  }

  /**
   * Загружает заказы из Fleet в базу. На них держатся прогресс приглашений,
   * рейтинг и шкала аренды — без этой загрузки там всегда были нули.
   *
   * Первый раз — за ORDERS_BACKFILL_DAYS дней, дальше — с прошлой загрузки
   * с перекрытием. Уже сохранённые заказы не перезаписываются (по fleetOrderId),
   * поэтому перекрытие ничего не задваивает. Сырой ответ Fleet не храним:
   * на бесплатном тарифе базы десятки тысяч заказов съели бы всё место.
   */
  async syncOrders(): Promise<{ saved: number }> {
    const runStartedAt = new Date();
    const state = await this.prisma.fleetSyncState.findUnique({ where: { key: SYNC_KEY_ORDERS } });
    const from = state?.lastSuccessAt
      ? new Date(state.lastSuccessAt.getTime() - ORDERS_OVERLAP_MS)
      : new Date(runStartedAt.getTime() - ORDERS_BACKFILL_DAYS * 86_400_000);

    try {
      const [drivers, cars] = await Promise.all([
        this.prisma.driver.findMany({ where: { fleetDriverId: { not: null } }, select: { id: true, fleetDriverId: true } }),
        this.prisma.car.findMany({ where: { fleetCarId: { not: null } }, select: { id: true, fleetCarId: true } }),
      ]);
      const driverByFleet = new Map(drivers.map((d) => [d.fleetDriverId!, d.id]));
      const carByFleet = new Map(cars.map((c) => [c.fleetCarId!, c.id]));

      let saved = 0;
      for (let start = from.getTime(); start < runStartedAt.getTime(); start += ORDERS_WINDOW_MS) {
        const end = Math.min(start + ORDERS_WINDOW_MS, runStartedAt.getTime());
        const orders = await this.provider.listOrders({ from: new Date(start), to: new Date(end) });
        const rows = orders
          .filter((o) => driverByFleet.has(o.fleetDriverId))
          .map((o) => ({
            fleetOrderId: o.fleetOrderId,
            driverId: driverByFleet.get(o.fleetDriverId)!,
            carId: (o.fleetCarId && carByFleet.get(o.fleetCarId)) || null,
            completedAt: o.completedAt,
            status: o.status,
            price: o.price,
            parkCommission: o.parkCommission,
            isFixedCommission: o.isFixedCommission,
            tariff: o.tariff ?? null,
            rating: o.rating ?? null,
            hasComplaint: o.hasComplaint,
            isCancelled: o.isCancelled,
          }));
        for (let i = 0; i < rows.length; i += 1000) {
          const res = await this.prisma.order.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true });
          saved += res.count;
        }
      }

      // Граница — момент начала загрузки, а не её конца: заказы, закрытые
      // пока шла загрузка, попадут в следующую.
      await this.prisma.fleetSyncState.upsert({
        where: { key: SYNC_KEY_ORDERS },
        create: { key: SYNC_KEY_ORDERS, lastSuccessAt: runStartedAt, lastAttemptAt: new Date(), consecutiveFailures: 0 },
        update: { lastSuccessAt: runStartedAt, lastAttemptAt: new Date(), consecutiveFailures: 0, lastError: null },
      });
      if (saved > 0) this.logger.log(`Заказы из Fleet: сохранено ${saved}`);
      return { saved };
    } catch (e) {
      await this.markSyncFailure(SYNC_KEY_ORDERS, e);
      this.logger.warn(`Заказы из Fleet не загрузились: ${(e as Error).message}`);
      return { saved: 0 };
    }
  }

  async probeCapabilities(): Promise<FleetCapability[]> {
    return this.provider.probeCapabilities();
  }

  // ── Условия работы и ставки комиссии ───────────────────────────────────────

  /**
   * Подтягивает справочник условий работы из Fleet. Названия и состав могут
   * меняться в кабинете, поэтому список синхронизируется, а проставленные
   * владельцем ставки сохраняются.
   */
  async syncWorkRules(): Promise<{ synced: number }> {
    const rules = await this.provider.listWorkRules();

    for (const rule of rules) {
      await this.prisma.workRule.upsert({
        where: { fleetWorkRuleId: rule.fleetWorkRuleId },
        create: {
          fleetWorkRuleId: rule.fleetWorkRuleId,
          name: rule.name,
          isEnabled: rule.isEnabled,
        },
        // commissionBp не трогаем: это ручная настройка владельца парка.
        update: { name: rule.name, isEnabled: rule.isEnabled, syncedAt: new Date() },
      });
    }

    return { synced: rules.length };
  }

  /** Список условий работы со ставками и числом водителей на каждом. */
  async listWorkRules() {
    const rules = await this.prisma.workRule.findMany({
      orderBy: [{ isEnabled: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { drivers: true } } },
    });

    return rules.map((r) => ({
      id: r.id,
      fleetWorkRuleId: r.fleetWorkRuleId,
      name: r.name,
      isEnabled: r.isEnabled,
      commissionBp: r.commissionBp,
      driversCount: r._count.drivers,
    }));
  }

  /**
   * Ставка комиссии парка по этому условию работы. Задаёт владелец:
   * Fleet её не отдаёт. Пока не задана, реферальный бонус по таким
   * водителям не начисляется — это честнее, чем считать по чужой ставке.
   */
  async setWorkRuleCommission(params: {
    workRuleId: string;
    commissionBp: number | null;
    admin: { id: string; name: string; ip?: string };
  }): Promise<void> {
    const rule = await this.prisma.workRule.findUniqueOrThrow({ where: { id: params.workRuleId } });

    await this.prisma.$transaction(async (tx) => {
      await tx.workRule.update({
        where: { id: params.workRuleId },
        data: { commissionBp: params.commissionBp, updatedByAdminId: params.admin.id },
      });

      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: params.admin.id,
        actorName: params.admin.name,
        action: AuditAction.SETTING_CHANGED,
        entityType: 'WorkRule',
        entityId: params.workRuleId,
        summary:
          `Ставка комиссии для «${rule.name}»: ` +
          `${formatBp(rule.commissionBp)} → ${formatBp(params.commissionBp)}`,
        before: { commissionBp: rule.commissionBp },
        after: { commissionBp: params.commissionBp },
        ip: params.admin.ip ?? null,
      });
    });
  }

  /**
   * Ставка комиссии конкретного водителя. Возвращает null, если условия
   * работы неизвестны или ставка ещё не проставлена.
   */
  async commissionBpForDriver(driverId: string): Promise<number | null> {
    const driver = await this.prisma.driver.findUnique({
      where: { id: driverId },
      select: { workRule: { select: { commissionBp: true } } },
    });
    return driver?.workRule?.commissionBp ?? null;
  }

  /** Сколько минут Fleet не отвечает. Нужно для уведомления владельцу парка. */
  async minutesSinceLastSuccess(key = SYNC_KEY_BALANCES): Promise<number | null> {
    const state = await this.prisma.fleetSyncState.findUnique({ where: { key } });
    if (!state?.lastSuccessAt) return null;
    return Math.floor((Date.now() - state.lastSuccessAt.getTime()) / 60_000);
  }

  private async markSyncSuccess(key: string): Promise<void> {
    const now = new Date();
    await this.prisma.fleetSyncState.upsert({
      where: { key },
      create: { key, lastSuccessAt: now, lastAttemptAt: now, consecutiveFailures: 0 },
      update: {
        lastSuccessAt: now,
        lastAttemptAt: now,
        consecutiveFailures: 0,
        lastError: null,
        alertSentAt: null,
      },
    });
  }

  private async markSyncFailure(key: string, error: unknown): Promise<void> {
    const now = new Date();
    const message = error instanceof Error ? error.message : String(error);
    await this.prisma.fleetSyncState.upsert({
      where: { key },
      create: { key, lastAttemptAt: now, consecutiveFailures: 1, lastError: message.slice(0, 500) },
      update: {
        lastAttemptAt: now,
        consecutiveFailures: { increment: 1 },
        lastError: message.slice(0, 500),
      },
    });
  }
}

/** 350 → «3,5%»; пусто → «не задана». */
function formatBp(bp: number | null): string {
  return bp === null ? 'не задана' : `${(bp / 100).toString().replace('.', ',')}%`;
}
