import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import type {
  FleetBalance,
  FleetCapability,
  FleetDriverProfile,
  FleetNewCar,
  FleetNewDriver,
  FleetOrder,
  FleetProvider,
  FleetTransactionRecord,
  FleetWorkRule,
  FleetWorkTime,
} from './fleet.types';

/**
 * Тестовая реализация Fleet — чтобы вся система работала и проверялась
 * до получения ключей парка. Включается FLEET_PROVIDER=mock (в production запрещено).
 *
 * Данные живут в памяти процесса: перезапуск их сбрасывает.
 */
@Injectable()
export class MockFleetProvider implements FleetProvider {
  readonly name = 'mock';
  private readonly logger = new Logger(MockFleetProvider.name);

  private readonly drivers = new Map<string, FleetDriverProfile>();
  private readonly balances = new Map<string, number>();
  private readonly orders: FleetOrder[] = [];
  private readonly transactions: FleetTransactionRecord[] = [];
  /** externalRef → fleetTxId: повторный вызов не создаёт вторую транзакцию. */
  private readonly byExternalRef = new Map<string, string>();

  constructor() {
    this.seed();
  }

  private seed(): void {
    const demo: Array<[string, string, string, string, number, string]> = [
      ['drv-1001', 'Արամ', 'Հակոբյան', '37477100001', 42_500, '34SS123'],
      ['drv-1002', 'Վահե', 'Գրիգորյան', '37477100002', 12_000, '35TT456'],
      ['drv-1003', 'Սուրեն', 'Մկրտչյան', '37477100003', -3_200, '36UU789'],
    ];
    for (const [id, firstName, lastName, phone, balance, plate] of demo) {
      this.drivers.set(id, {
        fleetDriverId: id,
        firstName,
        lastName,
        phone,
        licenseNumber: `AM${id.slice(-4)}`,
        isActive: true,
        hiredAt: new Date(Date.now() - 90 * 24 * 3600_000),
        workRuleId: 'wr-standard',
        isCourier: false,
        car: { plate, brand: 'Toyota', model: 'Camry', year: 2016, fleetCarId: `car-${id}` },
      });
      this.balances.set(id, balance);
    }

    // Немного заказов за последние две недели — для рейтинга и шкал аренды.
    const now = Date.now();
    for (const id of this.drivers.keys()) {
      const count = 20 + Math.floor(Math.random() * 40);
      for (let i = 0; i < count; i++) {
        const price = 1_200 + Math.floor(Math.random() * 3_000);
        this.orders.push({
          fleetOrderId: `ord-${id}-${i}`,
          fleetDriverId: id,
          fleetCarId: `car-${id}`,
          status: 'complete',
          completedAt: new Date(now - Math.floor(Math.random() * 14) * 24 * 3600_000),
          price,
          parkCommission: Math.floor((price * 350) / 10_000),
          isFixedCommission: false,
          tariff: 'econom',
          rating: 4.5 + Math.random() * 0.5,
          hasComplaint: false,
          isCancelled: false,
        });
      }
    }
  }

  async listDrivers(): Promise<FleetDriverProfile[]> {
    return [...this.drivers.values()];
  }

  async listWorkRules(): Promise<FleetWorkRule[]> {
    return [
      { fleetWorkRuleId: 'wr-standard', name: 'Штатный 3,5', isEnabled: true },
      { fleetWorkRuleId: 'wr-two', name: '2%', isEnabled: true },
      { fleetWorkRuleId: 'wr-zero', name: '000', isEnabled: true },
    ];
  }

  async findDriverByPhone(phone: string): Promise<FleetDriverProfile | null> {
    const digits = phone.replace(/\D/g, '');
    return [...this.drivers.values()].find((d) => d.phone.replace(/\D/g, '') === digits) ?? null;
  }

  async getBalances(fleetDriverIds: string[]): Promise<FleetBalance[]> {
    const fetchedAt = new Date();
    return fleetDriverIds.map((id) => ({
      fleetDriverId: id,
      balance: this.balances.get(id) ?? 0,
      fetchedAt,
    }));
  }

  async listOrders(params: { from: Date; to: Date; fleetDriverId?: string }): Promise<FleetOrder[]> {
    return this.orders.filter(
      (o) =>
        o.completedAt !== null &&
        o.completedAt >= params.from &&
        o.completedAt <= params.to &&
        (!params.fleetDriverId || o.fleetDriverId === params.fleetDriverId),
    );
  }

  async listWorkTime(params: { from: Date; to: Date }): Promise<FleetWorkTime[]> {
    const byDay = new Map<string, FleetWorkTime>();
    for (const o of await this.listOrders(params)) {
      if (!o.completedAt) continue;
      const date = new Date(o.completedAt.toISOString().slice(0, 10));
      const key = `${o.fleetDriverId}:${date.toISOString()}`;
      const row = byDay.get(key) ?? {
        fleetDriverId: o.fleetDriverId,
        date,
        onlineMinutes: 0,
        ordersCount: 0,
        earnings: 0,
      };
      row.ordersCount += 1;
      row.earnings += o.price;
      row.onlineMinutes += 25;
      byDay.set(key, row);
    }
    return [...byDay.values()];
  }

  async listTransactions(params: { from: Date; to: Date; fleetDriverId?: string }): Promise<FleetTransactionRecord[]> {
    return this.transactions.filter(
      (t) =>
        t.happenedAt >= params.from &&
        t.happenedAt <= params.to &&
        (!params.fleetDriverId || t.fleetDriverId === params.fleetDriverId),
    );
  }

  async chargeDriver(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    return this.applyTransaction({ ...params, amount: -Math.abs(params.amount) });
  }

  async creditDriver(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): Promise<{ fleetTxId: string }> {
    return this.applyTransaction({ ...params, amount: Math.abs(params.amount) });
  }

  private applyTransaction(params: {
    fleetDriverId: string;
    amount: number;
    externalRef: string;
    description: string;
  }): { fleetTxId: string } {
    const existing = this.byExternalRef.get(params.externalRef);
    if (existing) {
      this.logger.debug(`Повтор по externalRef ${params.externalRef} — транзакция не дублируется`);
      return { fleetTxId: existing };
    }
    const fleetTxId = `mocktx-${randomUUID()}`;
    this.byExternalRef.set(params.externalRef, fleetTxId);
    this.balances.set(
      params.fleetDriverId,
      (this.balances.get(params.fleetDriverId) ?? 0) + params.amount,
    );
    this.transactions.push({
      fleetTxId,
      fleetDriverId: params.fleetDriverId,
      amount: params.amount,
      category: params.description,
      happenedAt: new Date(),
    });
    return { fleetTxId };
  }

  private readonly mockCars = new Map<string, { brand: string; model: string; year: number; plate: string }>();

  async createCar(params: FleetNewCar & { idempotencyKey: string }): Promise<{ fleetCarId: string }> {
    const fleetCarId = `car-${params.idempotencyKey}`;
    this.mockCars.set(fleetCarId, { brand: params.brand, model: params.model, year: params.year, plate: params.plate });
    return { fleetCarId };
  }

  async findCarByPlate(plate: string): Promise<string | null> {
    for (const [id, car] of this.mockCars) if (car.plate === plate) return id;
    return null;
  }

  async bindCar(params: { fleetDriverId: string; fleetCarId: string }): Promise<void> {
    const driver = this.drivers.get(params.fleetDriverId);
    const car = this.mockCars.get(params.fleetCarId);
    if (driver && car) driver.car = { ...car, fleetCarId: params.fleetCarId };
  }

  async createDriver(params: FleetNewDriver & { idempotencyKey: string }): Promise<{ fleetDriverId: string }> {
    const fleetDriverId = `drv-${params.idempotencyKey}`;
    const car = params.fleetCarId ? this.mockCars.get(params.fleetCarId) : undefined;
    this.drivers.set(fleetDriverId, {
      fleetDriverId,
      firstName: params.firstName,
      lastName: params.lastName,
      phone: params.phone,
      licenseNumber: params.license.number,
      isActive: true,
      hiredAt: new Date(),
      workRuleId: params.workRuleId,
      isCourier: false,
      car: car ? { ...car, fleetCarId: params.fleetCarId! } : null,
    });
    this.balances.set(fleetDriverId, 0);
    return { fleetDriverId };
  }

  async probeCapabilities(): Promise<FleetCapability[]> {
    return [
      { method: 'listDrivers', purpose: 'Вход, проверка рефералов, стаж', requirement: 'required', available: true },
      { method: 'getBalances', purpose: 'Доступно к выводу', requirement: 'required', available: true },
      { method: 'listOrders', purpose: 'Рейтинг, рефералы, шкала аренды', requirement: 'required', available: true },
      { method: 'listWorkTime', purpose: 'Кабинет владельца, лиги', requirement: 'optional', available: true },
      { method: 'listTransactions', purpose: 'Сверка выплат и бонусов', requirement: 'optional', available: true },
      { method: 'chargeDriver', purpose: 'Списание при выплате и аренде', requirement: 'required', available: true },
      { method: 'creditDriver', purpose: 'Перечисление бонусов', requirement: 'required', available: true },
      { method: 'createDriver', purpose: 'Подключение новичка из анкеты', requirement: 'optional', available: true },
    ];
  }
}
